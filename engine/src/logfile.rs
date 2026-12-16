//! Engine log on disk that can't fill the disk: one file per day (`engine-YYYY-MM-DD.log`, local
//! date), the newest [`KEEP_DAYS`] kept, and at most [`MAX_BYTES_PER_DAY`] per file. Used when the
//! engine runs for weeks (the desktop app passes `--log-dir`); without it the log goes to stdout.
use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Day files kept, today's included.
pub const KEEP_DAYS: usize = 14;
/// Past this, the rest of the day's log is dropped (after one line saying so). A healthy engine
/// logs a few kilobytes a day; this only stops a fault that logs in a loop.
pub const MAX_BYTES_PER_DAY: u64 = 50 * 1024 * 1024;

const PREFIX: &str = "engine-";
const SUFFIX: &str = ".log";

/// A `MakeWriter` for `tracing_subscriber` that writes to the day file. Cheap to clone.
#[derive(Clone)]
pub struct DailyLog {
    inner: Arc<Mutex<Inner>>,
}

struct Inner {
    dir: PathBuf,
    keep: usize,
    max_bytes: u64,
    /// Date of the open file (`YYYY-MM-DD`).
    day: String,
    file: Option<File>,
    written: u64,
    capped: bool,
}

impl DailyLog {
    /// Opens today's file in `dir` (created if missing) and removes day files beyond the newest
    /// [`KEEP_DAYS`].
    pub fn open(dir: &Path) -> io::Result<Self> {
        Self::with_limits(dir, KEEP_DAYS, MAX_BYTES_PER_DAY)
    }

    pub fn with_limits(dir: &Path, keep: usize, max_bytes: u64) -> io::Result<Self> {
        std::fs::create_dir_all(dir)?;
        let mut inner = Inner {
            dir: dir.to_path_buf(),
            keep: keep.max(1),
            max_bytes,
            day: String::new(),
            file: None,
            written: 0,
            capped: false,
        };
        inner.roll(&today())?;
        Ok(Self {
            inner: Arc::new(Mutex::new(inner)),
        })
    }

    /// Path of the file being written now.
    pub fn current_path(&self) -> PathBuf {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.dir.join(file_name(&inner.day))
    }

    fn write_on(&self, day: &str, buf: &[u8]) -> io::Result<usize> {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.day != day {
            // A failed roll keeps the old file, so logging never stops for it.
            let _ = inner.roll(day);
        }
        inner.write(buf)
    }
}

impl Inner {
    fn roll(&mut self, day: &str) -> io::Result<()> {
        let path = self.dir.join(file_name(day));
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        self.written = file.metadata().map(|m| m.len()).unwrap_or(0);
        self.capped = self.written >= self.max_bytes;
        self.file = Some(file);
        self.day = day.to_string();
        prune(&self.dir, self.keep);
        Ok(())
    }

    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.capped {
            return Ok(buf.len());
        }
        let Some(file) = self.file.as_mut() else {
            return Ok(buf.len());
        };
        if self.written + buf.len() as u64 > self.max_bytes {
            self.capped = true;
            let _ = writeln!(
                file,
                "log: {} MB reached for today; the rest of today's log is dropped",
                self.max_bytes / (1024 * 1024)
            );
            return Ok(buf.len());
        }
        file.write_all(buf)?;
        self.written += buf.len() as u64;
        Ok(buf.len())
    }
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn file_name(day: &str) -> String {
    format!("{PREFIX}{day}{SUFFIX}")
}

/// Removes all but the newest `keep` day files. Names sort by date, so the oldest go first.
fn prune(dir: &Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut days: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .and_then(|n| n.strip_prefix(PREFIX)?.strip_suffix(SUFFIX))
                .is_some_and(|d| d.len() == 10 && d.as_bytes()[4] == b'-')
        })
        .collect();
    days.sort();
    let extra = days.len().saturating_sub(keep);
    for p in &days[..extra] {
        let _ = std::fs::remove_file(p);
    }
}

/// One log line (tracing writes each event in one `write`), stamped with the day it was made.
pub struct Line {
    log: DailyLog,
    day: String,
}

impl Write for Line {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.log.write_on(&self.day, buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for DailyLog {
    type Writer = Line;

    fn make_writer(&'a self) -> Line {
        Line {
            log: self.clone(),
            day: today(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_the_newest_days() {
        let dir = tempfile::tempdir().unwrap();
        for d in ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"] {
            std::fs::write(dir.path().join(file_name(d)), "x").unwrap();
        }
        std::fs::write(dir.path().join("engine.previous.log"), "other").unwrap();
        let log = DailyLog::with_limits(dir.path(), 3, 1024).unwrap();
        let mut names: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        // Today's file plus the two newest old ones; files that aren't day logs are left alone.
        assert_eq!(names.len(), 4, "{names:?}");
        assert!(names.contains(&"engine-2026-01-03.log".to_string()));
        assert!(names.contains(&"engine-2026-01-04.log".to_string()));
        assert!(names.contains(&"engine.previous.log".to_string()));
        assert!(log.current_path().exists());
    }

    #[test]
    fn rolls_to_a_new_file_when_the_day_changes() {
        let dir = tempfile::tempdir().unwrap();
        let log = DailyLog::with_limits(dir.path(), 14, 1024).unwrap();
        log.write_on("2030-05-01", b"first\n").unwrap();
        log.write_on("2030-05-02", b"second\n").unwrap();
        let read = |d: &str| std::fs::read_to_string(dir.path().join(file_name(d))).unwrap();
        assert_eq!(read("2030-05-01"), "first\n");
        assert_eq!(read("2030-05-02"), "second\n");
    }

    #[test]
    fn stops_writing_at_the_daily_cap() {
        let dir = tempfile::tempdir().unwrap();
        let log = DailyLog::with_limits(dir.path(), 14, 100).unwrap();
        let mut line = Line {
            log: log.clone(),
            day: "2030-06-01".into(),
        };
        for _ in 0..20 {
            line.write_all(b"0123456789\n").unwrap();
        }
        let text = std::fs::read_to_string(dir.path().join(file_name("2030-06-01"))).unwrap();
        assert_eq!(text.matches("0123456789").count(), 9);
        assert_eq!(text.matches("reached for today").count(), 1);
        // A new day starts writing again.
        log.write_on("2030-06-02", b"ok\n").unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join(file_name("2030-06-02"))).unwrap(),
            "ok\n"
        );
    }
}
