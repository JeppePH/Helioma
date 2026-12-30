//! A pretend SkyLight LightNode for testing without hardware.
//!
//! It answers ArtPoll the way the LightNode does (one ArtPollReply per universe), and counts the
//! ArtDmx and ArtSync packets it receives so you can check what Helioma sends. On the same port
//! number over TCP it answers the part of the LightNode's web API that Helioma uses.

use helioma_artnet as artnet;
use socket2::{Domain, Protocol, Socket, Type};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Default port of the fake node. Put the same value in the project node's `port`.
pub const DEFAULT_PORT: u16 = 6455;

#[derive(Debug, Clone)]
pub struct Config {
    pub ip: Ipv4Addr,
    pub port: u16,
    pub name: String,
    pub outputs: u16,
    pub universes_per_output: u16,
    pub first_universe: u16,
    /// DIP switches in Sync mode (else timed).
    pub sync_mode: bool,
    /// Started in Safe mode: running on defaults, stored settings ignored.
    pub safe_mode: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            ip: Ipv4Addr::LOCALHOST,
            // Not 6454: on one PC the engine owns 6454 and must receive this node's ArtPollReplies.
            // Use --port 6454 when the fake node runs on another machine.
            port: DEFAULT_PORT,
            name: "Fake LightNode".into(),
            outputs: 8,
            universes_per_output: 2,
            first_universe: 0,
            sync_mode: false,
            safe_mode: false,
        }
    }
}

impl Config {
    pub fn universes(&self) -> impl Iterator<Item = u16> + '_ {
        (0..self.outputs * self.universes_per_output).map(|i| self.first_universe + i)
    }
}

/// What the node has received so far.
#[derive(Debug, Clone, Default)]
pub struct Stats {
    pub polls: u64,
    pub dmx: u64,
    pub syncs: u64,
    /// Packets per universe.
    pub per_universe: BTreeMap<u16, u64>,
    /// Latest data per universe.
    pub last_data: BTreeMap<u16, Vec<u8>>,
    /// Universes received that this node does not have.
    pub unknown_universe: u64,
    /// Current name (changes with ArtAddress).
    pub name: String,
    /// Status LED in locate mode (ArtAddress AcLedLocate).
    pub locating: bool,
    /// Update speed in Hz (web API). 0 until the node has started.
    pub update_speed: u16,
    /// Settings saved through the web API.
    pub config_saves: u64,
}

pub struct FakeNode {
    pub local: SocketAddr,
    pub stats: Arc<Mutex<Stats>>,
    stop: Arc<AtomicBool>,
    threads: Vec<std::thread::JoinHandle<()>>,
}

impl FakeNode {
    /// Bind and start answering in a background thread. Port 0 picks a free port.
    pub fn start(cfg: Config) -> std::io::Result<Self> {
        let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
        s.set_reuse_address(true)?;
        s.bind(&SocketAddrV4::new(cfg.ip, cfg.port).into())?;
        let socket: UdpSocket = s.into();
        socket.set_read_timeout(Some(Duration::from_millis(100)))?;
        let local = socket.local_addr()?;
        let web = TcpListener::bind(local)?;
        web.set_nonblocking(true)?;
        let stats = Arc::new(Mutex::new(Stats {
            update_speed: 60, // the firmware's default
            ..Stats::default()
        }));
        let stop = Arc::new(AtomicBool::new(false));
        let web_thread = {
            let (cfg, stats, stop) = (cfg.clone(), stats.clone(), stop.clone());
            std::thread::spawn(move || serve_web(web, cfg, stats, stop))
        };
        let thread = {
            let (stats, stop) = (stats.clone(), stop.clone());
            std::thread::spawn(move || serve(socket, cfg, stats, stop))
        };
        Ok(Self {
            local,
            stats,
            stop,
            threads: vec![thread, web_thread],
        })
    }

    pub fn stats(&self) -> Stats {
        self.stats.lock().unwrap().clone()
    }
}

impl Drop for FakeNode {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
    }
}

fn serve(socket: UdpSocket, cfg: Config, stats: Arc<Mutex<Stats>>, stop: Arc<AtomicBool>) {
    let universes: Vec<u16> = cfg.universes().collect();
    let mut name = cfg.name.clone();
    stats.lock().unwrap().name = name.clone();
    let reply_all = |socket: &UdpSocket, name: &str, locating: bool, to: SocketAddr| {
        for (i, u) in universes.iter().enumerate() {
            let reply = artnet::poll_reply(cfg.ip, name, name, *u, (i + 1) as u8, locating);
            let _ = socket.send_to(&reply, to);
        }
    };
    let mut buf = [0u8; 1500];
    while !stop.load(Ordering::Relaxed) {
        let (len, from) = match socket.recv_from(&mut buf) {
            Ok(r) => r,
            Err(_) => continue, // timeout, or ICMP noise on Windows
        };
        let packet = &buf[..len];
        match artnet::opcode(packet) {
            Some(artnet::OP_POLL) => {
                let locating = {
                    let mut s = stats.lock().unwrap();
                    s.polls += 1;
                    s.locating
                };
                reply_all(&socket, &name, locating, from);
            }
            Some(artnet::OP_ADDRESS) => {
                if let Some(a) = artnet::parse_art_address(packet) {
                    if !a.short_name.is_empty() {
                        name = a.short_name;
                    }
                    let mut s = stats.lock().unwrap();
                    s.name = name.clone();
                    match a.command {
                        artnet::AC_LED_LOCATE => s.locating = true,
                        artnet::AC_LED_NORMAL => s.locating = false,
                        _ => {}
                    }
                    let locating = s.locating;
                    drop(s);
                    // Art-Net: a node answers ArtAddress with ArtPollReply.
                    reply_all(&socket, &name, locating, from);
                }
            }
            Some(artnet::OP_DMX) => {
                if let Some(d) = artnet::parse_art_dmx(packet) {
                    let mut s = stats.lock().unwrap();
                    s.dmx += 1;
                    if universes.contains(&d.universe) {
                        *s.per_universe.entry(d.universe).or_default() += 1;
                        s.last_data.insert(d.universe, d.data.to_vec());
                    } else {
                        s.unknown_universe += 1;
                    }
                }
            }
            Some(artnet::OP_SYNC) => stats.lock().unwrap().syncs += 1,
            _ => {}
        }
    }
}

fn serve_web(web: TcpListener, cfg: Config, stats: Arc<Mutex<Stats>>, stop: Arc<AtomicBool>) {
    while !stop.load(Ordering::Relaxed) {
        match web.accept() {
            Ok((stream, _)) => {
                let _ = answer_web(stream, &cfg, &stats);
            }
            Err(_) => std::thread::sleep(Duration::from_millis(20)),
        }
    }
}

/// One request per connection.
fn answer_web(stream: TcpStream, cfg: &Config, stats: &Mutex<Stats>) -> std::io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(1)))?;
    let mut r = BufReader::new(stream);
    let mut first = String::new();
    r.read_line(&mut first)?;
    let (mut len, mut json) = (0usize, false);
    loop {
        let mut line = String::new();
        if r.read_line(&mut line)? == 0 || line.trim().is_empty() {
            break;
        }
        let line = line.to_ascii_lowercase();
        if let Some(v) = line.strip_prefix("content-length:") {
            len = v.trim().parse().unwrap_or(0);
        } else if let Some(v) = line.strip_prefix("content-type:") {
            json = v.trim().starts_with("application/json");
        }
    }
    let mut body = vec![0u8; len.min(4096)];
    r.read_exact(&mut body)?;
    let mut parts = first.split_whitespace();
    let route = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let (code, answer) = match route {
        ("GET", "/api/status") => (200, web_status(cfg, &stats.lock().unwrap())),
        ("POST", _) if !json => (415, web_error("POST bodies must be application/json")),
        ("POST", "/api/config") => match new_speed(&body) {
            Ok(hz) => {
                let mut s = stats.lock().unwrap();
                s.update_speed = hz;
                s.config_saves += 1;
                (200, serde_json::json!({ "ok": true, "runtime": true }))
            }
            Err(e) => (400, web_error(&e)),
        },
        _ => (404, web_error("Not found")),
    };
    let answer = answer.to_string();
    write!(
        r.get_mut(),
        "HTTP/1.1 {code} -\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",
        answer.len()
    )
}

fn web_error(msg: &str) -> serde_json::Value {
    serde_json::json!({ "error": msg })
}

fn web_status(cfg: &Config, s: &Stats) -> serde_json::Value {
    // The firmware's own sum: 30 us per LED plus 300 us reset.
    let leds = 170 * u32::from(cfg.universes_per_output);
    serde_json::json!({
        "node": { "name": s.name, "safe": cfg.safe_mode },
        "out": {
            "mode": u8::from(cfg.sync_mode),
            "upo": cfg.universes_per_output,
            "hz": s.update_speed,
            "maxHz": 1_000_000 / (leds * 30 + 300),
        },
    })
}

/// The new update speed from a settings change. Like the firmware, refuses anything it doesn't know.
fn new_speed(body: &[u8]) -> Result<u16, String> {
    let v: serde_json::Map<String, serde_json::Value> =
        serde_json::from_slice(body).map_err(|e| format!("Bad JSON: {e}"))?;
    if let Some(k) = v.keys().find(|k| *k != "updateSpeed") {
        return Err(format!("Unknown field '{k}'."));
    }
    match v.get("updateSpeed").and_then(|h| h.as_u64()) {
        Some(hz @ 1..=250) => Ok(hz as u16),
        _ => Err("Update speed must be 1-250 Hz.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_poll_with_one_reply_per_universe() {
        let node = FakeNode::start(Config {
            port: 0,
            universes_per_output: 2,
            ..Config::default()
        })
        .unwrap();
        let s = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        s.send_to(&artnet::art_poll(), node.local).unwrap();
        let mut buf = [0u8; 600];
        let mut got = vec![];
        for _ in 0..16 {
            let (len, _) = s.recv_from(&mut buf).unwrap();
            got.extend(
                artnet::parse_poll_reply(&buf[..len])
                    .unwrap()
                    .output_universes,
            );
        }
        assert_eq!(got, (0..16).collect::<Vec<u16>>());
    }

    #[test]
    fn art_address_renames_and_locates() {
        let node = FakeNode::start(Config {
            port: 0,
            ..Config::default()
        })
        .unwrap();
        let s = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        s.send_to(
            &artnet::art_address("Kitchen", "", artnet::AC_LED_LOCATE),
            node.local,
        )
        .unwrap();
        let mut buf = [0u8; 600];
        let (len, _) = s.recv_from(&mut buf).unwrap();
        assert_eq!(
            artnet::parse_poll_reply(&buf[..len]).unwrap().short_name,
            "Kitchen"
        );
        let st = node.stats();
        assert_eq!(st.name, "Kitchen");
        assert!(st.locating);
    }

    #[test]
    fn counts_dmx_and_sync() {
        let node = FakeNode::start(Config {
            port: 0,
            universes_per_output: 1,
            ..Config::default()
        })
        .unwrap();
        let s = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        s.send_to(&artnet::art_dmx(3, 1, &[9; 510]), node.local)
            .unwrap();
        s.send_to(&artnet::art_dmx(99, 1, &[9; 510]), node.local)
            .unwrap();
        s.send_to(&artnet::art_sync(), node.local).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        let st = node.stats();
        assert_eq!(st.dmx, 2);
        assert_eq!(st.per_universe.get(&3), Some(&1));
        assert_eq!(st.unknown_universe, 1);
        assert_eq!(st.syncs, 1);
    }
}
