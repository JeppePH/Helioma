//! ArtPoll discovery: collects ArtPollReplies into one entry per node IP.
//! A LightNode sends one reply per universe (BindIndex 1..n), so universes are merged per IP.

use crate::model::Project;
use helioma_artnet::PollReply;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::net::{IpAddr, Ipv4Addr};
use std::time::{Duration, Instant};

/// How often ArtPoll goes out. Art-Net asks controllers to poll every 2.5 to 3 s.
pub const POLL_INTERVAL: Duration = Duration::from_secs(3);
/// Outputs on a SkyLight LightNode.
const LIGHTNODE_OUTPUTS: u16 = 8;
/// A node that has not replied for this long is shown offline.
pub const ONLINE_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone)]
struct Entry {
    short_name: String,
    long_name: String,
    node_report: String,
    mac: [u8; 6],
    firmware: u16,
    locating: bool,
    universes: BTreeSet<u16>,
    last_seen: Instant,
}

#[derive(Debug, Default)]
pub struct Discovery {
    nodes: BTreeMap<Ipv4Addr, Entry>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DiscoveredNode {
    pub ip: Ipv4Addr,
    pub short_name: String,
    pub long_name: String,
    pub node_report: String,
    pub mac: String,
    pub firmware: u16,
    /// The node says its status LEDs are flashing (locate).
    pub locating: bool,
    pub universes: Vec<u16>,
    pub online: bool,
    pub seconds_since_reply: f32,
    /// Id of the project node with this IP, if any.
    pub project_node: Option<String>,
    /// Whether the universes the node reports are the ones the project sends it
    /// (None when the node is not in the project).
    pub universes_match: Option<bool>,
    /// Universes the project sends this node.
    pub expected_universes: Vec<u16>,
    /// Settings to use when adding it to the project (8 outputs on a LightNode).
    pub suggested_first_universe: u16,
    pub suggested_universes_per_output: u16,
}

impl Discovery {
    pub fn clear(&mut self) {
        self.nodes.clear();
    }

    pub fn handle(&mut self, reply: PollReply, now: Instant) {
        let e = self.nodes.entry(reply.ip).or_insert_with(|| Entry {
            short_name: String::new(),
            long_name: String::new(),
            node_report: String::new(),
            mac: [0; 6],
            firmware: 0,
            locating: false,
            universes: BTreeSet::new(),
            last_seen: now,
        });
        // A node that reboots with fewer universes starts a fresh set with its first reply.
        if reply.bind_index <= 1 {
            e.universes.clear();
        }
        e.short_name = reply.short_name;
        e.long_name = reply.long_name;
        e.node_report = reply.node_report;
        e.mac = reply.mac;
        e.firmware = reply.firmware;
        e.locating = reply.locating;
        e.universes.extend(reply.output_universes);
        e.last_seen = now;
    }

    pub fn last_seen(&self, ip: IpAddr) -> Option<Instant> {
        match ip {
            IpAddr::V4(v4) => self.nodes.get(&v4).map(|e| e.last_seen),
            IpAddr::V6(_) => None,
        }
    }

    pub fn list(&self, project: &Project, now: Instant) -> Vec<DiscoveredNode> {
        self.nodes
            .iter()
            .map(|(ip, e)| {
                let age = now.saturating_duration_since(e.last_seen);
                let count = e.universes.len() as u16;
                let node = project.nodes.iter().find(|n| n.ip == IpAddr::V4(*ip));
                let expected: Vec<u16> = node
                    .map(|n| {
                        let upo = n.universes_per_output.clamp(1, 4);
                        (0..LIGHTNODE_OUTPUTS * upo)
                            .map(|i| n.first_universe + i)
                            .collect()
                    })
                    .unwrap_or_default();
                DiscoveredNode {
                    ip: *ip,
                    short_name: e.short_name.clone(),
                    long_name: e.long_name.clone(),
                    node_report: e.node_report.clone(),
                    mac: e
                        .mac
                        .iter()
                        .map(|b| format!("{b:02x}"))
                        .collect::<Vec<_>>()
                        .join(":"),
                    firmware: e.firmware,
                    locating: e.locating,
                    universes: e.universes.iter().copied().collect(),
                    online: age < ONLINE_TIMEOUT,
                    seconds_since_reply: age.as_secs_f32(),
                    project_node: node.map(|n| n.id.clone()),
                    universes_match: node
                        .map(|_| e.universes.iter().copied().eq(expected.iter().copied())),
                    expected_universes: expected,
                    suggested_first_universe: e.universes.first().copied().unwrap_or(0),
                    suggested_universes_per_output: (count / 8).clamp(1, 4),
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(ip: Ipv4Addr, universe: u16, bind_index: u8) -> PollReply {
        PollReply {
            ip,
            firmware: 3,
            locating: false,
            short_name: "SkyLED 1".into(),
            long_name: "LightNode".into(),
            node_report: "#0001 [0001] OK".into(),
            mac: [0, 1, 2, 3, 4, 5],
            bind_index,
            output_universes: vec![universe],
        }
    }

    #[test]
    fn merges_one_reply_per_universe() {
        let ip = Ipv4Addr::new(2, 0, 0, 101);
        let mut d = Discovery::default();
        let now = Instant::now();
        for u in 0..16 {
            d.handle(reply(ip, u, u as u8 + 1), now);
        }
        let list = d.list(&Project::empty(), now);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].universes.len(), 16);
        assert_eq!(list[0].suggested_universes_per_output, 2);
        assert_eq!(list[0].mac, "00:01:02:03:04:05");
        assert!(list[0].online);
        assert_eq!(list[0].project_node, None);
    }

    #[test]
    fn compares_universes_with_the_project() {
        let ip = Ipv4Addr::new(192, 168, 1, 201);
        let mut d = Discovery::default();
        let now = Instant::now();
        for u in 0..16 {
            d.handle(reply(ip, u, u as u8 + 1), now);
        }
        let mut p = Project::empty();
        p.nodes.push(crate::model::Node {
            id: "n".into(),
            name: "n".into(),
            ip: ip.into(),
            universes_per_output: 2,
            first_universe: 0,
            sync: false,
            port: 6454,
            max_amps: None,
            volts: 5.0,
        });
        assert_eq!(d.list(&p, now)[0].universes_match, Some(true));
        p.nodes[0].universes_per_output = 1;
        assert_eq!(d.list(&p, now)[0].universes_match, Some(false));
    }

    #[test]
    fn goes_offline_after_timeout() {
        let ip = Ipv4Addr::new(2, 0, 0, 102);
        let mut d = Discovery::default();
        let t0 = Instant::now();
        d.handle(reply(ip, 0, 1), t0);
        let list = d.list(
            &Project::empty(),
            t0 + ONLINE_TIMEOUT + Duration::from_secs(1),
        );
        assert!(!list[0].online);
    }

    #[test]
    fn first_reply_resets_universes() {
        let ip = Ipv4Addr::new(2, 0, 0, 103);
        let mut d = Discovery::default();
        let now = Instant::now();
        d.handle(reply(ip, 0, 1), now);
        d.handle(reply(ip, 1, 2), now);
        d.handle(reply(ip, 5, 1), now);
        assert_eq!(d.list(&Project::empty(), now)[0].universes, vec![5]);
    }
}
