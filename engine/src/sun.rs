#![allow(clippy::inconsistent_digit_grouping, clippy::excessive_precision)]
//! Sun times for a place and date (NOAA solar calculator, accurate to about a minute).

use chrono::{Datelike, NaiveDate};
use serde::{Deserialize, Serialize};

/// A sun event a mode slot can start at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SunEvent {
    /// Civil dawn: the sun 6° below the horizon, morning.
    Dawn,
    Sunrise,
    Noon,
    Sunset,
    /// Civil dusk: the sun 6° below the horizon, evening.
    Dusk,
}

/// Minutes after UTC midnight of `date` when `event` happens at `lat`, `lon` (degrees, east
/// positive). None when the sun does not reach that height that day (polar day or night).
pub fn event_utc_minutes(date: NaiveDate, lat: f64, lon: f64, event: SunEvent) -> Option<f64> {
    // Julian century at noon UTC of the date, corrected for longitude.
    let jd = date.num_days_from_ce() as f64 + 1_721_424.5 + 0.5 - lon / 360.0;
    let t = (jd - 2_451_545.0) / 36_525.0;
    let (decl, eq_time) = decl_eq_time(t);
    let noon = 720.0 - 4.0 * lon - eq_time;
    let zenith: f64 = match event {
        SunEvent::Noon => return Some(noon),
        SunEvent::Sunrise | SunEvent::Sunset => 90.833,
        SunEvent::Dawn | SunEvent::Dusk => 96.0,
    };
    let latr = lat.to_radians();
    let cos_ha = zenith.to_radians().cos() / (latr.cos() * decl.cos()) - latr.tan() * decl.tan();
    if !(-1.0..=1.0).contains(&cos_ha) {
        return None;
    }
    let ha = cos_ha.acos().to_degrees();
    Some(match event {
        SunEvent::Dawn | SunEvent::Sunrise => noon - 4.0 * ha,
        _ => noon + 4.0 * ha,
    })
}

/// Solar declination (radians) and the equation of time (minutes) at Julian century `t`.
fn decl_eq_time(t: f64) -> (f64, f64) {
    let l0 = (280.46646 + t * (36_000.76983 + t * 0.0003032)).rem_euclid(360.0);
    let m = 357.52911 + t * (35_999.05029 - 0.0001537 * t);
    let e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
    let mr = m.to_radians();
    let c = mr.sin() * (1.914602 - t * (0.004817 + 0.000014 * t))
        + (2.0 * mr).sin() * (0.019993 - 0.000101 * t)
        + (3.0 * mr).sin() * 0.000289;
    let true_long = l0 + c;
    let omega = 125.04 - 1934.136 * t;
    let app_long = true_long - 0.00569 - 0.00478 * omega.to_radians().sin();
    let eps0 = 23.0 + (26.0 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60.0) / 60.0;
    let eps = eps0 + 0.00256 * omega.to_radians().cos();
    let decl = (eps.to_radians().sin() * app_long.to_radians().sin()).asin();
    let y = (eps.to_radians() / 2.0).tan().powi(2);
    let l0r = l0.to_radians();
    let eq_time = 4.0
        * (y * (2.0 * l0r).sin() - 2.0 * e * mr.sin() + 4.0 * e * y * mr.sin() * (2.0 * l0r).cos()
            - 0.5 * y * y * (4.0 * l0r).sin()
            - 1.25 * e * e * (2.0 * mr).sin())
        .to_degrees();
    (decl, eq_time)
}

/// Height of the sun above the horizon in degrees at `utc` (negative below it).
pub fn elevation(utc: chrono::DateTime<chrono::Utc>, lat: f64, lon: f64) -> f64 {
    position(utc, lat, lon).0
}

/// Where the sun is at `utc`: (height above the horizon, direction in degrees clockwise from
/// north: 90 east, 180 south, 270 west).
pub fn position(utc: chrono::DateTime<chrono::Utc>, lat: f64, lon: f64) -> (f64, f64) {
    let jd = utc.timestamp() as f64 / 86_400.0 + 2_440_587.5;
    let (decl, eq_time) = decl_eq_time((jd - 2_451_545.0) / 36_525.0);
    let minutes = (utc.timestamp().rem_euclid(86_400)) as f64 / 60.0;
    let true_solar = (minutes + eq_time + 4.0 * lon).rem_euclid(1440.0);
    let ha = (true_solar / 4.0 - 180.0).to_radians();
    let latr = lat.to_radians();
    let cos_zenith = latr.sin() * decl.sin() + latr.cos() * decl.cos() * ha.cos();
    let elevation = 90.0 - cos_zenith.clamp(-1.0, 1.0).acos().to_degrees();
    let azimuth = (ha
        .sin()
        .atan2(ha.cos() * latr.sin() - decl.tan() * latr.cos())
        .to_degrees()
        + 180.0)
        .rem_euclid(360.0);
    (elevation, azimuth)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hm(m: f64) -> (i64, i64) {
        let m = m.round() as i64;
        (m.div_euclid(60), m.rem_euclid(60))
    }

    #[test]
    fn copenhagen_midsummer() {
        // Copenhagen, 21 June 2026: sunrise 02:25 UTC, sunset 19:57 UTC (timeanddate.com).
        let d = NaiveDate::from_ymd_opt(2026, 6, 21).unwrap();
        let rise = event_utc_minutes(d, 55.676, 12.568, SunEvent::Sunrise).unwrap();
        let set = event_utc_minutes(d, 55.676, 12.568, SunEvent::Sunset).unwrap();
        let (rh, rm) = hm(rise);
        let (sh, sm) = hm(set);
        assert!(
            (rh * 60 + rm - (2 * 60 + 25)).abs() <= 3,
            "sunrise {rh}:{rm}"
        );
        assert!(
            (sh * 60 + sm - (19 * 60 + 57)).abs() <= 3,
            "sunset {sh}:{sm}"
        );
    }

    #[test]
    fn elevation_at_noon_and_night() {
        use chrono::TimeZone;
        // Copenhagen at solar noon on midsummer: about 57.8 degrees; at midnight below the horizon.
        let noon = chrono::Utc
            .with_ymd_and_hms(2026, 6, 21, 11, 10, 0)
            .unwrap();
        let e = elevation(noon, 55.676, 12.568);
        assert!((e - 57.8).abs() < 0.6, "{e}");
        let night = chrono::Utc
            .with_ymd_and_hms(2026, 6, 21, 23, 10, 0)
            .unwrap();
        assert!(elevation(night, 55.676, 12.568) < 0.0);
    }

    #[test]
    fn azimuth_east_south_west() {
        use chrono::TimeZone;
        let at = |h, m| chrono::Utc.with_ymd_and_hms(2026, 6, 21, h, m, 0).unwrap();
        // Copenhagen midsummer: solar noon due south; morning to the east, evening to the west.
        let (_, noon) = position(at(11, 10), 55.676, 12.568);
        assert!((noon - 180.0).abs() < 2.0, "{noon}");
        let (_, morning) = position(at(4, 0), 55.676, 12.568);
        assert!((50.0..110.0).contains(&morning), "{morning}");
        let (_, evening) = position(at(18, 0), 55.676, 12.568);
        assert!((250.0..310.0).contains(&evening), "{evening}");
    }

    #[test]
    fn polar_night_has_no_sunrise() {
        let d = NaiveDate::from_ymd_opt(2026, 12, 21).unwrap();
        assert_eq!(event_utc_minutes(d, 78.2, 15.6, SunEvent::Sunrise), None);
        assert!(event_utc_minutes(d, 78.2, 15.6, SunEvent::Noon).is_some());
    }
}
