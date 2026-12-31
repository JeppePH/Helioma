//! What is wrong right now, in three levels. The one list that Home Assistant and the Health panel
//! both show.
//!
//! A condition is reported once it has lasted a while, so a short dip is not an alarm, and some
//! stay up for a moment after they end, so one that comes and goes does not flicker.

use crate::health::Health;
use crate::weather::InputsStatus;
use serde::Serialize;
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// Set by the desktop app when it starts the engine again after a crash or hang.
pub const RESTARTED_ENV: &str = "HELIOMA_RESTARTED";
/// How long a restart is reported. Short, because Home Assistant's Error sensor is already on
/// meanwhile, so a new error does not switch it on again.
const RESTART_SHOWN: Duration = Duration::from_secs(600);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// Lights are not doing what they should, or may stop doing it.
    Error,
    /// The lights work, but not as well as they could.
    Warning,
    /// Works as set up; good to know.
    Info,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Issue {
    pub level: Level,
    pub text: String,
}

/// A condition that holds now.
struct Found {
    key: String,
    issue: Issue,
    /// Reported after it has held this long.
    raise: Duration,
    /// Reported until it has been gone this long.
    clear: Duration,
}

struct Tracked {
    issue: Issue,
    since: Instant,
    last: Instant,
    clear: Duration,
    raised: bool,
}

#[derive(Default)]
pub struct Tracker {
    tracked: HashMap<String, Tracked>,
    /// Send errors per node at the last update.
    errors: HashMap<String, u64>,
    /// Since when each offline node has been away, as shown.
    offline: HashMap<String, String>,
    /// When the engine was started again after a crash or hang, as shown (24-hour clock).
    restarted: Option<(Instant, String)>,
}

impl Tracker {
    /// `restarted`: the local time, when this start follows a crash or hang.
    pub fn new(restarted: Option<String>, now: Instant) -> Self {
        Self {
            restarted: restarted.map(|t| (now, t)),
            ..Default::default()
        }
    }

    /// The issues to report, most serious first. Call about once a second.
    pub fn update(
        &mut self,
        h: &Health,
        inputs: &InputsStatus,
        patch: &[String],
        now: Instant,
    ) -> Vec<Issue> {
        let found = self.find(h, inputs, patch, now);
        let order: Vec<String> = found.iter().map(|f| f.key.clone()).collect();
        for f in found {
            let t = self.tracked.entry(f.key).or_insert(Tracked {
                issue: f.issue.clone(),
                since: now,
                last: now,
                clear: f.clear,
                raised: false,
            });
            t.issue = f.issue;
            t.last = now;
            t.raised |= now.saturating_duration_since(t.since) >= f.raise;
        }
        self.tracked
            .retain(|_, t| t.last == now || now.saturating_duration_since(t.last) < t.clear);
        let mut out: Vec<(&String, &Tracked)> =
            self.tracked.iter().filter(|(_, t)| t.raised).collect();
        out.sort_by_key(|(k, t)| {
            let at = order.iter().position(|o| o == *k).unwrap_or(usize::MAX);
            (t.issue.level, at, *k)
        });
        out.into_iter().map(|(_, t)| t.issue.clone()).collect()
    }

    fn find(
        &mut self,
        h: &Health,
        inputs: &InputsStatus,
        patch: &[String],
        now: Instant,
    ) -> Vec<Found> {
        let mut out = vec![];
        let mut add = |key: String, level, text, raise, clear| {
            out.push(Found {
                key,
                issue: Issue { level, text },
                raise: Duration::from_secs(raise),
                clear: Duration::from_secs(clear),
            })
        };

        if let Some(e) = &h.project_error {
            let text = format!("Project file not loaded: {e}");
            add("project".into(), Level::Error, text, 0, 0);
        }
        self.offline.retain(|id, _| {
            h.nodes
                .iter()
                .any(|n| n.id == *id && n.online != Some(true))
        });
        for n in h.nodes.iter().filter(|n| n.online != Some(true)) {
            // Worked out once, so the text stays the same while the node is away.
            let why = self.offline.entry(n.id.clone()).or_insert_with(|| {
                n.seconds_since_reply
                    .map_or(": never answered".into(), |s| {
                        let last = chrono::Local::now() - Duration::from_secs_f32(s.max(0.0));
                        format!(" since {}", last.format("%-d %b %H:%M"))
                    })
            });
            let text = format!("Node {} ({}) offline{why}", n.name, n.ip);
            // On top of the 10 s without an answer that makes it offline.
            add(format!("offline {}", n.id), Level::Error, text, 20, 0);
        }
        if let Some(w) = &h.network.warning {
            let text = format!("Network: {w}");
            add("network".into(), Level::Error, text, 10, 0);
        }
        for n in &h.nodes {
            let before = self.errors.insert(n.id.clone(), n.errors).unwrap_or(0);
            // Fewer than before: the counters started over with a changed project.
            let new = n.errors.checked_sub(before).unwrap_or(n.errors);
            if new > 0 {
                let why = n.last_error.as_deref().unwrap_or("unknown error");
                let text = format!("Can't send to node {} ({}): {why}", n.name, n.ip);
                add(format!("send {}", n.id), Level::Error, text, 10, 60);
            }
        }
        if let Some((at, time)) = &self.restarted {
            if now.saturating_duration_since(*at) < RESTART_SHOWN {
                let text = format!("Helioma stopped answering and was restarted at {time}");
                add("restart".into(), Level::Error, text, 0, 0);
            }
        }

        if h.window.fps.round() < h.fps_target as f64 * 0.9 {
            // Without the measured rate, which would change the text all the time.
            let text = format!("Frame rate below {} fps (PC too busy)", h.fps_target);
            add("fps".into(), Level::Warning, text, 30, 30);
        }
        let w = &inputs.weather;
        if w.enabled && !w.ok {
            if let Some(e) = &w.error {
                // Fetched again every 2 minutes: more than one try has failed by then.
                add(
                    "weather".into(),
                    Level::Warning,
                    format!("Weather: {e}"),
                    300,
                    0,
                );
            }
        }
        for p in patch {
            // Long enough to finish an edit in Mapping.
            add(format!("patch {p}"), Level::Warning, p.clone(), 30, 0);
        }

        for n in h.nodes.iter().filter(|n| n.power_limited) {
            let text = format!("Node {} dimmed to its power limit", n.name);
            add(format!("power {}", n.id), Level::Info, text, 10, 60);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::health::{NetworkHealth, NodeHealth, WindowSummary};

    fn node(name: &str) -> NodeHealth {
        NodeHealth {
            id: name.to_lowercase(),
            name: name.into(),
            ip: "192.168.1.201".parse().unwrap(),
            sync: false,
            universes: 4,
            packets: 0,
            errors: 0,
            last_error: None,
            online: Some(true),
            seconds_since_reply: Some(1.0),
            amps: 1.0,
            watts: 5.0,
            power_limited: false,
        }
    }

    fn healthy(nodes: Vec<NodeHealth>) -> Health {
        Health {
            version: "test",
            uptime_s: 100,
            fps_target: 40,
            window: WindowSummary {
                fps: 40.0,
                ..Default::default()
            },
            late_frames_total: 0,
            send_errors_total: 0,
            memory_mb: None,
            pixels: 0,
            universes: 0,
            nodes,
            project_error: None,
            project_path: String::new(),
            network: NetworkHealth {
                interface: None,
                local: String::new(),
                poll_broadcast: std::net::Ipv4Addr::BROADCAST,
                warning: None,
            },
            issues: vec![],
        }
    }

    /// Runs the tracker once a second and gives the texts at the end.
    struct Run {
        t: Tracker,
        now: Instant,
        inputs: InputsStatus,
        patch: Vec<String>,
    }

    impl Run {
        fn new(restarted: Option<&str>) -> Self {
            let now = Instant::now();
            Self {
                t: Tracker::new(restarted.map(String::from), now),
                now,
                inputs: InputsStatus::default(),
                patch: vec![],
            }
        }

        fn secs(&mut self, n: u32, h: &Health) -> Vec<(Level, String)> {
            let mut out = vec![];
            for _ in 0..n {
                self.now += Duration::from_secs(1);
                out = self.t.update(h, &self.inputs, &self.patch, self.now);
            }
            out.into_iter().map(|i| (i.level, i.text)).collect()
        }
    }

    #[test]
    fn levels_and_order() {
        let mut r = Run::new(None);
        r.patch = vec!["Shelf: output 9 is not 1 to 8".into()];
        r.inputs.weather.enabled = true;
        r.inputs.weather.error = Some("no source reachable".into());
        let mut h = healthy(vec![node("Kitchen"), node("Hall")]);
        h.window.fps = 30.0;
        h.nodes[0].power_limited = true;
        h.nodes[0].seconds_since_reply = Some(124.0);
        h.nodes[0].online = Some(false);
        h.nodes[1].online = None;
        h.nodes[1].seconds_since_reply = None;
        h.network.warning = Some("port 6454 is in use".into());
        h.project_error = Some("bad JSON".into());
        use Level::*;
        let since = |secs: i64| {
            let t = chrono::Local::now() - chrono::Duration::seconds(secs);
            format!(
                "Node Kitchen (192.168.1.201) offline since {}",
                t.format("%-d %b %H:%M")
            )
        };
        let before = since(124);
        let got = r.secs(310, &h);
        // The minute may turn while the test runs.
        assert!([before, since(124)].contains(&got[1].1), "{}", got[1].1);
        assert_eq!(
            got,
            [
                (Error, "Project file not loaded: bad JSON"),
                (Error, got[1].1.as_str()),
                (Error, "Node Hall (192.168.1.201) offline: never answered"),
                (Error, "Network: port 6454 is in use"),
                (Warning, "Frame rate below 40 fps (PC too busy)"),
                (Warning, "Weather: no source reachable"),
                (Warning, "Shelf: output 9 is not 1 to 8"),
                (Info, "Node Kitchen dimmed to its power limit"),
            ]
            .map(|(l, t)| (l, t.to_string()))
        );
    }

    #[test]
    fn short_troubles_are_not_reported() {
        let mut r = Run::new(None);
        let ok = healthy(vec![node("Hall")]);
        let mut slow = ok.clone();
        slow.window.fps = 20.0;
        slow.nodes[0].online = None;
        r.inputs.weather.enabled = true;
        r.inputs.weather.error = Some("timeout".into());
        assert!(r.secs(20, &slow).is_empty());
        r.inputs.weather.ok = true;
        // Gone for longer than the hold: the next dip starts from zero.
        assert!(r.secs(40, &ok).is_empty());
        assert!(r.secs(20, &slow).is_empty());
    }

    #[test]
    fn a_node_that_answers_again_clears_at_once() {
        let mut r = Run::new(None);
        let ok = healthy(vec![node("Hall")]);
        let mut gone = ok.clone();
        gone.nodes[0].online = Some(false);
        let first = r.secs(21, &gone);
        assert_eq!(first.len(), 1);
        // The text does not change while it is away.
        gone.nodes[0].seconds_since_reply = Some(500.0);
        assert_eq!(r.secs(100, &gone), first);
        assert!(r.secs(1, &ok).is_empty());
    }

    #[test]
    fn a_power_limit_that_comes_and_goes_does_not_flicker() {
        let mut r = Run::new(None);
        let ok = healthy(vec![node("Hall")]);
        let mut limited = ok.clone();
        limited.nodes[0].power_limited = true;
        assert_eq!(r.secs(11, &limited).len(), 1);
        for _ in 0..5 {
            assert_eq!(r.secs(20, &ok).len(), 1);
            assert_eq!(r.secs(1, &limited).len(), 1);
        }
        assert!(r.secs(61, &ok).is_empty());
    }

    #[test]
    fn send_errors_count_only_while_new_ones_come() {
        let mut r = Run::new(None);
        let mut h = healthy(vec![node("Hall")]);
        h.nodes[0].last_error = Some("unreachable".into());
        // One failed packet is not worth an alarm.
        h.nodes[0].errors = 1;
        assert!(r.secs(100, &h).is_empty());
        let mut last = vec![];
        for _ in 0..12 {
            h.nodes[0].errors += 40;
            last = r.secs(1, &h);
        }
        assert_eq!(
            last,
            [(
                Level::Error,
                "Can't send to node Hall (192.168.1.201): unreachable".to_string()
            )]
        );
        assert!(r.secs(61, &h).is_empty());
    }

    #[test]
    fn a_restart_is_reported_for_ten_minutes() {
        let mut r = Run::new(Some("08:48"));
        let h = healthy(vec![]);
        let first = r.secs(1, &h);
        assert_eq!(first[0].0, Level::Error);
        assert!(first[0].1.ends_with("restarted at 08:48"));
        assert!(r.secs(600, &h).is_empty());
    }
}
