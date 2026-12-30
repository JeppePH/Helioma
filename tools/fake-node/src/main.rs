//! fake-node: pretend to be a SkyLight LightNode on this machine.
//!
//!   cargo run -p helioma-fake-node -- --ip 127.0.0.1 --upo 2
//!
//! Then put a node with that IP and `"port": 6455` in the Helioma project
//! (see examples/fake-node-project.json). Prints what arrives once a second.

use helioma_fake_node::{Config, FakeNode};
use std::time::Duration;

const USAGE: &str =
    "usage: helioma-fake-node [--ip IP] [--port N (default 6455)] [--name NAME] [--upo 1-4] [--first-universe N] [--sync-mode]";

fn main() {
    let mut cfg = Config::default();
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut val = || {
            args.next()
                .unwrap_or_else(|| exit(&format!("{a} needs a value")))
        };
        match a.as_str() {
            "--ip" => cfg.ip = val().parse().unwrap_or_else(|_| exit("bad --ip")),
            "--port" => cfg.port = val().parse().unwrap_or_else(|_| exit("bad --port")),
            "--name" => cfg.name = val(),
            "--upo" => {
                cfg.universes_per_output = val().parse().unwrap_or_else(|_| exit("bad --upo"))
            }
            "--first-universe" => {
                cfg.first_universe = val()
                    .parse()
                    .unwrap_or_else(|_| exit("bad --first-universe"))
            }
            "--sync-mode" => cfg.sync_mode = true,
            "-h" | "--help" => exit(""),
            _ => exit(&format!("unknown argument {a}")),
        }
    }
    let universes = cfg.outputs * cfg.universes_per_output;
    let node = FakeNode::start(cfg.clone()).unwrap_or_else(|e| exit(&format!("cannot bind: {e}")));
    println!(
        "fake node '{}' on {} with {universes} universes ({}..={})",
        cfg.name,
        node.local,
        cfg.first_universe,
        cfg.first_universe + universes - 1
    );
    let mut prev = node.stats();
    loop {
        std::thread::sleep(Duration::from_secs(1));
        let s = node.stats();
        let per_uni = s.per_universe.values().copied().max().unwrap_or(0)
            - prev.per_universe.values().copied().max().unwrap_or(0);
        let first = s
            .last_data
            .values()
            .next()
            .map(|d| format!("{:?}", &d[..3.min(d.len())]));
        println!(
            "dmx {}/s on {} universes · ~{} fps · sync {}/s · polls {} · unknown universes {} · update speed {} Hz · first pixel {}",
            s.dmx - prev.dmx,
            s.per_universe.len(),
            per_uni,
            s.syncs - prev.syncs,
            s.polls,
            s.unknown_universe,
            s.update_speed,
            first.unwrap_or_else(|| "-".into())
        );
        prev = s;
    }
}

fn exit(msg: &str) -> ! {
    if !msg.is_empty() {
        eprintln!("{msg}");
    }
    eprintln!("{USAGE}");
    std::process::exit(2)
}
