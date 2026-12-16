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
    /// Where the data came from when it is not the usual source, e.g.
    /// "MET Norway (Open-Meteo not reachable)".
    pub via: Option<String>,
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
    let client = crate::http::client(Duration::from_secs(20));
    let mut project_rx = shared.project.subscribe();
    loop {
        let (enabled, site) = {
            let p = project_rx.borrow_and_update();
            (p.weather, p.site)
        };
        let wait = match (enabled, site) {
            (true, Some(site)) => match fetch_any(&client, site.latitude, site.longitude).await {
                Ok((values, via)) => {
                    for (name, v, unit) in values {
                        set_signal(&shared, name, v, "weather", Some(unit));
                    }
                    let mut st = shared.inputs.lock().unwrap();
                    st.weather = SourceStatus {
                        enabled: true,
                        ok: true,
                        error: None,
                        updated: Some(chrono::Utc::now().timestamp()),
                        via,
                    };
                    EVERY
                }
                Err(e) => {
                    tracing::warn!("weather: {e:#}");
                    let mut st = shared.inputs.lock().unwrap();
                    st.weather.enabled = true;
                    st.weather.ok = false;
                    st.weather.error = Some(format!("{e:#}"));
                    st.weather.via = None;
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

type Values = Vec<(&'static str, f64, &'static str)>;

/// The weather from Open-Meteo, or from MET Norway when Open-Meteo can't be reached. Open-Meteo is
/// tried first every time, so it takes over again by itself once it is back.
async fn fetch_any(
    client: &reqwest::Client,
    lat: f64,
    lon: f64,
) -> anyhow::Result<(Values, Option<String>)> {
    let first = match fetch(client, lat, lon).await {
        Ok(v) => return Ok((v, None)),
        Err(e) => e,
    };
    tracing::warn!("weather: {first:#}; trying MET Norway");
    match fetch_met(client, lat, lon).await {
        Ok(v) => Ok((v, Some("MET Norway (Open-Meteo not reachable)".into()))),
        Err(second) => Err(anyhow::anyhow!("{first:#}. Backup: {second:#}")),
    }
}

async fn fetch(
    client: &reqwest::Client,
    lat: f64,
    lon: f64,
) -> anyhow::Result<Vec<(&'static str, f64, &'static str)>> {
    let short = |e: reqwest::Error| {
        anyhow::anyhow!(crate::http::explain(
            "can't get the weather from Open-Meteo",
            &e
        ))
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

/// MET Norway's Locationforecast (free, no key; asks for at most 4 decimals in the position).
pub fn met_url(lat: f64, lon: f64) -> String {
    format!("https://api.met.no/weatherapi/locationforecast/2.0/complete?lat={lat:.4}&lon={lon:.4}")
}

async fn fetch_met(client: &reqwest::Client, lat: f64, lon: f64) -> anyhow::Result<Values> {
    let short = |e: reqwest::Error| {
        anyhow::anyhow!(crate::http::explain(
            "can't get the weather from MET Norway",
            &e
        ))
    };
    let v: serde_json::Value = client
        .get(met_url(lat, lon))
        // MET's terms ask every app to name itself with a way to reach its maker.
        .header(
            reqwest::header::USER_AGENT,
            concat!(
                "Helioma/",
                env!("CARGO_PKG_VERSION"),
                " github.com/JeppePH/Helioma"
            ),
        )
        .send()
        .await
        .map_err(short)?
        .error_for_status()
        .map_err(short)?
        .json()
        .await
        .map_err(short)?;
    let is_day = crate::sun::elevation(chrono::Utc::now(), lat, lon) > 0.0;
    let out = parse_met(&v, chrono::Utc::now(), is_day);
    anyhow::ensure!(!out.is_empty(), "no current weather in MET Norway's answer");
    Ok(out)
}

/// The same signals as [`parse_open_meteo`], from a MET Norway Locationforecast answer: the forecast
/// step nearest `now`. Wind comes in m/s and is turned into km/h; precipitation is the next hour's.
pub fn parse_met(
    v: &serde_json::Value,
    now: chrono::DateTime<chrono::Utc>,
    is_day: bool,
) -> Values {
    let Some(steps) = v["properties"]["timeseries"].as_array() else {
        return Vec::new();
    };
    let at = |s: &serde_json::Value| {
        s["time"]
            .as_str()
            .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
            .map(|t| (t.with_timezone(&chrono::Utc) - now).num_seconds().abs())
            .unwrap_or(i64::MAX)
    };
    let Some(step) = steps.iter().min_by_key(|s| at(s)) else {
        return Vec::new();
    };
    let d = &step["data"];
    let now_ = &d["instant"]["details"];
    let next = if d["next_1_hours"].is_object() {
        &d["next_1_hours"]
    } else {
        &d["next_6_hours"]
    };
    let mut out = Vec::new();
    let mut put = |x: Option<f64>, name: &'static str, unit: &'static str| {
        if let Some(x) = x {
            out.push((name, (x * 100.0).round() / 100.0, unit));
        }
    };
    put(
        now_["air_temperature"].as_f64(),
        "weather.temperature",
        "°C",
    );
    put(
        now_["cloud_area_fraction"].as_f64(),
        "weather.cloud_cover",
        "%",
    );
    put(
        next["details"]["precipitation_amount"].as_f64(),
        "weather.precipitation",
        "mm",
    );
    put(
        now_["wind_speed"].as_f64().map(|x| x * 3.6),
        "weather.wind_speed",
        "km/h",
    );
    put(
        now_["wind_from_direction"].as_f64(),
        "weather.wind_direction",
        "°",
    );
    put(
        now_["wind_speed_of_gust"].as_f64().map(|x| x * 3.6),
        "weather.wind_gusts",
        "km/h",
    );
    put(now_["relative_humidity"].as_f64(), "weather.humidity", "%");
    put(
        next["summary"]["symbol_code"]
            .as_str()
            .and_then(wmo_from_symbol),
        "weather.code",
        "WMO",
    );
    if !out.is_empty() {
        out.push(("weather.is_day", if is_day { 1.0 } else { 0.0 }, ""));
    }
    out
}

/// The nearest WMO weather code (as Open-Meteo gives) for a MET Norway symbol such as
/// `lightrainshowers_night` or `heavysnowandthunder`.
pub fn wmo_from_symbol(symbol: &str) -> Option<f64> {
    let base = symbol.split('_').next().unwrap_or(symbol);
    if base.ends_with("andthunder") {
        return Some(95.0);
    }
    let code = match base {
        "clearsky" => 0,
        "fair" => 1,
        "partlycloudy" => 2,
        "cloudy" => 3,
        "fog" => 45,
        "lightrain" => 61,
        "rain" => 63,
        "heavyrain" => 65,
        "lightsleet" => 66,
        "sleet" | "heavysleet" => 67,
        "lightsnow" => 71,
        "snow" => 73,
        "heavysnow" => 75,
        "lightrainshowers" => 80,
        "rainshowers" => 81,
        "heavyrainshowers" => 82,
        "lightsleetshowers" | "sleetshowers" | "heavysleetshowers" => 85,
        "lightsnowshowers" | "snowshowers" => 85,
        "heavysnowshowers" => 86,
        _ => return None,
    };
    Some(code as f64)
}

/// The time of day (`time.hour`) and the sun's height above the horizon (`sun.elevation`, degrees)
/// every few seconds, so layers that follow them change smoothly.
/// The clock and sun signals at `utc`: (name, value, source, unit). The live task and the day
/// simulator both use this, so a simulated time sees exactly what the lights would see then.
pub fn clock_signals(
    project: &crate::model::Project,
    utc: chrono::DateTime<chrono::Utc>,
) -> Vec<(&'static str, f64, &'static str, &'static str)> {
    // Time of day as hours (7.5 = 07:30) in the site's time zone, for layers that follow it.
    let hours = crate::schedule::local_hours(project, utc);
    let mut out = vec![("time.hour", (hours * 1000.0).round() / 1000.0, "clock", "h")];
    if let Some(s) = project.site {
        let (e, a) = crate::sun::position(utc, s.latitude, s.longitude);
        out.push(("sun.elevation", (e * 100.0).round() / 100.0, "sun", "°"));
        out.push(("sun.azimuth", (a * 100.0).round() / 100.0, "sun", "°"));
    }
    out
}

pub async fn run_sun(shared: Arc<Shared>) {
    loop {
        let now = chrono::Utc::now();
        let values = clock_signals(&shared.project.borrow(), now);
        for (name, value, source, unit) in values {
            set_signal(&shared, name, value, source, Some(unit));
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

    #[test]
    fn parses_met_norway() {
        let v: serde_json::Value = serde_json::from_str(
            r#"{"properties":{"timeseries":[
            {"time":"2026-12-15T18:00:00Z","data":{"instant":{"details":{"air_temperature":1.0}}}},
            {"time":"2026-12-15T19:00:00Z","data":{"instant":{"details":{
              "air_temperature":3.2,"cloud_area_fraction":87.5,"relative_humidity":91.3,
              "wind_speed":5.0,"wind_from_direction":240.1,"wind_speed_of_gust":10.0}},
              "next_1_hours":{"summary":{"symbol_code":"lightrainshowers_night"},
              "details":{"precipitation_amount":0.4}}}},
            {"time":"2026-12-15T20:00:00Z","data":{"instant":{"details":{"air_temperature":9.0}}}}
            ]}}"#,
        )
        .unwrap();
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-15T19:20:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let out = parse_met(&v, now, false);
        assert_eq!(out.len(), 9);
        assert!(out.contains(&("weather.temperature", 3.2, "°C")));
        assert!(out.contains(&("weather.wind_speed", 18.0, "km/h")));
        assert!(out.contains(&("weather.wind_gusts", 36.0, "km/h")));
        assert!(out.contains(&("weather.wind_direction", 240.1, "°")));
        assert!(out.contains(&("weather.precipitation", 0.4, "mm")));
        assert!(out.contains(&("weather.code", 80.0, "WMO")));
        assert!(out.contains(&("weather.is_day", 0.0, "")));
        assert!(parse_met(&serde_json::json!({}), now, true).is_empty());
    }

    #[test]
    fn maps_met_symbols_to_wmo() {
        assert_eq!(wmo_from_symbol("clearsky_day"), Some(0.0));
        assert_eq!(wmo_from_symbol("cloudy"), Some(3.0));
        assert_eq!(
            wmo_from_symbol("heavysnowshowersandthunder_night"),
            Some(95.0)
        );
        assert_eq!(wmo_from_symbol("whatever"), None);
    }
}
