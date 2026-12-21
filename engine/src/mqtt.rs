//! The MQTT broker connection: sensors (each configured topic becomes a `sensor.<id>` signal) and,
//! when switched on, Home Assistant control (see `ha`).

use crate::app::Shared;
use crate::ha;
use crate::signals::{parse_payload, SensorInput};
use crate::state::MqttSettings;
use crate::weather::{set_signal, SourceStatus};
use rumqttc::{AsyncClient, Event, LastWill, MqttOptions, Packet, QoS};
use std::sync::Arc;
use std::time::Duration;

fn config(shared: &Shared) -> (Option<MqttSettings>, Vec<SensorInput>) {
    let mqtt = shared
        .settings
        .lock()
        .unwrap()
        .mqtt
        .clone()
        .filter(|m| !m.host.trim().is_empty());
    (mqtt, shared.project.borrow().sensors.clone())
}

fn set_status(shared: &Shared, s: SourceStatus) {
    shared.inputs.lock().unwrap().mqtt = s;
}

/// Topic filter match with MQTT wildcards (`+` one level, `#` the rest).
pub fn topic_matches(filter: &str, topic: &str) -> bool {
    let mut f = filter.split('/');
    let mut t = topic.split('/');
    loop {
        match (f.next(), t.next()) {
            (Some("#"), _) => return true,
            (Some("+"), Some(_)) => {}
            (Some(a), Some(b)) if a == b => {}
            (None, None) => return true,
            _ => return false,
        }
    }
}

/// Stay connected to the broker in the settings and follow the project's sensor topics.
/// Reconnects when the settings or sensors change, and after errors.
pub async fn run_mqtt(shared: Arc<Shared>) {
    loop {
        let (mqtt, sensors) = config(&shared);
        let Some(m) = mqtt else {
            set_status(&shared, SourceStatus::default());
            wait_for_change(&shared, &(None, sensors)).await;
            continue;
        };
        let mut opts = MqttOptions::new(
            format!("helioma-{}", std::process::id()),
            m.host.trim(),
            m.port,
        );
        opts.set_keep_alive(Duration::from_secs(30));
        if let Some(u) = m.username.as_deref().filter(|u| !u.is_empty()) {
            opts.set_credentials(u, m.password.clone().unwrap_or_default());
        }
        let use_ha = m.home_assistant;
        if use_ha {
            opts.set_last_will(LastWill::new(
                ha::AVAILABILITY,
                "offline",
                QoS::AtLeastOnce,
                true,
            ));
        }
        let (client, mut events) = AsyncClient::new(opts, 256);
        let mut check = tokio::time::interval(Duration::from_secs(2));
        let current = (Some(m.clone()), sensors.clone());
        let mut failed = false;
        let mut connected = false;
        let mut light_rx = shared.light.subscribe();
        // What Home Assistant was last sent, so only changes go out.
        let mut sent: std::collections::HashMap<String, String> = Default::default();
        loop {
            tokio::select! {
                _ = light_rx.changed() => {
                    if use_ha && connected {
                        publish_ha(&shared, &client, &mut sent);
                    }
                }
                ev = events.poll() => match ev {
                    Ok(Event::Incoming(Packet::ConnAck(_))) => {
                        tracing::info!("MQTT connected to {}:{}", m.host, m.port);
                        for s in &sensors {
                            if let Err(e) = client.subscribe(s.topic.trim(), QoS::AtMostOnce).await {
                                tracing::warn!("MQTT subscribe {}: {e}", s.topic);
                            }
                        }
                        if use_ha {
                            for t in ha::COMMANDS.into_iter().chain([ha::ZONE_SET_FILTER, ha::SPACE_SET_FILTER, ha::LIGHT_CONFIGS, ha::SELECT_CONFIGS]) {
                                if let Err(e) = client.subscribe(t, QoS::AtLeastOnce).await {
                                    tracing::warn!("MQTT subscribe {t}: {e}");
                                }
                            }
                            sent.clear();
                            publish(&client, ha::AVAILABILITY, "online");
                            for t in ha::RETIRED_CONFIGS {
                                publish(&client, t, "");
                            }
                            publish_ha(&shared, &client, &mut sent);
                        } else {
                            // Take Helioma out of Home Assistant if it was there before.
                            for (t, p) in ha::removal(&shared.project.borrow()) {
                                publish(&client, &t, &p);
                            }
                        }
                        connected = true;
                        set_status(&shared, SourceStatus { enabled: true, ok: true, error: None, updated: Some(chrono::Utc::now().timestamp()), via: None });
                    }
                    Ok(Event::Incoming(Packet::Publish(p))) if use_ha && ha::is_dynamic_config(&p.topic) => {
                        // A zone or space deleted while Helioma was away: take it out of Home Assistant.
                        if ha::stale_config(&p.topic, &p.payload, &shared.project.borrow()) {
                            tracing::info!("Home Assistant: removing {}", p.topic);
                            publish(&client, &p.topic, "");
                        }
                    }
                    Ok(Event::Incoming(Packet::Publish(p))) if use_ha && ha::is_command(&p.topic) => {
                        if p.topic == ha::HA_STATUS {
                            if p.payload.as_ref() == b"online" {
                                // Home Assistant restarted: announce everything again.
                                sent.clear();
                                publish_ha(&shared, &client, &mut sent);
                            }
                            continue;
                        }
                        let project = shared.project.borrow().clone();
                        match ha::command(&p.topic, &p.payload, &project) {
                            Ok(mut patch) => match shared.change_light({
                                patch.by = crate::state::SetBy::HomeAssistant;
                                patch
                            }) {
                                Ok(_) => tracing::info!("Home Assistant: {} {}", p.topic, String::from_utf8_lossy(&p.payload)),
                                Err(e) => tracing::warn!("Home Assistant {}: {e}", p.topic),
                            },
                            Err(e) => tracing::warn!("Home Assistant {}: {e}", p.topic),
                        }
                        // Send the state back even when nothing changed, so Home Assistant's
                        // optimistic view snaps back.
                        sent.retain(|k, _| !k.ends_with("/state"));
                        publish_ha(&shared, &client, &mut sent);
                    }
                    Ok(Event::Incoming(Packet::Publish(p))) => {
                        for s in sensors.iter().filter(|s| topic_matches(s.topic.trim(), &p.topic)) {
                            match parse_payload(&p.payload, s.field.as_deref()) {
                                Some(v) => set_signal(&shared, &format!("sensor.{}", s.id), v, "mqtt", s.unit.as_deref()),
                                None => tracing::debug!("MQTT {}: no number in payload", p.topic),
                            }
                        }
                        shared.inputs.lock().unwrap().mqtt.updated = Some(chrono::Utc::now().timestamp());
                    }
                    Ok(_) => {}
                    Err(e) => {
                        tracing::warn!("MQTT {}:{}: {e}", m.host, m.port);
                        set_status(&shared, SourceStatus { enabled: true, ok: false, error: Some(e.to_string()), updated: None, via: None });
                        failed = true;
                        connected = false;
                    }
                },
                _ = check.tick() => {
                    if config(&shared) != current {
                        break;
                    }
                    // Scene or mode names, and the schedule change without a light change.
                    if use_ha && connected {
                        publish_ha(&shared, &client, &mut sent);
                    }
                }
            }
            if failed {
                // Back off before the event loop reconnects, but notice config changes.
                for _ in 0..5 {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    if config(&shared) != current {
                        break;
                    }
                }
                if config(&shared) != current {
                    break;
                }
                failed = false;
            }
        }
        if use_ha && connected {
            publish(&client, ha::AVAILABILITY, "offline");
        }
        let _ = client.disconnect().await;
        // Let the event loop send the last messages and the disconnect.
        let _ = tokio::time::timeout(Duration::from_millis(500), async {
            while events.poll().await.is_ok() {}
        })
        .await;
    }
}

/// A retained message. Never waits: the queue is large and a full one only drops a state update
/// that the next tick sends again.
fn publish(client: &AsyncClient, topic: &str, payload: &str) {
    if let Err(e) = client.try_publish(topic, QoS::AtLeastOnce, true, payload.as_bytes().to_vec()) {
        tracing::warn!("MQTT publish {topic}: {e}");
    }
}

/// Send Home Assistant discovery and state messages that changed since the last send.
fn publish_ha(
    shared: &Shared,
    client: &AsyncClient,
    sent: &mut std::collections::HashMap<String, String>,
) {
    let project = shared.project.borrow().clone();
    let light = shared.light.borrow().clone();
    let sched = shared.schedule.lock().unwrap().clone();
    let inputs = shared.inputs.lock().unwrap().clone();
    let health = shared
        .health
        .lock()
        .unwrap()
        .as_ref()
        .map(|h| ha::health(h, &inputs));
    let msgs: Vec<(String, String)> = ha::discovery(&project)
        .into_iter()
        .chain(ha::state(&light, &project, &sched))
        .chain(health)
        .collect();
    // Zones and spaces deleted since they were announced: remove their entities.
    let gone: Vec<String> = sent
        .keys()
        .filter(|t| ha::is_dynamic_config(t) && !msgs.iter().any(|(m, _)| m == *t))
        .cloned()
        .collect();
    for t in gone {
        publish(client, &t, "");
        sent.remove(&t);
    }
    for (topic, payload) in msgs {
        if sent.get(&topic) != Some(&payload) {
            publish(client, &topic, &payload);
            sent.insert(topic, payload);
        }
    }
}

async fn wait_for_change(shared: &Shared, current: &(Option<MqttSettings>, Vec<SensorInput>)) {
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if config(shared) != *current {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wildcards() {
        assert!(topic_matches("home/lux", "home/lux"));
        assert!(topic_matches("home/+/lux", "home/kitchen/lux"));
        assert!(topic_matches("zigbee2mqtt/#", "zigbee2mqtt/sensor/a"));
        assert!(!topic_matches("home/+/lux", "home/kitchen/temp"));
        assert!(!topic_matches("home/lux", "home/lux/x"));
    }
}
