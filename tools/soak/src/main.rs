//! Soak test: run the Helioma engine for hours against fake LightNodes at full scale and write a
//! report on memory, CPU, frame timing and packets, so slow leaks and drift show up before the
//! engine runs a house for weeks.
//!
//!   soak.cmd                      (72 hours, report in soak-results\<date>)
//!   cargo run --release -p helioma-soak -- --hours 72
//!
//! It starts five fake nodes on 127.0.0.2..6 (40 strips, 7,000 pixels, like the first install),
//! starts the engine (built next to this tool) with that project in a fresh data folder on port
//! 18090, switches scenes every 10 minutes so fades keep running, takes one sample a minute and
//! rewrites `samples.csv` and `report.md` every 10 minutes, so a run stopped early still has one.
mod report;

use helioma_engine::generators::{fire, rainbow, Generator, Gradient, Sparkle};
use helioma_engine::media::Media;
use helioma_engine::model::{Fixture, Node, Patch, Project, Stage};
use helioma_engine::render::{Blend, Layer, Scene};
use helioma_engine::schedule::SavedScene;
use helioma_fake_node::{Config as NodeConfig, FakeNode};
use report::{Sample, Verdict};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const USAGE: &str = "usage: helioma-soak [--hours H | --minutes M] [--out DIR] [--engine PATH] [--port N]

  --hours, --minutes  how long to run (default 72 hours)
  --out               folder for samples.csv, report.md and the engine's data (default soak-results/<date-time>)
  --engine            the engine to test (default helioma-engine next to this tool)
  --port              HTTP port for the engine (default 18090)";

const NODES: u8 = 5;
const STRIPS_PER_NODE: u32 = 8;
const PIXELS_PER_STRIP: u32 = 175;
const UPO: u16 = 4;
const FAKE_PORT: u16 = 6455;
const SAMPLE_EVERY: Duration = Duration::from_secs(60);
const REPORT_EVERY: Duration = Duration::from_secs(600);
const SCENE_EVERY: Duration = Duration::from_secs(600);

struct Opts {
    run: Duration,
    out: PathBuf,
    engine: PathBuf,
    port: u16,
}

fn main() {
    let o = parse().unwrap_or_else(|e| {
        eprintln!("{e}\n{USAGE}");
        std::process::exit(2)
    });
    if let Err(e) = run(o) {
        eprintln!("soak: {e}");
        std::process::exit(1)
    }
}

fn parse() -> Result<Opts, String> {
    let mut run = Duration::from_secs(72 * 3600);
    let mut out = None;
    let mut engine = None;
    let mut port = 18090;
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut val = || args.next().ok_or(format!("{a} needs a value"));
        match a.as_str() {
            "--hours" => run = Duration::from_secs_f64(num(&val()?)? * 3600.0),
            "--minutes" => run = Duration::from_secs_f64(num(&val()?)? * 60.0),
            "--out" => out = Some(PathBuf::from(val()?)),
            "--engine" => engine = Some(PathBuf::from(val()?)),
            "--port" => port = val()?.parse().map_err(|_| "bad --port")?,
            "-h" | "--help" => return Err(String::new()),
            _ => return Err(format!("unknown argument {a}")),
        }
    }
    let engine = match engine {
        Some(e) => e,
        None => {
            let me = std::env::current_exe().map_err(|e| e.to_string())?;
            me.with_file_name(format!("helioma-engine{}", std::env::consts::EXE_SUFFIX))
        }
    };
    if !engine.is_file() {
        return Err(format!(
            "engine not found at {} (build it: cargo build --release -p helioma-engine)",
            engine.display()
        ));
    }
    let out = out.unwrap_or_else(|| {
        PathBuf::from("soak-results").join(chrono::Local::now().format("%Y-%m-%d-%H%M").to_string())
    });
    Ok(Opts {
        run,
        out,
        engine,
        port,
    })
}

fn num(s: &str) -> Result<f64, String> {
    s.parse::<f64>()
        .ok()
        .filter(|v| *v > 0.0)
        .ok_or(format!("not a positive number: {s}"))
}

fn node_ip(i: u8) -> Ipv4Addr {
    Ipv4Addr::new(127, 0, 0, 2 + i)
}

/// Ten seconds of video (20 frames of 640 × 368) for the scene that plays a clip.
const CLIP: &[u8] = include_bytes!("../clip.bin");
const CLIP_ID: &str = "soak";

/// Put the clip where the engine looks for its clips.
fn write_clip(data: &Path) -> std::io::Result<()> {
    let dir = data.join("media").join(CLIP_ID);
    std::fs::create_dir_all(&dir)?;
    let (mut frames, mut idx, mut n) = (vec![], 0u64.to_le_bytes().to_vec(), 0);
    let mut rest = CLIP;
    while let Some((len, more)) = rest.split_first_chunk::<4>() {
        let (jpeg, more) = more.split_at(u32::from_le_bytes(*len) as usize);
        frames.extend_from_slice(jpeg);
        idx.extend((frames.len() as u64).to_le_bytes());
        n += 1;
        rest = more;
    }
    let info = serde_json::json!({
        "id": CLIP_ID, "name": "Soak clip", "width": 640, "height": 368, "aspect": 1.78,
        "fps": 25, "frames": n, "bytes": frames.len(),
    });
    std::fs::write(dir.join("frames.bin"), frames)?;
    std::fs::write(dir.join("frames.idx"), idx)?;
    std::fs::write(dir.join("clip.json"), info.to_string())
}

/// Five nodes, 40 strips of 175 pixels (two strips per output, four outputs per node), and three
/// scenes: many layers, a video, and plain white.
pub fn project() -> Project {
    let mut p = Project::empty();
    p.name = "Soak test: 5 fake nodes, 7,000 pixels".into();
    p.stage = Stage {
        width: 1000.0,
        height: 600.0,
    };
    p.fps = 40;
    for n in 0..NODES {
        p.nodes.push(Node {
            id: format!("node{}", n + 1),
            name: format!("Fake node {}", n + 1),
            ip: node_ip(n).into(),
            universes_per_output: UPO,
            first_universe: 0,
            sync: false,
            port: FAKE_PORT,
            max_amps: Some(40.0),
            volts: 5.0,
        });
        for s in 0..STRIPS_PER_NODE {
            let row = (n as u32 * STRIPS_PER_NODE + s) as f32;
            let y = 10.0 + row * 14.5;
            p.fixtures.push(Fixture {
                id: format!("n{}s{}", n + 1, s + 1),
                name: format!("Strip {}.{}", n + 1, s + 1),
                points: vec![[20.0, y], [20.0 + PIXELS_PER_STRIP as f32 / 1.2, y]],
                pixel_count: PIXELS_PER_STRIP,
                patch: Patch {
                    node: format!("node{}", n + 1),
                    output: (s / 2 + 1) as u16,
                    start_pixel: (s % 2) * PIXELS_PER_STRIP,
                },
                ..Default::default()
            });
        }
    }
    let layer = |id: &str, generator: Generator, blend: Blend, opacity: f32| Layer {
        id: id.into(),
        name: id.into(),
        generator,
        blend,
        opacity,
        ..Layer::default()
    };
    p.scenes = vec![
        SavedScene {
            id: "busy".into(),
            name: "Busy".into(),
            scene: Scene {
                strips: vec![],
                layers: vec![
                    layer("fire", Generator::Noise(fire(0.7, 1.0)), Blend::Normal, 1.0),
                    layer(
                        "rainbow",
                        Generator::Gradient(Gradient {
                            stops: rainbow(),
                            speed: 0.05,
                            ..Gradient::default()
                        }),
                        Blend::Screen,
                        0.4,
                    ),
                    layer(
                        "sparkle",
                        Generator::Sparkle(Sparkle::default()),
                        Blend::Add,
                        0.8,
                    ),
                ],
            },
        },
        SavedScene {
            id: "clip".into(),
            name: "Clip".into(),
            scene: Scene {
                strips: vec![],
                layers: vec![layer(
                    "video",
                    Generator::Media(Media {
                        clip: CLIP_ID.into(),
                        speed: 0.5,
                        blend: 0.2,
                        ..Media::default()
                    }),
                    Blend::Normal,
                    1.0,
                )],
            },
        },
        SavedScene {
            id: "calm".into(),
            name: "Calm".into(),
            scene: Scene::warm_white(),
        },
    ];
    p
}

fn run(o: Opts) -> Result<(), String> {
    std::fs::create_dir_all(&o.out).map_err(|e| format!("{}: {e}", o.out.display()))?;
    let project_path = o.out.join("soak-project.json");
    let json = serde_json::to_string_pretty(&project()).map_err(|e| e.to_string())?;
    std::fs::write(&project_path, json).map_err(|e| e.to_string())?;

    let nodes: Vec<FakeNode> = (0..NODES)
        .map(|n| {
            FakeNode::start(NodeConfig {
                ip: node_ip(n),
                port: FAKE_PORT,
                name: format!("Fake node {}", n + 1),
                outputs: 8,
                universes_per_output: UPO,
                first_universe: 0,
                ..Default::default()
            })
            .map_err(|e| format!("fake node on {}:{FAKE_PORT}: {e}", node_ip(n)))
        })
        .collect::<Result<_, _>>()?;

    let mut engine = start_engine(&o, &project_path)?;
    let pid = sysinfo::Pid::from_u32(engine.id());
    let api = Api { port: o.port };
    wait_until_up(&api, &mut engine)?;
    api.put_state(r#"{"on": true, "brightness": 0.8, "scene_id": "busy"}"#)?;
    println!(
        "soak: engine {} up, {} for {}; results in {}",
        o.engine.display(),
        project().name,
        report::duration(o.run.as_secs()),
        o.out.display()
    );

    let mut sys = sysinfo::System::new();
    let started = Instant::now();
    let started_at = chrono::Local::now();
    let mut samples: Vec<Sample> = vec![];
    let mut last_report = Instant::now();
    let mut last_scene = Instant::now();
    let mut scene = 0;
    let mut packets_before: u64 = nodes.iter().map(|n| n.stats().dmx).sum();
    let mut last_sample = Instant::now();
    // The first CPU reading of a process is always 0; take one now.
    refresh(&mut sys, pid);
    let verdict = loop {
        std::thread::sleep(Duration::from_secs(1));
        if let Ok(Some(status)) = engine.try_wait() {
            samples.push(Sample::stopped(started.elapsed()));
            write_results(&o.out, &samples, started_at, o.run, true)?;
            return Err(format!(
                "the engine exited ({status}) after {}; see {}",
                report::duration(started.elapsed().as_secs()),
                o.out.join("data").join("logs").display()
            ));
        }
        if last_scene.elapsed() >= SCENE_EVERY {
            scene = (scene + 1) % 3;
            let id = ["busy", "clip", "calm"][scene];
            let _ = api.put_state(&format!(r#"{{"scene_id": "{id}", "fade": 5}}"#));
            last_scene = Instant::now();
        }
        if last_sample.elapsed() >= SAMPLE_EVERY {
            let window = last_sample.elapsed();
            last_sample = Instant::now();
            let packets: u64 = nodes.iter().map(|n| n.stats().dmx).sum();
            let (cpu, mem) = refresh(&mut sys, pid);
            let s = match api.get("/api/health") {
                Ok(h) => Sample::from_health(
                    started.elapsed(),
                    &h,
                    cpu,
                    mem,
                    packets - packets_before,
                    window,
                ),
                Err(e) => Sample::unreachable(started.elapsed(), &e),
            };
            packets_before = packets;
            println!("{}", s.line());
            samples.push(s);
        }
        let done = started.elapsed() >= o.run;
        if done || last_report.elapsed() >= REPORT_EVERY {
            let v = write_results(&o.out, &samples, started_at, o.run, false)?;
            last_report = Instant::now();
            if done {
                break v;
            }
        }
    };
    let _ = engine.kill();
    let _ = engine.wait();
    drop(nodes);
    println!(
        "soak: {} — report in {}",
        if verdict.passed() { "PASSED" } else { "FAILED" },
        o.out.join("report.md").display()
    );
    if !verdict.passed() {
        std::process::exit(1)
    }
    Ok(())
}

fn refresh(sys: &mut sysinfo::System, pid: sysinfo::Pid) -> (Option<f32>, Option<f64>) {
    sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
    match sys.process(pid) {
        Some(p) => (
            Some(p.cpu_usage()),
            Some(p.memory() as f64 / (1024.0 * 1024.0)),
        ),
        None => (None, None),
    }
}

fn write_results(
    out: &Path,
    samples: &[Sample],
    started: chrono::DateTime<chrono::Local>,
    planned: Duration,
    crashed: bool,
) -> Result<Verdict, String> {
    let w = |name: &str, text: String| {
        std::fs::write(out.join(name), text).map_err(|e| format!("{name}: {e}"))
    };
    w("samples.csv", report::csv(samples))?;
    let v = report::evaluate(samples, 40.0, crashed);
    w(
        "report.md",
        report::markdown(&v, samples, started, planned, &project()),
    )?;
    Ok(v)
}

fn start_engine(o: &Opts, project: &Path) -> Result<Child, String> {
    let data = o.out.join("data");
    write_clip(&data).map_err(|e| format!("write the clip: {e}"))?;
    let log = std::fs::File::create(o.out.join("engine.console.log")).map_err(|e| e.to_string())?;
    // Run a copy under its own name, so nothing that stops Helioma engines by name (an older
    // Helioma's update or restart) can end the run, and a rebuild can replace the original.
    let exe = o.out.join(format!(
        "helioma-soak-engine{}",
        std::env::consts::EXE_SUFFIX
    ));
    std::fs::copy(&o.engine, &exe)
        .map_err(|e| format!("copy {} to {}: {e}", o.engine.display(), exe.display()))?;
    Command::new(&exe)
        .arg(project)
        .arg("--data-dir")
        .arg(&data)
        .arg("--log-dir")
        .arg(data.join("logs"))
        .arg("--http")
        .arg(format!("127.0.0.1:{}", o.port))
        .stdin(Stdio::null())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log)
        .spawn()
        .map_err(|e| format!("start {}: {e}", o.engine.display()))
}

fn wait_until_up(api: &Api, engine: &mut Child) -> Result<(), String> {
    for _ in 0..60 {
        if let Ok(Some(s)) = engine.try_wait() {
            return Err(format!("the engine exited at start ({s})"));
        }
        if api.get("/api/health").is_ok() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    let _ = engine.kill();
    Err(format!(
        "the engine did not answer on port {} within 30 s",
        api.port
    ))
}

/// A tiny HTTP/1.0 client for the engine's API on localhost (no client library needed).
struct Api {
    port: u16,
}

impl Api {
    fn request(&self, method: &str, path: &str, body: &str) -> Result<String, String> {
        let mut s = TcpStream::connect(("127.0.0.1", self.port)).map_err(|e| e.to_string())?;
        s.set_read_timeout(Some(Duration::from_secs(10)))
            .map_err(|e| e.to_string())?;
        write!(
            s,
            "{method} {path} HTTP/1.0\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .map_err(|e| e.to_string())?;
        let mut resp = String::new();
        s.read_to_string(&mut resp).map_err(|e| e.to_string())?;
        let (head, body) = resp.split_once("\r\n\r\n").ok_or("bad HTTP answer")?;
        let ok = head
            .split_whitespace()
            .nth(1)
            .is_some_and(|c| c.starts_with('2'));
        if !ok {
            return Err(format!(
                "{} {path}: {}",
                head.lines().next().unwrap_or(""),
                body
            ));
        }
        Ok(body.to_string())
    }

    fn get(&self, path: &str) -> Result<serde_json::Value, String> {
        serde_json::from_str(&self.request("GET", path, "")?).map_err(|e| e.to_string())
    }

    fn put_state(&self, body: &str) -> Result<(), String> {
        self.request("PUT", "/api/state", body).map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn soak_project_is_valid_and_full_scale() {
        let p = super::project();
        assert_eq!(p.validate(), Ok(()));
        let px: u32 = p.fixtures.iter().map(|f| f.pixel_count).sum();
        assert_eq!(px, 7000);
        assert_eq!(p.nodes.len(), 5);
    }
}
