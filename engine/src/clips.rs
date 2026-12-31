//! The clips on this PC: pictures and videos for the Image and video generator, and the players
//! that keep the next few frames ready for the frame loop.
//!
//! A clip is made once, by the window that adds it: the browser decodes the file (whatever codec it
//! knows, on the graphics card if it can), scales it down and sends every frame as a small JPEG.
//! The engine never sees a video codec. Any frame can be read on its own, so looping, trimming and
//! playing backwards cost the same as playing on, and nothing builds up over days of looping.
//!
//! On disk a clip is a folder `media/<id>/` in the data folder:
//! - `clip.json`: [`ClipInfo`]; written last, so a folder without it is a half-finished one;
//! - `frames.bin`: the JPEGs, one after the other;
//! - `frames.idx`: where each starts, and where the last ends (u64, little endian).
//!
//! Each clip in use has one thread that reads and decodes ahead of the lights. The frame loop only
//! picks up what is ready ([`Clip::frames_at`]); a slow disk makes a clip hold its last frame, never
//! the lights wait. The thread ends, and its memory is freed, soon after nothing plays the clip.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use zune_jpeg::zune_core::bytestream::ZCursor;
use zune_jpeg::zune_core::colorspace::ColorSpace;
use zune_jpeg::zune_core::options::DecoderOptions;
use zune_jpeg::JpegDecoder;

/// Longest side of a frame, in pixels. The window sends far less for a video.
pub const MAX_SIDE: usize = 2048;
/// Most frames in one clip (20 minutes at 30 frames a second).
pub const MAX_FRAMES: usize = 36_000;
/// Unfinished clips being added at the same time.
const MAX_IMPORTS: usize = 4;
/// An unfinished clip that got no frames for this long is thrown away.
const IMPORT_TIMEOUT: Duration = Duration::from_secs(300);
/// How far ahead of the lights frames are decoded, and at most how many.
const AHEAD_S: f64 = 0.4;
const AHEAD_FRAMES: usize = 12;
/// A layer that has not asked for a frame for this long no longer plays the clip.
const WANT_FOR: Duration = Duration::from_millis(1500);
/// The player ends when nothing has played the clip for this long.
const IDLE_FOR: Duration = Duration::from_secs(5);
/// Places in one clip that can play at once (each with frames of its own).
const MAX_WANTS: usize = 8;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipInfo {
    pub id: String,
    pub name: String,
    /// Frame size in pixels.
    pub width: u32,
    pub height: u32,
    /// Width / height as it should look (frame sizes are rounded).
    pub aspect: f32,
    /// Frames per second (1 for a picture).
    pub fps: f64,
    /// 1 for a picture.
    pub frames: u32,
    /// Size on disk.
    #[serde(default)]
    pub bytes: u64,
    /// When it was added (Unix seconds).
    #[serde(default)]
    pub added: i64,
}

/// One frame in linear light, with ever smaller copies (each half the size of the one before) so
/// that soft and small pictures are read from few pixels and don't shimmer.
#[derive(Debug, Default)]
pub struct Frame {
    /// Width, height and first value of each size, largest first.
    levels: Vec<(u32, u32, usize)>,
    /// RGB, 0..65535.
    data: Vec<u16>,
}

/// sRGB bytes to linear light, 0..65535.
static LINEAR: LazyLock<[u16; 256]> = LazyLock::new(|| {
    std::array::from_fn(|i| {
        let v = i as f64 / 255.0;
        let l = if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        };
        (l * 65535.0).round() as u16
    })
});

impl Frame {
    /// Fill the frame from 8-bit sRGB, reusing its memory.
    pub fn set(&mut self, rgb: &[u8], w: u32, h: u32) {
        let lut = &*LINEAR;
        self.levels.clear();
        self.data.clear();
        self.levels.push((w, h, 0));
        self.data.extend(rgb.iter().map(|&v| lut[v as usize]));
        let (mut w, mut h, mut from) = (w as usize, h as usize, 0);
        while w.min(h) > 2 && w.max(h) > 4 {
            let (nw, nh) = (w / 2, h / 2);
            let to = self.data.len();
            self.data.resize(to + nw * nh * 3, 0);
            let (src, dst) = self.data.split_at_mut(to);
            let src = &src[from..];
            for y in 0..nh {
                let a = &src[y * 2 * w * 3..][..w * 3];
                let b = &src[(y * 2 + 1) * w * 3..][..w * 3];
                let row = &mut dst[y * nw * 3..][..nw * 3];
                for ((o, a), b) in row
                    .as_chunks_mut::<3>()
                    .0
                    .iter_mut()
                    .zip(a.as_chunks::<6>().0)
                    .zip(b.as_chunks::<6>().0)
                {
                    for c in 0..3 {
                        let sum = a[c] as u32 + a[c + 3] as u32 + b[c] as u32 + b[c + 3] as u32;
                        o[c] = ((sum + 2) / 4) as u16;
                    }
                }
            }
            self.levels.push((nw as u32, nh as u32, to));
            (w, h, from) = (nw, nh, to);
        }
    }

    /// A small copy: this frame's sizes of at most `side` pixels.
    fn small(&self, side: u32) -> Frame {
        let i = self
            .levels
            .iter()
            .position(|l| l.0.max(l.1) <= side)
            .unwrap_or(self.levels.len().saturating_sub(1));
        let from = self.levels.get(i).map_or(0, |l| l.2);
        Frame {
            levels: self.levels[i..]
                .iter()
                .map(|l| (l.0, l.1, l.2 - from))
                .collect(),
            data: self.data[from..].to_vec(),
        }
    }

    /// Longest side in pixels.
    pub fn side(&self) -> f32 {
        self.levels.first().map_or(1, |l| l.0.max(l.1)) as f32
    }

    /// Light at `u, v` (0..1 across the picture), blurred to `lod`: 0 is the frame itself, every
    /// step up doubles the blur.
    pub fn sample(&self, u: f32, v: f32, lod: f32) -> [f32; 3] {
        if self.levels.is_empty() {
            return [0.0; 3];
        }
        let lod = lod.clamp(0.0, (self.levels.len() - 1) as f32);
        let l = lod as usize;
        let k = lod - l as f32;
        let a = self.level(l, u, v);
        if k < 0.01 {
            return a;
        }
        let b = self.level(l + 1, u, v);
        std::array::from_fn(|i| a[i] + (b[i] - a[i]) * k)
    }

    /// One size, read with a quadratic B-spline over 3 × 3 pixels: smooth everywhere, so a
    /// slowly moving picture glides from LED to LED instead of stepping.
    #[inline]
    fn level(&self, l: usize, u: f32, v: f32) -> [f32; 3] {
        let (w, h, at) = self.levels[l.min(self.levels.len() - 1)];
        let axis = |x: f32, n: u32| {
            let x = x.clamp(0.0, 1.0) * n as f32 - 0.5;
            let i = (x + 0.5).floor();
            let f = x - i;
            let last = n as i32 - 1;
            let at = |d: i32| (i as i32 + d).clamp(0, last) as usize;
            (
                [at(-1), at(0), at(1)],
                [
                    0.5 * (0.5 - f) * (0.5 - f),
                    0.75 - f * f,
                    0.5 * (0.5 + f) * (0.5 + f),
                ],
            )
        };
        let (xs, wx) = axis(u, w);
        let (ys, wy) = axis(v, h);
        let mut out = [0.0f32; 3];
        for (y, wy) in ys.into_iter().zip(wy) {
            let row = &self.data[at + y * w as usize * 3..][..w as usize * 3];
            for (x, wx) in xs.into_iter().zip(wx) {
                let k = wx * wy;
                let p = &row[x * 3..x * 3 + 3];
                out[0] += p[0] as f32 * k;
                out[1] += p[1] as f32 * k;
                out[2] += p[2] as f32 * k;
            }
        }
        out.map(|v| v / 65535.0)
    }
}

/// How a layer goes through a clip: which part, how it loops, and how frames run into each other.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Timeline {
    /// First frame and the one after the last, in frames.
    pub from: f64,
    pub to: f64,
    pub fps: f64,
    /// Back and forth instead of starting over.
    pub bounce: bool,
    /// Starting over: the end fades into the start over this many seconds.
    pub fade: f64,
    /// Fade from each frame to the next instead of switching.
    pub smooth: bool,
}

/// Up to four frames and how much of each to show (the shares add up to 1).
pub type Picks = [(u32, f32); 4];

impl Timeline {
    /// The frames to show after `phase` seconds of the clip have gone by.
    pub fn picks(&self, phase: f64) -> Picks {
        let len = self.to - self.from;
        let mut out = [(self.from as u32, 0.0); 4];
        if len <= 1.0 {
            out[0].1 = 1.0;
            return out;
        }
        let at = phase * self.fps;
        let last = self.to - 1.0;
        if self.bounce {
            let span = len - 1.0;
            let x = at.rem_euclid(2.0 * span);
            let x = if x > span { 2.0 * span - x } else { x };
            self.pair(self.from + x, last, 1.0, &mut out[0..2]);
            return out;
        }
        let fade = (self.fade.max(0.0) * self.fps).min(len / 2.0);
        if fade < 1.0 {
            // The last frame runs into the first, so a clip made to loop has no seam.
            let x = at.rem_euclid(len);
            self.pair(self.from + x, last, 1.0, &mut out[0..2]);
            if out[1].1 > 0.0 && x > len - 1.0 {
                out[1].0 = self.from as u32;
            }
            return out;
        }
        // The start plays under the end: `fade` before the end the start is already running.
        let period = len - fade;
        let x = at.rem_euclid(period);
        let k = (x / fade).min(1.0) as f32;
        let k = k * k * (3.0 - 2.0 * k);
        self.pair(self.from + x, last, k, &mut out[0..2]);
        if k < 1.0 {
            self.pair(self.from + x + period, last, 1.0 - k, &mut out[2..4]);
        }
        out
    }

    fn pair(&self, x: f64, last: f64, share: f32, out: &mut [(u32, f32)]) {
        let i = x.floor().min(last);
        let k = if self.smooth { (x - i) as f32 } else { 0.0 };
        out[0] = (i as u32, share * (1.0 - k));
        out[1] = ((i + 1.0).min(last) as u32, share * k);
    }
}

/// A place in the clip that a layer is playing.
struct Want {
    line: Timeline,
    phase: f64,
    /// Clip seconds per second.
    rate: f64,
    at: Instant,
}

#[derive(Default)]
struct Player {
    running: bool,
    wants: Vec<Want>,
    /// Decoded frames by number.
    ready: Vec<(u32, Arc<Frame>)>,
}

pub struct Clip {
    pub info: Mutex<ClipInfo>,
    pub aspect: f32,
    pub fps: f64,
    pub frames: u32,
    data_dir: PathBuf,
    dir: PathBuf,
    offsets: Vec<u64>,
    /// A small blurred picture of the clip, shown until its frames are ready.
    still: Arc<Frame>,
    /// Longest side of the frames, in pixels.
    pub side: f32,
    removed: AtomicBool,
    error: Mutex<Option<String>>,
    player: Mutex<Player>,
    wake: Condvar,
}

impl std::fmt::Debug for Clip {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Clip({})", self.dir.display())
    }
}

/// Every clip on this PC by id. Ids are never used twice, so one list serves the whole program and
/// a scene can find its clips wherever it is worked out.
static CLIPS: LazyLock<Mutex<HashMap<String, Arc<Clip>>>> = LazyLock::new(Default::default);
static IMPORTS: LazyLock<Mutex<HashMap<String, Arc<Mutex<Import>>>>> =
    LazyLock::new(Default::default);

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    // A panic elsewhere must not take the lights down with it.
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn new_id() -> String {
    static N: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let n = N.fetch_add(1, Ordering::Relaxed);
    format!("{nanos:x}-{:x}-{n:x}", std::process::id())
}

fn media_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("media")
}

/// Size and colours of a JPEG; an error when it is not one or too large.
fn jpeg_size(jpeg: &[u8]) -> Result<(usize, usize), String> {
    let mut d = JpegDecoder::new_with_options(ZCursor::new(jpeg), options());
    d.decode_headers().map_err(|e| format!("{e:?}"))?;
    d.dimensions().ok_or_else(|| "no picture in it".into())
}

fn options() -> DecoderOptions {
    DecoderOptions::default()
        .set_max_width(MAX_SIDE)
        .set_max_height(MAX_SIDE)
        .jpeg_set_out_colorspace(ColorSpace::RGB)
}

/// Decode `jpeg` into `frame`; `rgb` is working memory.
fn decode(jpeg: &[u8], rgb: &mut Vec<u8>, frame: &mut Frame) -> Result<(), String> {
    let mut d = JpegDecoder::new_with_options(ZCursor::new(jpeg), options());
    d.decode_headers().map_err(|e| format!("{e:?}"))?;
    let (w, h) = d.dimensions().ok_or("no picture in it")?;
    rgb.resize(w * h * 3, 0);
    if d.output_buffer_size() != Some(rgb.len()) {
        return Err("not a colour picture".into());
    }
    d.decode_into(rgb).map_err(|e| format!("{e:?}"))?;
    frame.set(rgb, w as u32, h as u32);
    Ok(())
}

fn read_range(f: &mut File, from: u64, to: u64, buf: &mut Vec<u8>) -> io::Result<()> {
    buf.resize((to - from) as usize, 0);
    f.seek(SeekFrom::Start(from))?;
    f.read_exact(buf)
}

impl Clip {
    fn open(data_dir: &Path, dir: PathBuf) -> Result<Clip, String> {
        let text = std::fs::read_to_string(dir.join("clip.json")).map_err(|e| e.to_string())?;
        let info: ClipInfo = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let idx = std::fs::read(dir.join("frames.idx")).map_err(|e| e.to_string())?;
        let offsets: Vec<u64> = idx
            .as_chunks::<8>()
            .0
            .iter()
            .map(|b| u64::from_le_bytes(*b))
            .collect();
        let size = std::fs::metadata(dir.join("frames.bin"))
            .map_err(|e| e.to_string())?
            .len();
        let whole = info.frames > 0
            && info.frames as usize <= MAX_FRAMES
            && offsets.len() == info.frames as usize + 1
            && offsets
                .windows(2)
                .all(|w| w[0] < w[1] && w[1] - w[0] < 1 << 26)
            && offsets.last() == Some(&size)
            && info.fps.is_finite()
            && info.fps > 0.0
            && info.aspect.is_finite()
            && info.aspect > 0.0;
        if !whole {
            return Err("its files are damaged".into());
        }
        let mut frame = Frame::default();
        let (mut jpeg, mut rgb) = (vec![], vec![]);
        let mid = info.frames as usize / 2;
        let mut f = File::open(dir.join("frames.bin")).map_err(|e| e.to_string())?;
        read_range(&mut f, offsets[mid], offsets[mid + 1], &mut jpeg).map_err(|e| e.to_string())?;
        decode(&jpeg, &mut rgb, &mut frame)?;
        Ok(Clip {
            aspect: info.aspect,
            fps: info.fps,
            frames: info.frames,
            info: Mutex::new(info),
            data_dir: data_dir.to_path_buf(),
            dir,
            offsets,
            still: Arc::new(frame.small(32)),
            side: frame.side(),
            removed: AtomicBool::new(false),
            error: Mutex::new(None),
            player: Mutex::default(),
            wake: Condvar::new(),
        })
    }

    /// Frame `i` as the JPEG it is stored as.
    pub fn jpeg(&self, i: u32) -> io::Result<Vec<u8>> {
        let i = i.min(self.frames - 1) as usize;
        let mut buf = vec![];
        let mut f = File::open(self.dir.join("frames.bin"))?;
        read_range(&mut f, self.offsets[i], self.offsets[i + 1], &mut buf)?;
        Ok(buf)
    }

    /// Why the clip can't play, if it can't.
    pub fn error(&self) -> Option<String> {
        lock(&self.error).clone()
    }

    pub fn is_removed(&self) -> bool {
        self.removed.load(Ordering::Relaxed)
    }

    /// The frames to show at `phase` (clip seconds, moving on at `rate` per second), each with its
    /// share, added to `out`. Never waits for the disk: a frame that is not ready is replaced by
    /// the nearest one that is.
    pub fn frames_at(
        self: &Arc<Self>,
        line: Timeline,
        phase: f64,
        rate: f64,
        out: &mut Vec<(Arc<Frame>, f32)>,
    ) {
        if self.is_removed() {
            return;
        }
        let now = Instant::now();
        let mut p = lock(&self.player);
        let same = p.wants.iter_mut().find(|w| {
            let there = w.phase + w.rate * (now - w.at).as_secs_f64();
            w.line == line && (there - phase).abs() < 0.5
        });
        let want = Want {
            line,
            phase,
            rate,
            at: now,
        };
        match same {
            Some(w) => *w = want,
            None => {
                if p.wants.len() >= MAX_WANTS {
                    p.wants.remove(0);
                }
                p.wants.push(want);
            }
        }
        for (i, share) in line.picks(phase) {
            if share <= 0.0 {
                continue;
            }
            let f = p
                .ready
                .iter()
                .min_by_key(|(n, _)| n.abs_diff(i))
                .map_or(&self.still, |(_, f)| f);
            out.push((f.clone(), share));
        }
        if !p.running {
            p.running = true;
            let me = self.clone();
            let started = std::thread::Builder::new()
                .name("clip".into())
                .spawn(move || me.play());
            if let Err(e) = started {
                p.running = false;
                *lock(&self.error) = Some(format!("can't start playing: {e}"));
            }
        }
        drop(p);
        self.wake.notify_one();
    }

    /// The frames the layers will want next, soonest first.
    fn needed(wants: &[Want], now: Instant) -> Vec<u32> {
        let mut out: Vec<u32> = vec![];
        for w in wants {
            let from = out.len();
            let base = w.phase + w.rate * (now - w.at).as_secs_f64();
            // Steps of a frame of the clip, or of the lights when the clip runs faster.
            let step = (1.0 / (w.line.fps * w.rate.abs()).max(1.0)).max(1.0 / 60.0);
            let mut ahead = 0.0;
            while ahead <= AHEAD_S.max(step) && out.len() - from < AHEAD_FRAMES {
                for (i, share) in w.line.picks(base + w.rate * ahead) {
                    if share > 0.0 && !out.contains(&i) {
                        out.push(i);
                    }
                }
                if w.rate == 0.0 {
                    break;
                }
                ahead += step;
            }
        }
        out
    }

    /// The player thread: decode what comes next until nobody plays the clip any more.
    fn play(&self) {
        let (mut jpeg, mut rgb) = (vec![], vec![]);
        let mut file: Option<File> = None;
        let mut spare: Vec<Frame> = vec![];
        let mut last_used = Instant::now();
        let mut p = lock(&self.player);
        loop {
            let now = Instant::now();
            p.wants.retain(|w| now - w.at < WANT_FOR);
            if !p.wants.is_empty() {
                last_used = now;
            }
            if self.is_removed() || now - last_used > IDLE_FOR {
                *p = Player::default();
                return;
            }
            let needed = Self::needed(&p.wants, now);
            // Frames that have been shown make room; their memory is used again.
            let mut i = 0;
            while i < p.ready.len() {
                if needed.is_empty() || needed.contains(&p.ready[i].0) || p.ready.len() == 1 {
                    i += 1;
                    continue;
                }
                let (_, old) = p.ready.swap_remove(i);
                if let Some(f) = Arc::into_inner(old).filter(|_| spare.len() < 4) {
                    spare.push(f);
                }
            }
            let next = needed
                .into_iter()
                .find(|i| !p.ready.iter().any(|(n, _)| n == i));
            let Some(i) = next else {
                p = match self.wake.wait_timeout(p, Duration::from_millis(500)) {
                    Ok((g, _)) => g,
                    Err(e) => e.into_inner().0,
                };
                continue;
            };
            drop(p);
            let mut frame = spare.pop().unwrap_or_default();
            // A damaged picture must not end the thread, whatever the decoder makes of it.
            let read = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                self.read_frame(i, &mut file, &mut jpeg, &mut rgb, &mut frame)
            }))
            .unwrap_or_else(|_| Err("the picture is damaged".into()));
            let frame = match read {
                Ok(()) => {
                    let mut e = lock(&self.error);
                    if e.is_some() {
                        *e = None;
                    }
                    Arc::new(frame)
                }
                Err(e) => {
                    file = None;
                    let mut known = lock(&self.error);
                    if known.is_none() {
                        tracing::warn!("clip {}: frame {i}: {e}", self.dir.display());
                    }
                    *known = Some(e);
                    drop(known);
                    // Don't try the same frame again and again.
                    std::thread::sleep(Duration::from_millis(50));
                    self.still.clone()
                }
            };
            p = lock(&self.player);
            p.ready.push((i, frame));
        }
    }

    fn read_frame(
        &self,
        i: u32,
        file: &mut Option<File>,
        jpeg: &mut Vec<u8>,
        rgb: &mut Vec<u8>,
        frame: &mut Frame,
    ) -> Result<(), String> {
        if file.is_none() {
            *file = Some(File::open(self.dir.join("frames.bin")).map_err(|e| e.to_string())?);
        }
        let f = file.as_mut().ok_or("not open")?;
        let (a, b) = (self.offsets[i as usize], self.offsets[i as usize + 1]);
        read_range(f, a, b, jpeg).map_err(|e| e.to_string())?;
        decode(jpeg, rgb, frame)
    }

    /// Frames in memory now (0: the player has ended).
    #[cfg(test)]
    fn in_memory(&self) -> (bool, usize) {
        let p = lock(&self.player);
        (p.running, p.ready.len())
    }
}

/// Find the clips in the data folder and tidy up after imports that never finished. A damaged clip
/// is logged and left alone.
pub fn load(data_dir: &Path) {
    let dir = media_dir(data_dir);
    let _ = std::fs::remove_dir_all(dir.join("incoming"));
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    for e in entries.flatten() {
        let path = e.path();
        if !path.is_dir() {
            continue;
        }
        if !path.join("clip.json").exists() {
            // Being deleted when Helioma stopped.
            let _ = std::fs::remove_dir_all(&path);
            continue;
        }
        match Clip::open(data_dir, path.clone()) {
            Ok(c) => {
                let id = lock(&c.info).id.clone();
                lock(&CLIPS).insert(id, Arc::new(c));
            }
            Err(e) => tracing::warn!("clip {} can't be used: {e}", path.display()),
        }
    }
}

pub fn get(id: &str) -> Option<Arc<Clip>> {
    lock(&CLIPS).get(id).cloned()
}

/// The clips in a data folder, newest first.
pub fn list(data_dir: &Path) -> Vec<ClipInfo> {
    let mut v: Vec<ClipInfo> = lock(&CLIPS)
        .values()
        .filter(|c| c.data_dir == data_dir)
        .map(|c| lock(&c.info).clone())
        .collect();
    v.sort_by(|a, b| b.added.cmp(&a.added).then_with(|| b.id.cmp(&a.id)));
    v
}

pub fn rename(id: &str, name: &str) -> Result<ClipInfo, String> {
    let c = get(id).ok_or("no such clip")?;
    let mut info = lock(&c.info);
    let next = ClipInfo {
        name: clean_name(name),
        ..info.clone()
    };
    crate::state::save_json(&c.dir.join("clip.json"), &next).map_err(|e| e.to_string())?;
    *info = next.clone();
    Ok(next)
}

/// Delete a clip, or give up one that is being added. Layers that show it go dark.
pub fn remove(id: &str) -> Result<(), String> {
    if let Some(i) = lock(&IMPORTS).remove(id) {
        lock(&i).give_up();
        return Ok(());
    }
    let c = lock(&CLIPS).remove(id).ok_or("no such clip")?;
    c.removed.store(true, Ordering::Relaxed);
    c.wake.notify_one();
    // First the file that makes it a clip: if the rest is still open, it goes at the next start.
    std::fs::remove_file(c.dir.join("clip.json")).map_err(|e| e.to_string())?;
    for _ in 0..20 {
        if !lock(&c.player).running && std::fs::remove_dir_all(&c.dir).is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

fn clean_name(name: &str) -> String {
    let n: String = name
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect();
    if n.is_empty() {
        "Clip".into()
    } else {
        n
    }
}

/// What the window says about a clip before it sends the frames.
#[derive(Debug, Clone, Deserialize)]
pub struct NewClip {
    pub name: String,
    pub aspect: f32,
    pub fps: f64,
}

/// A clip being added.
struct Import {
    new: NewClip,
    data_dir: PathBuf,
    dir: PathBuf,
    file: Option<File>,
    offsets: Vec<u64>,
    size: Option<(usize, usize)>,
    last: Instant,
}

impl Import {
    fn give_up(&mut self) {
        self.file = None;
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Start adding a clip; returns its id.
pub fn begin(data_dir: &Path, new: NewClip) -> Result<String, String> {
    if !(new.aspect.is_finite() && (0.01..=100.0).contains(&new.aspect)) {
        return Err("the picture has no size".into());
    }
    if !(new.fps.is_finite() && (0.1..=120.0).contains(&new.fps)) {
        return Err("the frame rate must be 0.1 to 120".into());
    }
    let mut imports = lock(&IMPORTS);
    imports.retain(|_, i| {
        let mut i = lock(i);
        let keep = i.last.elapsed() < IMPORT_TIMEOUT;
        if !keep {
            i.give_up();
        }
        keep
    });
    if imports.len() >= MAX_IMPORTS {
        return Err("other clips are being added; wait until they are done".into());
    }
    let id = new_id();
    let dir = media_dir(data_dir).join("incoming").join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = File::create(dir.join("frames.bin")).map_err(|e| e.to_string())?;
    imports.insert(
        id.clone(),
        Arc::new(Mutex::new(Import {
            new,
            data_dir: data_dir.to_path_buf(),
            dir,
            file: Some(file),
            offsets: vec![0],
            size: None,
            last: Instant::now(),
        })),
    );
    Ok(id)
}

fn import(id: &str) -> Result<Arc<Mutex<Import>>, String> {
    lock(&IMPORTS)
        .get(id)
        .cloned()
        .ok_or_else(|| "this clip is not being added (any more)".into())
}

/// Add frames: each a u32 (little endian) with its length and then the JPEG. `at` is the number of
/// the first one, so a request that was sent twice is noticed. Returns how many there are now.
pub fn add_frames(id: &str, at: usize, mut body: &[u8]) -> Result<usize, String> {
    let i = import(id)?;
    let mut i = lock(&i);
    let have = i.offsets.len() - 1;
    if at != have {
        return Err(format!("expected frame {have}, got frame {at}"));
    }
    let mut out: Vec<u8> = Vec::with_capacity(body.len());
    let mut ends = vec![];
    let start = i.offsets[have];
    while !body.is_empty() {
        let (len, rest) = body.split_first_chunk::<4>().ok_or("frames are cut off")?;
        let len = u32::from_le_bytes(*len) as usize;
        if len > rest.len() {
            return Err("frames are cut off".into());
        }
        let (jpeg, rest) = rest.split_at(len);
        let size = jpeg_size(jpeg)
            .map_err(|e| format!("frame {} is not a JPEG: {e}", have + ends.len()))?;
        if *i.size.get_or_insert(size) != size {
            return Err("the frames are not all the same size".into());
        }
        out.extend_from_slice(jpeg);
        ends.push(start + out.len() as u64);
        body = rest;
    }
    if have + ends.len() > MAX_FRAMES {
        return Err(format!("a clip can have at most {MAX_FRAMES} frames"));
    }
    let f = i.file.as_mut().ok_or("this clip was given up")?;
    f.write_all(&out).map_err(|e| format!("can't save: {e}"))?;
    i.offsets.extend(ends);
    i.last = Instant::now();
    Ok(i.offsets.len() - 1)
}

/// All frames are in: make it a clip.
pub fn finish(id: &str) -> Result<ClipInfo, String> {
    let i = import(id)?;
    let mut i = lock(&i);
    let frames = i.offsets.len() - 1;
    let (w, h) = i.size.ok_or("the clip has no frames")?;
    let bytes = i.offsets[frames];
    let info = ClipInfo {
        id: id.into(),
        name: clean_name(&i.new.name),
        width: w as u32,
        height: h as u32,
        aspect: i.new.aspect,
        fps: if frames == 1 { 1.0 } else { i.new.fps },
        frames: frames as u32,
        bytes,
        added: chrono::Utc::now().timestamp(),
    };
    let save = || -> io::Result<PathBuf> {
        if let Some(f) = &i.file {
            f.sync_all()?;
        }
        let idx: Vec<u8> = i.offsets.iter().flat_map(|o| o.to_le_bytes()).collect();
        std::fs::write(i.dir.join("frames.idx"), idx)?;
        crate::state::save_json(&i.dir.join("clip.json"), &info)?;
        Ok(media_dir(&i.data_dir).join(id))
    };
    let to = save().map_err(|e| format!("can't save: {e}"))?;
    // Windows doesn't move a folder with an open file in it.
    i.file = None;
    std::fs::rename(&i.dir, &to).map_err(|e| format!("can't save: {e}"))?;
    let clip = Clip::open(&i.data_dir, to)?;
    drop(i);
    lock(&CLIPS).insert(id.into(), Arc::new(clip));
    lock(&IMPORTS).remove(id);
    Ok(info)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// 48 × 32 JPEGs (made with ffmpeg): red on the left, green on the right, and a grey
    /// ramp of ten frames from black to white.
    pub const SPLIT: &[u8] = include_bytes!("../tests/fixtures/clip-split.jpg");
    const RAMP: &[u8] = include_bytes!("../tests/fixtures/clip-ramp.bin");

    pub fn framed(jpegs: &[&[u8]]) -> Vec<u8> {
        let mut out = vec![];
        for j in jpegs {
            out.extend_from_slice(&(j.len() as u32).to_le_bytes());
            out.extend_from_slice(j);
        }
        out
    }

    pub fn add(dir: &Path, fps: f64, body: &[u8]) -> ClipInfo {
        let id = begin(
            dir,
            NewClip {
                name: "test".into(),
                aspect: 1.5,
                fps,
            },
        )
        .unwrap();
        add_frames(&id, 0, body).unwrap();
        finish(&id).unwrap()
    }

    pub fn ramp(dir: &Path) -> ClipInfo {
        add(dir, 10.0, RAMP)
    }

    fn line(from: f64, to: f64) -> Timeline {
        Timeline {
            from,
            to,
            fps: 10.0,
            bounce: false,
            fade: 0.0,
            smooth: true,
        }
    }

    /// Mean frame number shown, and the sum of the shares.
    fn mean(l: &Timeline, phase: f64) -> (f32, f32) {
        let p = l.picks(phase);
        (
            p.iter().map(|(i, k)| *i as f32 * k).sum(),
            p.iter().map(|(_, k)| k).sum(),
        )
    }

    #[test]
    fn plays_loops_and_bounces() {
        let l = line(0.0, 10.0);
        assert!((mean(&l, 0.25).0 - 2.5).abs() < 1e-4);
        // After weeks of looping it is as exact as at the start.
        assert!((mean(&l, 0.25 + 3_000_000.0).0 - 2.5).abs() < 1e-3);
        // Backwards.
        assert!((mean(&l, -0.25).0 - 7.5).abs() < 1e-4);
        // The last frame runs into the first.
        assert_eq!(l.picks(0.95)[0].0, 9);
        assert_eq!(l.picks(0.95)[1].0, 0);
        // A part of the clip.
        assert!((mean(&line(4.0, 8.0), 0.45).0 - 4.5).abs() < 1e-4);
        let b = Timeline { bounce: true, ..l };
        assert!((mean(&b, 1.0).0 - 8.0).abs() < 1e-4);
        assert!((mean(&b, 1.8).0 - 0.0).abs() < 1e-4);
        // Without fading between frames only whole ones show.
        let hard = Timeline { smooth: false, ..l };
        assert_eq!(hard.picks(0.29)[0], (2, 1.0));
        // One frame, or a sliver of a clip, stands still.
        assert_eq!(line(3.0, 3.5).picks(7.7)[0], (3, 1.0));
    }

    #[test]
    fn a_faded_loop_has_no_jump() {
        let l = Timeline {
            fade: 0.3,
            ..line(0.0, 10.0)
        };
        let shares = |phase| {
            let mut v = [0.0f32; 10];
            for (i, k) in l.picks(phase) {
                v[i as usize] += k;
            }
            v
        };
        let mut prev = shares(0.0);
        for n in 1..2000 {
            let s = shares(n as f64 * 0.001);
            assert!((s.iter().sum::<f32>() - 1.0).abs() < 1e-4);
            let jump: f32 = s.iter().zip(&prev).map(|(a, b)| (a - b).abs()).sum();
            assert!(jump < 0.06, "at {n}: {jump}");
            prev = s;
        }
    }

    #[test]
    fn frames_are_read_smoothly_and_in_linear_light() {
        let mut f = Frame::default();
        let (w, h) = (32u32, 16u32);
        let rgb: Vec<u8> = (0..w * h)
            .flat_map(|i| if i % w < 16 { [255, 0, 0] } else { [0, 188, 0] })
            .collect();
        f.set(&rgb, w, h);
        assert_eq!(f.sample(0.1, 0.5, 0.0), [1.0, 0.0, 0.0]);
        // sRGB 188 is half the light.
        assert!((f.sample(0.9, 0.5, 0.0)[1] - 0.5).abs() < 0.01);
        // Both halves meet in the middle, at every blur, and more blur reaches further.
        for lod in [0.0, 0.5, 1.7, 3.0] {
            let c = f.sample(0.5, 0.5, lod);
            assert!((c[0] - 0.5).abs() < 0.01 && (c[1] - 0.25).abs() < 0.01);
        }
        assert!(f.sample(0.4, 0.5, 2.0)[1] > f.sample(0.4, 0.5, 0.0)[1]);
        // Past the edge of a tiny or empty frame nothing breaks.
        f.sample(-3.0, 9.0, 99.0);
        assert_eq!(Frame::default().sample(0.5, 0.5, 0.0), [0.0; 3]);
    }

    fn brightness(c: &Arc<Clip>, l: Timeline, phase: f64) -> f32 {
        let mut out = vec![];
        c.frames_at(l, phase, 1.0, &mut out);
        out.iter()
            .map(|(f, k)| f.sample(0.5, 0.5, 0.0)[0] * k)
            .sum()
    }

    #[test]
    fn a_player_keeps_a_few_frames_ready_and_then_goes_away() {
        let dir = tempfile::tempdir().unwrap();
        let info = ramp(dir.path());
        assert_eq!((info.frames, info.width, info.height), (10, 48, 32));
        let c = get(&info.id).unwrap();
        let l = line(0.0, 10.0);
        let start = Instant::now();
        let mut seen = vec![];
        while start.elapsed() < Duration::from_secs(3) {
            let t = start.elapsed().as_secs_f64();
            let b = brightness(&c, l, t);
            if t > 0.5 {
                seen.push((t.fract(), b));
            }
            assert!(c.in_memory().1 <= AHEAD_FRAMES + 2);
            std::thread::sleep(Duration::from_millis(25));
        }
        // It follows the ramp: dark early in the loop, bright late.
        // (A busy test machine may be late now and then.)
        let off = seen.iter().filter(|(x, b)| {
            let want = (x * 10.0 / 9.0).min(1.0) as f32;
            *x <= 0.88 && (b - want.powf(2.2)).abs() > 0.12
        });
        assert!(off.count() * 10 < seen.len());
        std::thread::sleep(IDLE_FOR + WANT_FOR + Duration::from_millis(500));
        assert_eq!(c.in_memory(), (false, 0));
        // And comes back when asked.
        brightness(&c, l, 0.0);
        assert!(c.in_memory().0);
        remove(&info.id).unwrap();
        assert!(get(&info.id).is_none());
        assert!(!dir.path().join("media").join(&info.id).exists());
    }

    #[test]
    fn clips_are_found_again_after_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let info = add(dir.path(), 25.0, &framed(&[SPLIT]));
        // A picture has no frame rate of its own.
        assert_eq!((info.frames, info.fps), (1, 1.0));
        assert_eq!(rename(&info.id, " Beach\n").unwrap().name, "Beach");
        lock(&CLIPS).remove(&info.id);
        // An import cut short by the restart, and a damaged clip.
        std::fs::create_dir_all(dir.path().join("media/incoming/x")).unwrap();
        let bad = dir.path().join("media/bad");
        std::fs::create_dir_all(&bad).unwrap();
        std::fs::write(bad.join("clip.json"), "{").unwrap();
        load(dir.path());
        let l = list(dir.path());
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].name, "Beach");
        assert!(!dir.path().join("media/incoming").exists());
        assert!(bad.exists());
    }

    #[test]
    fn a_bad_import_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let new = |fps| NewClip {
            name: "".into(),
            aspect: 1.0,
            fps,
        };
        assert!(begin(dir.path(), new(0.0)).is_err());
        assert!(begin(dir.path(), new(f64::NAN)).is_err());
        let id = begin(dir.path(), new(25.0)).unwrap();
        assert!(add_frames(&id, 0, &framed(&[b"not a picture"])).is_err());
        assert!(add_frames(&id, 0, &[200, 0, 0, 0, 1]).is_err());
        assert!(finish(&id).is_err());
        assert_eq!(add_frames(&id, 0, &framed(&[SPLIT, SPLIT])), Ok(2));
        // Sent twice.
        assert!(add_frames(&id, 0, &framed(&[SPLIT])).is_err());
        remove(&id).unwrap();
        assert!(add_frames(&id, 2, &framed(&[SPLIT])).is_err());
        assert!(!dir.path().join("media/incoming").join(&id).exists());
    }

    #[test]
    fn a_clip_whose_file_went_away_shows_its_still() {
        let dir = tempfile::tempdir().unwrap();
        let info = ramp(dir.path());
        let c = get(&info.id).unwrap();
        std::fs::write(
            dir.path().join("media").join(&info.id).join("frames.bin"),
            "",
        )
        .unwrap();
        let l = line(0.0, 10.0);
        for i in 0..8 {
            assert!(brightness(&c, l, i as f64 * 0.025) > 0.1);
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(c.error().is_some());
    }
}
