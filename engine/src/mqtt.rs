//! Sensors from an MQTT broker: each configured topic becomes a `sensor.<id>` signal.

use crate::app::Shared;
use crate::signals::{parse_payload, SensorInput};
use crate::state::MqttSettings;
use crate::weather::{set_signal, SourceStatus};
use rumqttc::{AsyncClient, Event, MqttOptions, Packet, QoS};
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
        let (client, mut events) = AsyncClient::new(opts, 64);
        let mut check = tokio::time::interval(Duration::from_secs(2));
        let current = (Some(m.clone()), sensors.clone());
        let mut failed = false;
        loop {
            tokio::select! {
                ev = events.poll() => match ev {
                    Ok(Event::Incoming(Packet::ConnAck(_))) => {
                        tracing::info!("MQTT connected to {}:{}", m.host, m.port);
                        for s in &sensors {
                            if let Err(e) = client.subscribe(s.topic.trim(), QoS::AtMostOnce).await {
                                tracing::warn!("MQTT subscribe {}: {e}", s.topic);
                            }
                        }
                        set_status(&shared, SourceStatus { enabled: true, ok: true, error: None, updated: Some(chrono::Utc::now().timestamp()) });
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
                        set_status(&shared, SourceStatus { enabled: true, ok: false, error: Some(e.to_string()), updated: None });
                        failed = true;
                    }
                },
                _ = check.tick() => {
                    if config(&shared) != current {
                        break;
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
        let _ = client.disconnect().await;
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
