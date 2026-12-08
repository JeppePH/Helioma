//! Project model: stage, fixtures (LED strips) and their patch to nodes.
use serde::{Deserialize, Serialize};
use std::net::IpAddr;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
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
}

fn default_upo() -> u16 {
    1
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
            patch: Patch { node: "n".into(), output: 1, start_pixel: 0 },
        };
        let p = f.pixel_positions();
        assert_eq!(p[0], [0.0, 0.0]);
        assert_eq!(p[1], [10.0, 0.0]);
        assert_eq!(p[2], [10.0, 10.0]);
    }
}
