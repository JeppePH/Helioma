//! Samples taken during a soak run, the pass/fail checks, and the report files.
use std::fmt::Write as _;
use std::time::Duration;

/// Samples in the first minutes are left out of the checks: memory and caches settle then.
pub const WARM_UP_S: f64 = 600.0;
/// Memory may grow this much per day after warm-up before it counts as a leak.
pub const LEAK_MB_PER_DAY: f64 = 5.0;
/// Memory growth is only judged on at least this much data after warm-up.
pub const LEAK_MIN_SPAN_S: f64 = 3600.0;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Sample {
    /// Seconds since the start of the run.
    pub t: f64,
    /// The engine answered /api/health.
    pub up: bool,
    pub error: Option<String>,
    pub uptime_s: f64,
    pub fps_target: f64,
    pub fps: f64,
    pub frame_ms_avg: f64,
    pub frame_ms_max: f64,
    pub jitter_ms: f64,
    pub late_total: f64,
    pub errors_total: f64,
    pub universes: f64,
    /// Working set of the engine process, in MB.
    pub memory_mb: Option<f64>,
    /// CPU of the engine process, in % of one core.
    pub cpu: Option<f32>,
    /// ArtDmx packets the fake nodes received since the previous sample, per second.
    pub received_per_s: f64,
}

impl Sample {
    pub fn from_health(
        t: Duration,
        h: &serde_json::Value,
        cpu: Option<f32>,
        memory_mb: Option<f64>,
        packets: u64,
        window: Duration,
    ) -> Self {
        let f = |k: &str| h[k].as_f64().unwrap_or(0.0);
        Sample {
            t: t.as_secs_f64(),
            up: true,
            error: None,
            uptime_s: f("uptime_s"),
            fps_target: f("fps_target"),
            fps: f("fps"),
            frame_ms_avg: f("frame_time_ms_avg"),
            frame_ms_max: f("frame_time_ms_max"),
            jitter_ms: f("jitter_ms"),
            late_total: f("late_frames_total"),
            errors_total: f("send_errors_total"),
            universes: f("universes"),
            memory_mb: memory_mb.or(h["memory_mb"].as_f64()),
            cpu,
            received_per_s: packets as f64 / window.as_secs_f64().max(1e-3),
        }
    }

    pub fn unreachable(t: Duration, error: &str) -> Self {
        Sample {
            t: t.as_secs_f64(),
            error: Some(error.to_string()),
            ..Default::default()
        }
    }

    pub fn stopped(t: Duration) -> Self {
        Self::unreachable(t, "the engine exited")
    }

    /// Packets the nodes should get per second: every universe every frame.
    fn expected_per_s(&self) -> f64 {
        self.fps_target * self.universes
    }

    pub fn line(&self) -> String {
        if !self.up {
            return format!(
                "{:>8}  engine not answering: {}",
                duration(self.t as u64),
                self.error.as_deref().unwrap_or("")
            );
        }
        format!(
            "{:>8}  {:.1} fps  frame {:.1}/{:.1} ms  jitter {:.2} ms  late {}  errors {}  mem {}  cpu {}  packets {:.1}%",
            duration(self.t as u64),
            self.fps,
            self.frame_ms_avg,
            self.frame_ms_max,
            self.jitter_ms,
            self.late_total,
            self.errors_total,
            self.memory_mb.map_or("-".into(), |m| format!("{m:.1} MB")),
            self.cpu.map_or("-".into(), |c| format!("{c:.1}%")),
            100.0 * self.received_per_s / self.expected_per_s().max(1.0)
        )
    }
}

pub fn csv(samples: &[Sample]) -> String {
    let mut s = String::from(
        "t_s,up,uptime_s,fps,frame_ms_avg,frame_ms_max,jitter_ms,late_frames_total,send_errors_total,memory_mb,cpu_pct,received_per_s,expected_per_s\n",
    );
    for x in samples {
        let _ = writeln!(
            s,
            "{:.0},{},{:.0},{:.2},{:.3},{:.3},{:.3},{:.0},{:.0},{},{},{:.1},{:.1}",
            x.t,
            x.up as u8,
            x.uptime_s,
            x.fps,
            x.frame_ms_avg,
            x.frame_ms_max,
            x.jitter_ms,
            x.late_total,
            x.errors_total,
            x.memory_mb.map_or(String::new(), |m| format!("{m:.2}")),
            x.cpu.map_or(String::new(), |c| format!("{c:.2}")),
            x.received_per_s,
            x.expected_per_s()
        );
    }
    s
}

#[derive(Debug, Clone, PartialEq)]
pub struct Check {
    pub name: &'static str,
    pub result: String,
    /// None: shown for information, or not enough data to judge.
    pub pass: Option<bool>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Verdict {
    pub checks: Vec<Check>,
}

impl Verdict {
    pub fn passed(&self) -> bool {
        self.checks.iter().all(|c| c.pass != Some(false))
    }
}

/// Least-squares slope of y over x.
pub fn slope(points: &[(f64, f64)]) -> Option<f64> {
    let n = points.len() as f64;
    if n < 2.0 {
        return None;
    }
    let mx = points.iter().map(|p| p.0).sum::<f64>() / n;
    let my = points.iter().map(|p| p.1).sum::<f64>() / n;
    let sxx: f64 = points.iter().map(|p| (p.0 - mx).powi(2)).sum();
    if sxx <= 0.0 {
        return None;
    }
    let sxy: f64 = points.iter().map(|p| (p.0 - mx) * (p.1 - my)).sum();
    Some(sxy / sxx)
}

pub fn evaluate(samples: &[Sample], default_target: f64, crashed: bool) -> Verdict {
    let mut checks = vec![];
    let up: Vec<&Sample> = samples.iter().filter(|s| s.up).collect();
    let down = samples.len() - up.len();
    let restarts = up
        .windows(2)
        .filter(|w| w[1].uptime_s + 1.0 < w[0].uptime_s)
        .count();
    checks.push(Check {
        name: "Engine kept running",
        result: if crashed {
            "the engine exited".into()
        } else if down + restarts == 0 {
            format!("{} samples, no restarts", samples.len())
        } else {
            format!("{down} samples without an answer, {restarts} restarts")
        },
        pass: Some(!crashed && down == 0 && restarts == 0),
    });

    let settled: Vec<&Sample> = up.iter().copied().filter(|s| s.t >= WARM_UP_S).collect();
    let judged = if settled.is_empty() { &up } else { &settled };
    if judged.is_empty() {
        checks.push(Check {
            name: "Data",
            result: "no samples yet".into(),
            pass: None,
        });
        return Verdict { checks };
    }
    let target = judged
        .iter()
        .map(|s| s.fps_target)
        .find(|t| *t > 0.0)
        .unwrap_or(default_target);
    let n = judged.len() as f64;

    let avg_fps = judged.iter().map(|s| s.fps).sum::<f64>() / n;
    let min_fps = judged.iter().map(|s| s.fps).fold(f64::MAX, f64::min);
    checks.push(Check {
        name: "Frame rate",
        result: format!("average {avg_fps:.2}, lowest minute {min_fps:.1} (target {target:.0})"),
        pass: Some(avg_fps >= target * 0.99 && min_fps >= target * 0.9),
    });

    let (first, last) = (judged[0], judged[judged.len() - 1]);
    let span = (last.t - first.t).max(0.0);
    let frames = span * target;
    let late = last.late_total - first.late_total;
    checks.push(Check {
        name: "Late frames",
        result: if frames > 0.0 {
            format!(
                "{late:.0} of about {frames:.0} ({:.3}%)",
                100.0 * late / frames
            )
        } else {
            format!("{late:.0}")
        },
        pass: Some(frames <= 0.0 || late / frames < 0.001),
    });

    let errors = last.errors_total - first.errors_total;
    checks.push(Check {
        name: "Send errors",
        result: format!("{errors:.0}"),
        pass: Some(errors == 0.0),
    });

    let got: f64 = judged.iter().map(|s| s.received_per_s).sum();
    let want: f64 = judged.iter().map(|s| s.expected_per_s()).sum();
    checks.push(Check {
        name: "Packets at the nodes",
        result: format!(
            "{:.2}% of every universe every frame",
            100.0 * got / want.max(1.0)
        ),
        pass: Some(want <= 0.0 || got / want >= 0.999),
    });

    let mem: Vec<(f64, f64)> = judged
        .iter()
        .filter_map(|s| s.memory_mb.map(|m| (s.t, m)))
        .collect();
    let mem_span = mem.last().map_or(0.0, |l| l.0) - mem.first().map_or(0.0, |f| f.0);
    let per_day = slope(&mem).map(|s| s * 86400.0);
    let (lo, hi) = mem
        .iter()
        .fold((f64::MAX, 0.0f64), |(lo, hi), p| (lo.min(p.1), hi.max(p.1)));
    checks.push(Check {
        name: "Memory",
        result: match per_day {
            Some(d) if !mem.is_empty() => {
                format!("{lo:.1} to {hi:.1} MB, trend {d:+.2} MB a day")
            }
            _ => "not measured".into(),
        },
        pass: match per_day {
            Some(d) if mem_span >= LEAK_MIN_SPAN_S => Some(d < LEAK_MB_PER_DAY),
            _ => None,
        },
    });

    let cpu: Vec<f32> = judged.iter().filter_map(|s| s.cpu).collect();
    checks.push(Check {
        name: "CPU (one core = 100%)",
        result: if cpu.is_empty() {
            "not measured".into()
        } else {
            format!(
                "average {:.1}%, highest minute {:.1}%",
                cpu.iter().sum::<f32>() / cpu.len() as f32,
                cpu.iter().cloned().fold(0.0, f32::max)
            )
        },
        pass: None,
    });

    let period = 1000.0 / target;
    let worst = judged.iter().map(|s| s.frame_ms_max).fold(0.0, f64::max);
    let jitter = judged.iter().map(|s| s.jitter_ms).fold(0.0, f64::max);
    checks.push(Check {
        name: "Render time",
        result: format!(
            "average {:.2} ms, worst {worst:.1} ms of the {period:.0} ms a frame has; worst jitter {jitter:.2} ms",
            judged.iter().map(|s| s.frame_ms_avg).sum::<f64>() / n
        ),
        pass: Some(worst < period),
    });
    Verdict { checks }
}

pub fn duration(s: u64) -> String {
    let (h, m) = (s / 3600, s % 3600 / 60);
    if h >= 1 {
        format!("{h} h {m:02} min")
    } else {
        format!("{m} min {:02} s", s % 60)
    }
}

pub fn markdown(
    v: &Verdict,
    samples: &[Sample],
    started: chrono::DateTime<chrono::Local>,
    planned: Duration,
    project: &helioma_engine::model::Project,
) -> String {
    let ran = samples.last().map_or(0, |s| s.t as u64);
    let pixels: u32 = project.fixtures.iter().map(|f| f.pixel_count).sum();
    let mut s = String::new();
    let state = if ran + 90 < planned.as_secs() {
        "RUNNING (or stopped early)"
    } else if v.passed() {
        "PASSED"
    } else {
        "FAILED"
    };
    let _ = writeln!(s, "# Helioma soak test: {state}\n");
    let _ = writeln!(
        s,
        "Started {}, ran {} of {}, against {} fake nodes, {} strips, {pixels} pixels at {} fps; scenes switch every 10 minutes with a 5 s fade. The first {} minutes are left out of the checks.\n",
        started.format("%Y-%m-%d %H:%M"),
        duration(ran),
        duration(planned.as_secs()),
        project.nodes.len(),
        project.fixtures.len(),
        project.fps,
        WARM_UP_S as u64 / 60
    );
    let _ = writeln!(s, "| Check | Result | |\n| --- | --- | --- |");
    for c in &v.checks {
        let mark = match c.pass {
            Some(true) => "pass",
            Some(false) => "**FAIL**",
            None => "info",
        };
        let _ = writeln!(s, "| {} | {} | {mark} |", c.name, c.result);
    }
    let _ = writeln!(
        s,
        "\nPass rules: no exits or restarts; frame rate on average at least 99% of the target and never a minute under 90%; under 0.1% late frames; no send errors; at least 99.9% of packets arrive; memory grows less than {LEAK_MB_PER_DAY} MB a day (judged after an hour of data); the slowest frame renders within one frame period.\n\nEvery minute's numbers are in `samples.csv`; the engine's own log is in `data/logs`."
    );
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(t: f64, mem: f64) -> Sample {
        Sample {
            t,
            up: true,
            uptime_s: t + 5.0,
            fps_target: 40.0,
            fps: 40.0,
            frame_ms_avg: 3.0,
            frame_ms_max: 9.0,
            jitter_ms: 0.4,
            late_total: 0.0,
            errors_total: 0.0,
            universes: 160.0,
            memory_mb: Some(mem),
            cpu: Some(12.0),
            received_per_s: 6400.0,
            error: None,
        }
    }

    #[test]
    fn a_steady_run_passes() {
        let s: Vec<Sample> = (0..200)
            .map(|i| sample(i as f64 * 60.0, 30.0 + (i % 3) as f64 * 0.1))
            .collect();
        let v = evaluate(&s, 40.0, false);
        assert!(v.passed(), "{v:?}");
        let mem = v.checks.iter().find(|c| c.name == "Memory").unwrap();
        assert_eq!(mem.pass, Some(true));
    }

    #[test]
    fn a_leak_fails() {
        // 1 MB an hour = 24 MB a day.
        let s: Vec<Sample> = (0..200)
            .map(|i| sample(i as f64 * 60.0, 30.0 + i as f64 / 60.0))
            .collect();
        let v = evaluate(&s, 40.0, false);
        assert!(!v.passed());
        let mem = v.checks.iter().find(|c| c.name == "Memory").unwrap();
        assert_eq!(mem.pass, Some(false));
    }

    #[test]
    fn memory_is_not_judged_on_a_short_run() {
        let s: Vec<Sample> = (0..20)
            .map(|i| sample(i as f64 * 60.0, 30.0 + i as f64))
            .collect();
        let v = evaluate(&s, 40.0, false);
        let mem = v.checks.iter().find(|c| c.name == "Memory").unwrap();
        assert_eq!(mem.pass, None);
    }

    #[test]
    fn restarts_dropped_packets_and_slow_frames_fail() {
        let mut s: Vec<Sample> = (0..30).map(|i| sample(i as f64 * 60.0, 30.0)).collect();
        s[20].uptime_s = 3.0;
        s[25].received_per_s = 3000.0;
        s[26].frame_ms_max = 40.0;
        let v = evaluate(&s, 40.0, false);
        let fail: Vec<&str> = v
            .checks
            .iter()
            .filter(|c| c.pass == Some(false))
            .map(|c| c.name)
            .collect();
        assert_eq!(
            fail,
            ["Engine kept running", "Packets at the nodes", "Render time"]
        );
    }

    #[test]
    fn slope_of_a_line() {
        assert_eq!(slope(&[(0.0, 1.0), (1.0, 3.0), (2.0, 5.0)]), Some(2.0));
        assert_eq!(slope(&[(0.0, 1.0)]), None);
    }
}
