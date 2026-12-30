//! Frame timing statistics for the health panel (and later the Home Assistant sensor).

use serde::Serialize;
use std::net::IpAddr;
use std::time::Duration;

/// Collects one window (about a second) of frame timings.
#[derive(Debug, Clone)]
pub struct FrameStats {
    period: Duration,
    frames: u32,
    late: u32,
    dev_sum: f64,
    dev_sq_sum: f64,
    work_sum: f64,
    work_max: f64,
    packets: u64,
    errors: u64,
}

/// A frame counts as late (dropped) when it starts this many periods after the previous one.
const LATE_FACTOR: f64 = 1.5;

impl FrameStats {
    pub fn new(period: Duration) -> Self {
        Self {
            period,
            frames: 0,
            late: 0,
            dev_sum: 0.0,
            dev_sq_sum: 0.0,
            work_sum: 0.0,
            work_max: 0.0,
            packets: 0,
            errors: 0,
        }
    }

    /// `interval`: time since the previous frame started (None for the first frame).
    /// `work`: time spent rendering and sending this frame.
    pub fn record(
        &mut self,
        interval: Option<Duration>,
        work: Duration,
        packets: u64,
        errors: u64,
    ) {
        self.frames += 1;
        if let Some(iv) = interval {
            let p = self.period.as_secs_f64();
            let iv = iv.as_secs_f64();
            if iv > p * LATE_FACTOR {
                // Frames that should have happened in between were skipped.
                self.late += ((iv / p).round() as u32).saturating_sub(1).max(1);
            }
            let dev = (iv - p) * 1000.0;
            self.dev_sum += dev;
            self.dev_sq_sum += dev * dev;
        }
        let w = work.as_secs_f64() * 1000.0;
        self.work_sum += w;
        self.work_max = self.work_max.max(w);
        self.packets += packets;
        self.errors += errors;
    }

    /// Close the window that lasted `elapsed` and start a new one.
    pub fn take(&mut self, elapsed: Duration) -> WindowSummary {
        let n = self.frames.max(1) as f64;
        let mean = self.dev_sum / n;
        let var = (self.dev_sq_sum / n - mean * mean).max(0.0);
        let secs = elapsed.as_secs_f64().max(1e-6);
        let s = WindowSummary {
            fps: self.frames as f64 / secs,
            frame_time_ms_avg: self.work_sum / n,
            frame_time_ms_max: self.work_max,
            jitter_ms: var.sqrt(),
            late_frames: self.late,
            packets_per_second: self.packets as f64 / secs,
            errors: self.errors,
        };
        *self = Self::new(self.period);
        s
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq)]
pub struct WindowSummary {
    pub fps: f64,
    pub frame_time_ms_avg: f64,
    pub frame_time_ms_max: f64,
    /// Standard deviation of the time between frames, in ms.
    pub jitter_ms: f64,
    pub late_frames: u32,
    pub packets_per_second: f64,
    pub errors: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct NodeHealth {
    pub id: String,
    pub name: String,
    pub ip: IpAddr,
    pub sync: bool,
    pub universes: usize,
    pub packets: u64,
    pub errors: u64,
    pub last_error: Option<String>,
    /// None until the node has answered an ArtPoll at least once.
    pub online: Option<bool>,
    pub seconds_since_reply: Option<f32>,
    /// Estimated current the node's strips draw now, in amps.
    pub amps: f32,
    /// The same in watts, at the node's voltage.
    pub watts: f32,
    /// Dimmed this frame to stay under the node's power limit.
    pub power_limited: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct NetworkHealth {
    pub interface: Option<std::net::Ipv4Addr>,
    pub local: String,
    pub poll_broadcast: std::net::Ipv4Addr,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Health {
    pub version: &'static str,
    pub uptime_s: u64,
    pub fps_target: u32,
    #[serde(flatten)]
    pub window: WindowSummary,
    pub late_frames_total: u64,
    pub send_errors_total: u64,
    pub memory_mb: Option<f64>,
    pub pixels: usize,
    pub universes: usize,
    pub nodes: Vec<NodeHealth>,
    /// Set when the project file could not be loaded; the engine runs an empty project meanwhile.
    pub project_error: Option<String>,
    pub project_path: String,
    pub network: NetworkHealth,
    /// What is wrong now, most serious first (see [`crate::issues`]).
    pub issues: Vec<crate::issues::Issue>,
}

pub fn memory_mb() -> Option<f64> {
    memory_stats::memory_stats().map(|m| m.physical_mem as f64 / (1024.0 * 1024.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    const P: Duration = Duration::from_millis(25);

    #[test]
    fn steady_frames_have_no_jitter_or_late_frames() {
        let mut s = FrameStats::new(P);
        s.record(None, Duration::from_millis(1), 10, 0);
        for _ in 0..39 {
            s.record(Some(P), Duration::from_millis(2), 10, 0);
        }
        let w = s.take(Duration::from_secs(1));
        assert_eq!(w.fps, 40.0);
        assert_eq!(w.late_frames, 0);
        assert!(w.jitter_ms < 1e-9);
        assert_eq!(w.frame_time_ms_max, 2.0);
        assert_eq!(w.packets_per_second, 400.0);
    }

    #[test]
    fn a_long_gap_counts_skipped_frames() {
        let mut s = FrameStats::new(P);
        s.record(Some(Duration::from_millis(100)), Duration::ZERO, 0, 0);
        let w = s.take(Duration::from_secs(1));
        assert_eq!(w.late_frames, 3);
        assert!(w.jitter_ms >= 0.0);
        // Window resets.
        assert_eq!(s.take(Duration::from_secs(1)).late_frames, 0);
    }
}
