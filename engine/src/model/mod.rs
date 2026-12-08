//! Project model: stage, fixtures (LED strips) and their patch to nodes.
use serde::{Deserialize, Serialize};
use std::net::IpAddr;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    /// Schema version of the project file. Bump it and add a migration when the schema changes.
    #[serde(default = "default_version")]
    pub version: u32,
    pub name: String,
    /// Stage size in centimetres.
    pub stage: Stage,
    #[serde(default)]
    pub nodes: Vec<Node>,
    #[serde(default)]
    pub fixtures: Vec<Fixture>,
    #[serde(default = "default_fps")]
    pub fps: u32,
}

fn default_fps() -> u32 {
    40
}

pub const PROJECT_VERSION: u32 = 1;

fn default_version() -> u32 {
    PROJECT_VERSION
}

impl Project {
    /// Problems that make the project unusable. Softer issues (overlaps, pixels past an output)
    /// are warnings from the output patcher instead.
    pub fn validate(&self) -> Result<(), Vec<String>> {
        let mut errors = Vec::new();
        if self.version > PROJECT_VERSION {
            errors.push(format!(
                "project version {} is newer than this engine ({PROJECT_VERSION})",
                self.version
            ));
        }
        if !(1..=200).contains(&self.fps) {
            errors.push(format!("frame rate {} must be 1 to 200", self.fps));
        }
        if !(self.stage.width > 0.0 && self.stage.height > 0.0) {
            errors.push("stage width and height must be above 0".into());
        }
        let mut ids = std::collections::HashSet::new();
        let mut ips = std::collections::HashSet::new();
        for n in &self.nodes {
            if n.id.is_empty() || !ids.insert(n.id.as_str()) {
                errors.push(format!("node id '{}' is empty or used twice", n.id));
            }
            if !ips.insert((n.ip, n.port)) {
                errors.push(format!("two nodes have IP {}", n.ip));
            }
            if !(1..=4).contains(&n.universes_per_output) {
                errors.push(format!("{}: universes per output must be 1 to 4", n.name));
            }
        }
        let mut fids = std::collections::HashSet::new();
        for f in &self.fixtures {
            if f.id.is_empty() || !fids.insert(f.id.as_str()) {
                errors.push(format!("strip id '{}' is empty or used twice", f.id));
            }
            if f.points.is_empty() || f.points.iter().flatten().any(|v| !v.is_finite()) {
                errors.push(format!(
                    "{}: needs at least one point with valid coordinates",
                    f.name
                ));
            }
            if f.pixel_count > MAX_PIXELS_PER_FIXTURE {
                errors.push(format!(
                    "{}: {} pixels is more than {MAX_PIXELS_PER_FIXTURE}",
                    f.name, f.pixel_count
                ));
            }
            if !self.nodes.iter().any(|n| n.id == f.patch.node) {
                errors.push(format!(
                    "{}: node '{}' is not in the project",
                    f.name, f.patch.node
                ));
            }
            if !(1..=8).contains(&f.patch.output) {
                errors.push(format!(
                    "{}: output {} must be 1 to 8",
                    f.name, f.patch.output
                ));
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors)
        }
    }

    pub fn empty() -> Self {
        Self {
            version: PROJECT_VERSION,
            name: "New project".into(),
            stage: Stage {
                width: 500.0,
                height: 300.0,
            },
            nodes: vec![],
            fixtures: vec![],
            fps: default_fps(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Stage {
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Node {
    pub id: String,
    pub name: String,
    pub ip: IpAddr,
    /// Universes per output on the LightNode (1 to 4).
    #[serde(default = "default_upo")]
    pub universes_per_output: u16,
    /// The node's "first universe" setting.
    #[serde(default)]
    pub first_universe: u16,
    /// Send ArtSync after each frame. Only for nodes set to Sync mode; off by default
    /// (the LightNode then runs in timed mode and shows the latest data at its own rate).
    #[serde(default)]
    pub sync: bool,
    /// UDP port of the node. Always 6454 on real nodes; other values are for fake nodes in tests.
    #[serde(default = "default_port", skip_serializing_if = "is_default_port")]
    pub port: u16,
}

fn default_upo() -> u16 {
    1
}

fn default_port() -> u16 {
    helioma_artnet::ARTNET_PORT
}

fn is_default_port(p: &u16) -> bool {
    *p == helioma_artnet::ARTNET_PORT
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Fixture {
    pub id: String,
    pub name: String,
    /// Polyline points on the stage, in centimetres.
    pub points: Vec<[f32; 2]>,
    pub pixel_count: u32,
    pub patch: Patch,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Patch {
    pub node: String,
    /// Output on the node, 1 to 8.
    pub output: u16,
    /// First pixel on that output (0-based), so several fixtures can share an output.
    #[serde(default)]
    pub start_pixel: u32,
}

pub const PIXELS_PER_UNIVERSE: u32 = 170;
/// A LightNode output carries at most 4 universes (680 pixels); allow some slack for odd setups.
pub const MAX_PIXELS_PER_FIXTURE: u32 = 4096;

impl Fixture {
    /// Stage position of each pixel, spread evenly along the polyline.
    pub fn pixel_positions(&self) -> Vec<[f32; 2]> {
        let n = self.pixel_count as usize;
        if n == 0 || self.points.is_empty() {
            return vec![];
        }
        if self.points.len() == 1 || n == 1 {
            return vec![self.points[0]; n];
        }
        let segs: Vec<f32> = self
            .points
            .windows(2)
            .map(|w| ((w[1][0] - w[0][0]).powi(2) + (w[1][1] - w[0][1]).powi(2)).sqrt())
            .collect();
        let total: f32 = segs.iter().sum();
        (0..n)
            .map(|i| {
                let mut d = total * i as f32 / (n - 1) as f32;
                for (k, len) in segs.iter().enumerate() {
                    if d <= *len || k == segs.len() - 1 {
                        let t = if *len > 0.0 { (d / len).min(1.0) } else { 0.0 };
                        let a = self.points[k];
                        let b = self.points[k + 1];
                        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
                    }
                    d -= len;
                }
                unreachable!()
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions_along_l_shape() {
        let f = Fixture {
            id: "f".into(),
            name: "f".into(),
            points: vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0]],
            pixel_count: 3,
            patch: Patch {
                node: "n".into(),
                output: 1,
                start_pixel: 0,
            },
        };
        let p = f.pixel_positions();
        assert_eq!(p[0], [0.0, 0.0]);
        assert_eq!(p[1], [10.0, 0.0]);
        assert_eq!(p[2], [10.0, 10.0]);
    }

    #[test]
    fn validate_catches_bad_patch_and_duplicates() {
        let node = Node {
            id: "n".into(),
            name: "n".into(),
            ip: "192.168.1.201".parse().unwrap(),
            universes_per_output: 2,
            first_universe: 0,
            sync: false,
            port: 6454,
        };
        let strip = |id: &str, node: &str, output: u16| Fixture {
            id: id.into(),
            name: id.into(),
            points: vec![[0.0, 0.0], [10.0, 0.0]],
            pixel_count: 10,
            patch: Patch {
                node: node.into(),
                output,
                start_pixel: 0,
            },
        };
        let mut p = Project {
            nodes: vec![node.clone()],
            fixtures: vec![strip("a", "n", 1)],
            ..Project::empty()
        };
        assert!(p.validate().is_ok());
        p.nodes.push(Node {
            id: "m".into(),
            ..node
        });
        p.fixtures.push(strip("a", "ghost", 9));
        let errors = p.validate().unwrap_err();
        assert_eq!(errors.len(), 4, "{errors:?}"); // same IP, duplicate strip id, unknown node, bad output
    }
}
