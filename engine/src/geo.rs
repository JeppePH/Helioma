//! Finding the site: search a place by name, or guess where this PC is from its internet address.
//!
//! Only the UI asks for these, when someone sets the location. Nothing that keeps the lights running
//! depends on them: the project stores plain latitude and longitude.

use serde::Serialize;
use std::time::Duration;

/// A place to use as the site.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Place {
    /// e.g. "Aarhus"
    pub name: String,
    /// Region and country, e.g. "Central Jutland, Denmark".
    pub detail: String,
    pub latitude: f64,
    pub longitude: f64,
    /// IANA time zone, e.g. `Europe/Copenhagen`, when the service gives one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timezone: Option<String>,
}

fn client() -> reqwest::Client {
    crate::http::client(Duration::from_secs(10))
}

fn text(v: &serde_json::Value) -> Option<String> {
    v.as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn join(parts: &[Option<String>]) -> String {
    let mut out: Vec<&str> = Vec::new();
    for p in parts.iter().flatten() {
        if !out.contains(&p.as_str()) {
            out.push(p);
        }
    }
    out.join(", ")
}

/// Places matching `name`, best first (Open-Meteo geocoding, no key needed).
pub async fn search(name: &str) -> anyhow::Result<Vec<Place>> {
    let r = client()
        .get("https://geocoding-api.open-meteo.com/v1/search")
        .query(&[
            ("name", name),
            ("count", "8"),
            ("format", "json"),
            ("language", "en"),
        ])
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| anyhow::anyhow!(crate::http::explain("place search failed", &e)))?;
    let v: serde_json::Value = r
        .json()
        .await
        .map_err(|e| anyhow::anyhow!(crate::http::explain("place search failed", &e)))?;
    Ok(parse_search(&v))
}

pub fn parse_search(v: &serde_json::Value) -> Vec<Place> {
    let Some(list) = v["results"].as_array() else {
        return Vec::new(); // no match: Open-Meteo leaves "results" out
    };
    list.iter()
        .filter_map(|p| {
            Some(Place {
                name: text(&p["name"])?,
                detail: join(&[text(&p["admin1"]), text(&p["country"])]),
                latitude: p["latitude"].as_f64()?,
                longitude: p["longitude"].as_f64()?,
                timezone: text(&p["timezone"]),
            })
        })
        .collect()
}

/// Roughly where this PC is, from its public internet address (city level). Tries two free
/// services, so one being down or rate limited is not the end.
pub async fn here() -> anyhow::Result<Place> {
    let c = client();
    let mut errors = Vec::new();
    for (url, parse) in [
        (
            "https://ipapi.co/json/",
            parse_ipapi as fn(&serde_json::Value) -> Option<Place>,
        ),
        ("https://ipwho.is/", parse_ipwhois),
    ] {
        let got = async {
            let v: serde_json::Value =
                async { c.get(url).send().await?.error_for_status()?.json().await }
                    .await
                    .map_err(|e| anyhow::anyhow!(crate::http::explain("request failed", &e)))?;
            parse(&v).ok_or_else(|| anyhow::anyhow!("no position in the answer"))
        }
        .await;
        match got {
            Ok(p) => return Ok(p),
            Err(e) => {
                let host = url.split('/').nth(2).unwrap_or(url);
                tracing::warn!("location from {host}: {e:#}");
                errors.push(format!("{host}: {e}"));
            }
        }
    }
    anyhow::bail!("could not find this PC's location ({})", errors.join("; "))
}

fn position(lat: &serde_json::Value, lon: &serde_json::Value) -> Option<(f64, f64)> {
    let (la, lo) = (lat.as_f64()?, lon.as_f64()?);
    // 0,0 is what some services answer for an unknown address.
    (la != 0.0 || lo != 0.0).then_some((la, lo))
}

pub fn parse_ipapi(v: &serde_json::Value) -> Option<Place> {
    if v["error"].as_bool() == Some(true) {
        return None;
    }
    let (latitude, longitude) = position(&v["latitude"], &v["longitude"])?;
    Some(Place {
        name: text(&v["city"]).unwrap_or_else(|| "This PC".into()),
        detail: join(&[text(&v["region"]), text(&v["country_name"])]),
        latitude,
        longitude,
        timezone: text(&v["timezone"]),
    })
}

pub fn parse_ipwhois(v: &serde_json::Value) -> Option<Place> {
    if v["success"].as_bool() == Some(false) {
        return None;
    }
    let (latitude, longitude) = position(&v["latitude"], &v["longitude"])?;
    Some(Place {
        name: text(&v["city"]).unwrap_or_else(|| "This PC".into()),
        detail: join(&[text(&v["region"]), text(&v["country"])]),
        latitude,
        longitude,
        timezone: text(&v["timezone"]["id"]),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn search_results() {
        let v = json!({"results": [
            {"id": 2624652, "name": "Aarhus", "latitude": 56.15674, "longitude": 10.21076,
             "country_code": "DK", "admin1": "Central Jutland", "timezone": "Europe/Copenhagen",
             "country": "Denmark"},
            {"id": 1, "name": "Monaco", "latitude": 43.73, "longitude": 7.42,
             "admin1": "Monaco", "country": "Monaco"},
            {"id": 2, "name": "Broken"}
        ], "generationtime_ms": 0.5});
        let p = parse_search(&v);
        assert_eq!(p.len(), 2);
        assert_eq!(p[0].name, "Aarhus");
        assert_eq!(p[0].detail, "Central Jutland, Denmark");
        assert_eq!(p[0].timezone.as_deref(), Some("Europe/Copenhagen"));
        assert_eq!(p[1].detail, "Monaco"); // region and country the same: once
        assert_eq!(p[1].timezone, None);
        assert!(parse_search(&json!({"generationtime_ms": 0.3})).is_empty());
    }

    #[test]
    fn ip_services() {
        let a = parse_ipapi(
            &json!({"ip": "1.2.3.4", "city": "Odense", "region": "South Denmark",
            "country_name": "Denmark", "latitude": 55.4, "longitude": 10.38,
            "timezone": "Europe/Copenhagen"}),
        )
        .unwrap();
        assert_eq!((a.name.as_str(), a.latitude), ("Odense", 55.4));
        assert!(parse_ipapi(&json!({"error": true, "reason": "RateLimited"})).is_none());
        assert!(parse_ipapi(&json!({"latitude": 0.0, "longitude": 0.0})).is_none());

        let b = parse_ipwhois(
            &json!({"success": true, "city": "Odense", "region": "South Denmark",
            "country": "Denmark", "latitude": 55.4, "longitude": 10.38,
            "timezone": {"id": "Europe/Copenhagen", "utc": "+01:00"}}),
        )
        .unwrap();
        assert_eq!(b.timezone.as_deref(), Some("Europe/Copenhagen"));
        assert!(parse_ipwhois(&json!({"success": false, "message": "Reserved range"})).is_none());
    }
}
