//! Weather from Open-Meteo (free, no key) and the sun's height, as signals.

use crate::app::Shared;
use crate::signals::Signal;
use serde::Serialize;
use std::sync::Arc;
use std::time::Duration;

/// Open-Meteo updates current conditions every 15 minutes.
const EVERY: Duration = Duration::from_secs(10 * 60);
const RETRY: Duration = Duration::from_secs(2 * 60);

/// How an input source is doing, for the UI.
#[derive(Debug, Clone, Default, Serialize)]
pub struct SourceStatus {
    pub enabled: bool,
    pub ok: bool,
    pub error: Option<String>,
    /// Unix seconds of the last good update.
    pub updated: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct InputsStatus {
    pub weather: SourceStatus,
    pub mqtt: SourceStatus,
}

/// Signals from an Open-Meteo `current` response: (name, value, unit).
pub fn parse_open_meteo(v: &serde_json::Value) -> Vec<(&'static str, f64, &'static str)> {
    let cur = &v["current"];
    let fields: [(&str, &'static str, &'static str); 9] = [
        ("temperature_2m", "weather.temperature", "°C"),
        ("cloud_cover", "weather.cloud_cover", "%"),
        ("precipitation", "weather.precipitation", "mm"),
        ("wind_speed_10m", "weather.wind_speed", "km/h"),
        // Where the wind comes from, in degrees clockwise from north (0 = N, 90 = E).
        ("wind_direction_10m", "weather.wind_direction", "°"),
        ("wind_gusts_10m", "weather.wind_gusts", "km/h"),
        ("relative_humidity_2m", "weather.humidity", "%"),
        ("weather_code", "weather.code", "WMO"),
        ("is_day", "weather.is_day", ""),
    ];
    fields
        .iter()
        .filter_map(|(k, name, unit)| cur[*k].as_f64().map(|x| (*name, x, *unit)))
        .collect()
}

pub fn url(lat: f64, lon: f64) -> String {
    format!(
        "https://api.open-meteo.com/v1/forecast?latitude={lat:.3}&longitude={lon:.3}\
         &current=temperature_2m,cloud_cover,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m,relative_humidity_2m,weather_code,is_day"
    )
}

pub fn set_signal(shared: &Shared, name: &str, value: f64, source: &str, unit: Option<&str>) {
    let now = chrono::Utc::now().timestamp();
    shared.signals.send_modify(|s| {
        s.insert(
            name.to_string(),
            Signal {
                value,
                updated: now,
                source: source.into(),
                unit: unit.filter(|u| !u.is_empty()).map(str::to_string),
            },
        );
    });
}

/// Fetch the weather while it is switched on and the site is set.
pub async fn run_weather(shared: Arc<Shared>) {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("Helioma")
        .build()
        .expect("http client");
    let mut project_rx = shared.project.subscribe();
    loop {
        let (enabled, site) = {
            let p = project_rx.borrow_and_update();
            (p.weather, p.site)
        };
        let wait = match (enabled, site) {
            (true, Some(site)) => match fetch(&client, site.latitude, site.longitude).await {
                Ok(values) => {
                    for (name, v, unit) in values {
                        set_signal(&shared, name, v, "weather", Some(unit));
                    }
                    let mut st = shared.inputs.lock().unwrap();
                    st.weather = SourceStatus {
                        enabled: true,
                        ok: true,
                        error: None,
                        updated: Some(chrono::Utc::now().timestamp()),
                    };
                    EVERY
                }
                Err(e) => {
                    tracing::warn!("weather: {e:#}");
                    let mut st = shared.inputs.lock().unwrap();
                    st.weather.enabled = true;
                    st.weather.ok = false;
                    st.weather.error = Some(format!("{e:#}"));
                    RETRY
                }
            },
            (true, None) => {
                let mut st = shared.inputs.lock().unwrap();
                st.weather = SourceStatus {
                    enabled: true,
                    error: Some("set the location in Modes".into()),
                    ..Default::default()
                };
                Duration::from_secs(3600)
            }
            (false, _) => {
                shared.inputs.lock().unwrap().weather = SourceStatus::default();
                Duration::from_secs(3600)
            }
        };
        // Fetch again after `wait`, or at once when the project changes (location, switch).
        tokio::select! {
            _ = tokio::time::sleep(wait) => {}
            _ = project_rx.changed() => {}
        }
    }
}

async fn fetch(
    client: &reqwest::Client,
    lat: f64,
    lon: f64,
) -> anyhow::Result<Vec<(&'static str, f64, &'static str)>> {
    let short = |e: reqwest::Error| {
        anyhow::anyhow!("can't get the weather from Open-Meteo: {}", e.without_url())
    };
    let v: serde_json::Value = client
        .get(url(lat, lon))
        .send()
        .await
        .map_err(short)?
        .error_for_status()
        .map_err(short)?
        .json()
        .await
        .map_err(short)?;
    let out = parse_open_meteo(&v);
    anyhow::ensure!(!out.is_empty(), "no current weather in the answer");
    Ok(out)
}

/// The time of day (`time.hour`) and the sun's height above the horizon (`sun.elevation`, degrees)
/// every few seconds, so layers that follow them change smoothly.
pub async fn run_sun(shared: Arc<Shared>) {
    loop {
        // Time of day as hours (7.5 = 07:30) in the site's time zone, for layers that follow it.
        let hours = crate::schedule::local_hours(&shared.project.borrow(), chrono::Utc::now());
        set_signal(
            &shared,
            "time.hour",
            (hours * 1000.0).round() / 1000.0,
            "clock",
            Some("h"),
        );
        let site = shared.project.borrow().site;
        if let Some(s) = site {
            let e = crate::sun::elevation(chrono::Utc::now(), s.latitude, s.longitude);
            set_signal(
                &shared,
                "sun.elevation",
                (e * 100.0).round() / 100.0,
                "sun",
                Some("°"),
            );
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_current_weather() {
        let v: serde_json::Value = serde_json::from_str(
            r#"{"latitude":55.68,"current":{"time":"2026-12-08T15:45","interval":900,
            "temperature_2m":4.1,"cloud_cover":100,"precipitation":0.2,"wind_speed_10m":20.5,
            "wind_direction_10m":250,"wind_gusts_10m":41.4,
            "relative_humidity_2m":88,"weather_code":61,"is_day":0}}"#,
        )
        .unwrap();
        let out = parse_open_meteo(&v);
        assert_eq!(out.len(), 9);
        assert!(out.contains(&("weather.wind_direction", 250.0, "°")));
        assert!(out.contains(&("weather.wind_gusts", 41.4, "km/h")));
        assert!(out.contains(&("weather.cloud_cover", 100.0, "%")));
        assert!(out.contains(&("weather.temperature", 4.1, "°C")));
        assert!(parse_open_meteo(&serde_json::json!({})).is_empty());
    }
}
