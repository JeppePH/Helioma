//! Saved scenes and modes. A mode is a list of time slots; each slot starts at a clock time or a
//! sun event (with an offset) and shows a scene. This is a scheduler, not a rules engine
//! (decision 0002): the active slot is simply the one that started last.

use crate::render::Scene;
use crate::sun::{event_utc_minutes, SunEvent};
use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};

/// A scene in the project's library.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedScene {
    pub id: String,
    pub name: String,
    #[serde(flatten)]
    pub scene: Scene,
}

/// Where the installation is, for sun times. Degrees; east and north positive.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Site {
    pub latitude: f64,
    pub longitude: f64,
}

/// The site's time zone, when the project names a valid one.
pub fn site_tz(project: &crate::model::Project) -> Option<chrono_tz::Tz> {
    project.timezone.as_deref()?.parse().ok()
}

/// Hours since local midnight (7.5 = 07:30) in the site's time zone.
pub fn local_hours(project: &crate::model::Project, now: DateTime<Utc>) -> f64 {
    use chrono::Timelike;
    let t = match site_tz(project) {
        Some(tz) => now.with_timezone(&tz).time(),
        None => now.with_timezone(&chrono::Local).time(),
    };
    t.num_seconds_from_midnight() as f64 / 3600.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Mode {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub slots: Vec<Slot>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Slot {
    pub start: Start,
    /// Id of a saved scene.
    pub scene: String,
    /// Brightness to set when the slot starts (0..1). None: keep the current brightness.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brightness: Option<f32>,
    /// Crossfade into the slot's scene, in seconds.
    #[serde(default = "default_fade")]
    pub fade: f32,
    /// Show another scene while a signal is above or below a value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instead: Option<crate::signals::Instead>,
    /// Days the slot starts on, 1 = Monday to 7 = Sunday. Empty: every day.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub days: Vec<u8>,
}

impl Slot {
    pub fn runs_on(&self, date: NaiveDate) -> bool {
        use chrono::Datelike;
        self.days.is_empty()
            || self
                .days
                .contains(&(date.weekday().number_from_monday() as u8))
    }
}

impl Slot {
    /// The scene to show now: the other scene while its condition holds.
    pub fn scene_now<'a>(
        &'a self,
        signals: &crate::signals::Signals,
        now_unix: i64,
    ) -> (&'a str, bool) {
        match &self.instead {
            Some(i) if i.holds(signals, now_unix) => (i.scene.as_str(), true),
            _ => (self.scene.as_str(), false),
        }
    }
}

fn default_fade() -> f32 {
    30.0
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Start {
    /// Minutes after local midnight.
    Clock { minute: u32 },
    /// A sun event plus `offset` minutes (negative: before).
    Sun {
        event: SunEvent,
        #[serde(default)]
        offset: i32,
    },
}

impl Start {
    /// Local start time on `date`, or None when it cannot be known (sun event without a site,
    /// or no such event that day).
    pub fn on<Tz: TimeZone>(
        &self,
        date: NaiveDate,
        site: Option<Site>,
        tz: &Tz,
    ) -> Option<NaiveDateTime> {
        match *self {
            Start::Clock { minute } => {
                Some(date.and_hms_opt(0, 0, 0)? + Duration::minutes(minute.min(1439) as i64))
            }
            Start::Sun { event, offset } => {
                let site = site?;
                let m = event_utc_minutes(date, site.latitude, site.longitude, event)?;
                let utc: DateTime<Utc> = Utc.from_utc_datetime(&date.and_hms_opt(0, 0, 0)?)
                    + Duration::seconds((m * 60.0).round() as i64)
                    + Duration::minutes(offset as i64);
                Some(utc.with_timezone(tz).naive_local())
            }
        }
    }
}

/// Which slot of a mode is on at `now`, since when, and what comes next.
#[derive(Debug, Clone, PartialEq)]
pub struct Active {
    pub slot: usize,
    pub since: NaiveDateTime,
    pub next: Option<(usize, NaiveDateTime)>,
}

pub fn active_slot<Tz: TimeZone>(
    mode: &Mode,
    site: Option<Site>,
    now: NaiveDateTime,
    tz: &Tz,
) -> Option<Active> {
    let today = now.date();
    let mut starts: Vec<(NaiveDateTime, usize)> = Vec::new();
    // A week back, so slots for some days only still find the last one that started.
    for back in (-1i64..=7).rev() {
        let day = today - Duration::days(back);
        for (i, s) in mode.slots.iter().enumerate() {
            if !s.runs_on(day) {
                continue;
            }
            if let Some(t) = s.start.on(day, site, tz) {
                starts.push((t, i));
            }
        }
    }
    starts.sort();
    let pos = starts.iter().rposition(|(t, _)| *t <= now)?;
    let (since, slot) = starts[pos];
    let next = starts.get(pos + 1).map(|(t, i)| (*i, *t));
    Some(Active { slot, since, next })
}

/// Today's sun times at the site, as local "HH:MM" (None for events that don't happen).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct SunToday {
    pub dawn: Option<String>,
    pub sunrise: Option<String>,
    pub noon: Option<String>,
    pub sunset: Option<String>,
    pub dusk: Option<String>,
}

pub fn sun_today<Tz: TimeZone>(site: Site, date: NaiveDate, tz: &Tz) -> SunToday {
    let at = |event| {
        Start::Sun { event, offset: 0 }
            .on(date, Some(site), tz)
            .map(|t| t.format("%H:%M").to_string())
    };
    SunToday {
        dawn: at(SunEvent::Dawn),
        sunrise: at(SunEvent::Sunrise),
        noon: at(SunEvent::Noon),
        sunset: at(SunEvent::Sunset),
        dusk: at(SunEvent::Dusk),
    }
}

/// What the scheduler is doing, for the UI.
#[derive(Debug, Clone, Default, Serialize)]
pub struct ScheduleStatus {
    /// Local time on the engine's computer.
    pub now: String,
    pub mode: Option<String>,
    pub slot: Option<usize>,
    pub scene: Option<String>,
    pub since: Option<String>,
    pub next_slot: Option<usize>,
    pub next_at: Option<String>,
    /// Unix seconds; `i64::MAX` means until resumed.
    pub override_until: Option<i64>,
    pub sun: Option<SunToday>,
    /// The slot shows its other scene because of a signal.
    pub instead: bool,
    /// Why the mode cannot run (no slots, sun slots without a location).
    pub problem: Option<String>,
    /// Spaces with modes of their own, by space id (without `now` and `sun`).
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub spaces: std::collections::BTreeMap<String, ScheduleStatus>,
    /// What the Scenes or Modes page plays while it is open (on top of Live's choice).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub editor: Option<crate::editor::Preview>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    fn mode() -> Mode {
        let slot = |start, scene: &str| Slot {
            start,
            scene: scene.into(),
            brightness: None,
            fade: 30.0,
            instead: None,
            days: vec![],
        };
        Mode {
            id: "home".into(),
            name: "Home".into(),
            slots: vec![
                slot(Start::Clock { minute: 7 * 60 }, "day"),
                slot(
                    Start::Sun {
                        event: SunEvent::Sunset,
                        offset: -30,
                    },
                    "evening",
                ),
                slot(Start::Clock { minute: 23 * 60 }, "night"),
            ],
        }
    }

    const CPH: Site = Site {
        latitude: 55.676,
        longitude: 12.568,
    };

    fn at(d: u32, h: u32, m: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 12, d)
            .unwrap()
            .and_hms_opt(h, m, 0)
            .unwrap()
    }

    #[test]
    fn weekend_slots_start_only_at_weekends() {
        let tz = FixedOffset::east_opt(3600).unwrap();
        let mut m = mode();
        // Weekends: a late start at 09:00 instead of 07:00.
        m.slots[0].days = vec![1, 2, 3, 4, 5];
        let mut late = m.slots[0].clone();
        late.start = Start::Clock { minute: 9 * 60 };
        late.scene = "lazy".into();
        late.days = vec![6, 7];
        m.slots.push(late);
        let at = |d, h| {
            NaiveDate::from_ymd_opt(2026, 12, d)
                .unwrap()
                .and_hms_opt(h, 0, 0)
                .unwrap()
        };
        // 2026-12-12 is a Saturday: 08:00 is still the night before, 10:00 the lazy slot.
        assert_ne!(active_slot(&m, Some(CPH), at(12, 8), &tz).unwrap().slot, 0);
        assert_eq!(active_slot(&m, Some(CPH), at(12, 10), &tz).unwrap().slot, 3);
        // Tuesday 08:00: the weekday slot.
        assert_eq!(active_slot(&m, Some(CPH), at(8, 8), &tz).unwrap().slot, 0);
    }

    #[test]
    fn picks_the_slot_that_started_last() {
        let tz = FixedOffset::east_opt(3600).unwrap(); // Copenhagen in winter
        let m = mode();
        // Sunset in Copenhagen on 8 Dec is about 15:37 local, so evening starts about 15:07.
        let a = active_slot(&m, Some(CPH), at(8, 12, 0), &tz).unwrap();
        assert_eq!(a.slot, 0);
        let (next, t) = a.next.unwrap();
        assert_eq!(next, 1);
        assert!(t > at(8, 14, 55) && t < at(8, 15, 20), "evening at {t}");
        assert_eq!(
            active_slot(&m, Some(CPH), at(8, 16, 0), &tz).unwrap().slot,
            1
        );
        assert_eq!(
            active_slot(&m, Some(CPH), at(8, 23, 30), &tz).unwrap().slot,
            2
        );
        // After midnight the night slot from yesterday is still on.
        let a = active_slot(&m, Some(CPH), at(9, 2, 0), &tz).unwrap();
        assert_eq!(a.slot, 2);
        assert_eq!(a.since, at(8, 23, 0));
    }

    #[test]
    fn sun_slots_need_a_site() {
        let tz = FixedOffset::east_opt(3600).unwrap();
        // Without a site the evening slot is skipped: day runs until night.
        assert_eq!(
            active_slot(&mode(), None, at(8, 18, 0), &tz).unwrap().slot,
            0
        );
    }

    #[test]
    fn empty_mode_has_no_slot() {
        let tz = FixedOffset::east_opt(0).unwrap();
        let m = Mode {
            id: "x".into(),
            name: "x".into(),
            slots: vec![],
        };
        assert_eq!(active_slot(&m, None, at(8, 12, 0), &tz), None);
    }

    #[test]
    fn scenes_keep_their_layers_flat_in_json() {
        let s = SavedScene {
            id: "a".into(),
            name: "A".into(),
            scene: Scene::warm_white(),
        };
        let v = serde_json::to_value(&s).unwrap();
        assert!(v["layers"].is_array());
        assert_eq!(serde_json::from_value::<SavedScene>(v).unwrap(), s);
    }
}
