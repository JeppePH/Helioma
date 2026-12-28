//! Where each zone's light falls: on its strips, or on every strip that runs through its area,
//! fading out past the edge when it has a soft one. Worked out once per project change, so the
//! frame loop only looks the amounts up.

use crate::fade::ease;
use crate::model::{Project, ZoneArea};

/// How much of zone `zone` (index in the project's zones) a pixel gets, above 0 and up to 1.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cover {
    pub zone: u16,
    pub amount: f32,
}

/// Longest run of a strip taken as straight when measuring the distance to it, as a share of its
/// pixels: a curved strip becomes at most this many pieces.
const PIECES: usize = 32;

/// Part of a zone's strip: from, to, and the space it is in.
type Piece = ([f32; 2], [f32; 2], u16);

enum Shape {
    /// Inside this area, on strips in `space` (None: the area is in no space, any strip).
    Area { area: ZoneArea, space: Option<u16> },
    /// The strips in the zone, as pieces when it has a soft edge.
    Strips(Vec<Piece>),
}

struct Mask {
    zone: u16,
    soft: f32,
    shape: Shape,
}

/// Every zone's mask, the bottom zone first. The first zone in the project's list is on top.
pub struct Masks {
    masks: Vec<Mask>,
    /// Zone index per fixture.
    zone_of: Vec<Option<u16>>,
}

impl Masks {
    /// `spaces`: per fixture, the index of its space (`project.spaces.len()`: none).
    pub fn new(project: &Project, spaces: &[u16]) -> Self {
        let zone_of: Vec<Option<u16>> = project
            .fixtures
            .iter()
            .map(|f| {
                let id = f.zone.as_deref()?;
                Some(project.zones.iter().position(|z| z.id == id)? as u16)
            })
            .collect();
        let masks = project
            .zones
            .iter()
            .enumerate()
            .rev()
            .map(|(zi, z)| {
                let zone = zi as u16;
                let soft = z.soft_edge.max(0.0);
                let shape = match z.area {
                    Some(area) => Shape::Area {
                        area,
                        space: project
                            .spaces
                            .iter()
                            .position(|s| s.contains([area.x, area.y]))
                            .map(|i| i as u16),
                    },
                    None if soft > 0.0 => Shape::Strips(
                        project
                            .fixtures
                            .iter()
                            .enumerate()
                            .filter(|(fi, _)| zone_of[*fi] == Some(zone))
                            .flat_map(|(fi, f)| pieces(&f.pixel_positions(), spaces[fi]))
                            .collect(),
                    ),
                    None => Shape::Strips(Vec::new()),
                };
                Mask { zone, soft, shape }
            })
            .collect();
        Self { masks, zone_of }
    }

    /// Add the zones that cover a pixel at `p` on fixture `fixture` in `space` to `out`, the
    /// bottom one first.
    pub fn covers(&self, fixture: usize, space: u16, p: [f32; 2], out: &mut Vec<Cover>) {
        for m in &self.masks {
            let distance = match &m.shape {
                Shape::Area { space: Some(s), .. } if *s != space => continue,
                Shape::Area { area, .. } => outside(area, p),
                Shape::Strips(_) if self.zone_of[fixture] == Some(m.zone) => 0.0,
                Shape::Strips(pieces) => pieces
                    .iter()
                    .filter(|(_, _, s)| *s == space)
                    .map(|(a, b, _)| to_segment(p, *a, *b))
                    .fold(f32::MAX, f32::min),
            };
            let amount = if distance <= 0.0 {
                1.0
            } else if distance < m.soft {
                ease(1.0 - distance / m.soft)
            } else {
                0.0
            };
            if amount > 0.0 {
                out.push(Cover {
                    zone: m.zone,
                    amount,
                });
            }
        }
    }
}

fn pieces(positions: &[[f32; 2]], space: u16) -> Vec<Piece> {
    match positions {
        [] => vec![],
        [p] => vec![(*p, *p, space)],
        _ => {
            let last = positions.len() - 1;
            let step = last.div_ceil(PIECES);
            (0..last)
                .step_by(step)
                .map(|i| (positions[i], positions[(i + step).min(last)], space))
                .collect()
        }
    }
}

/// Distance in cm from the edge of the area to a point outside it; 0 or less inside.
fn outside(a: &ZoneArea, p: [f32; 2]) -> f32 {
    let (dx, dy) = (p[0] - a.x, p[1] - a.y);
    let (s, c) = a.rotation.to_radians().sin_cos();
    let (x, y) = ((dx * c + dy * s).abs(), (dy * c - dx * s).abs());
    let (rx, ry) = (a.w.max(0.01) / 2.0, a.h.max(0.01) / 2.0);
    if a.round {
        // Along the line from the centre: exact for circles, close enough for ellipses.
        let k = (x / rx).hypot(y / ry);
        return if k <= 1.0 {
            0.0
        } else {
            x.hypot(y) * (1.0 - 1.0 / k)
        };
    }
    (x - rx).max(0.0).hypot((y - ry).max(0.0))
}

fn to_segment(p: [f32; 2], a: [f32; 2], b: [f32; 2]) -> f32 {
    let (vx, vy) = (b[0] - a[0], b[1] - a[1]);
    let len = vx * vx + vy * vy;
    let k = if len > 0.0 {
        (((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / len).clamp(0.0, 1.0)
    } else {
        0.0
    };
    (p[0] - a[0] - k * vx).hypot(p[1] - a[1] - k * vy)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(json: serde_json::Value) -> Project {
        let mut p = serde_json::to_value(Project::empty()).unwrap();
        for (k, v) in json.as_object().unwrap() {
            p[k] = v.clone();
        }
        serde_json::from_value(p).unwrap()
    }

    fn strip(id: &str, y: f32, zone: Option<&str>) -> serde_json::Value {
        serde_json::json!({
            "id": id, "name": id, "zone": zone, "pixel_count": 11,
            "points": [[0.0, y], [100.0, y]],
            "patch": {"node": "n", "output": 1, "start_pixel": 0},
        })
    }

    fn at(p: &Project, spaces: &[u16], fixture: usize, q: [f32; 2]) -> Vec<(u16, f32)> {
        let mut out = vec![];
        Masks::new(p, spaces).covers(fixture, spaces[fixture], q, &mut out);
        out.iter().map(|c| (c.zone, c.amount)).collect()
    }

    #[test]
    fn strips_with_a_soft_edge_reach_their_neighbours_in_the_same_space() {
        let p = project(serde_json::json!({
            "fixtures": [strip("a", 0.0, Some("desk")), strip("b", 10.0, None)],
            "zones": [{"id": "desk", "name": "Desk", "soft_edge": 20.0}],
        }));
        assert_eq!(at(&p, &[0, 0], 0, [50.0, 0.0]), [(0, 1.0)]);
        assert_eq!(at(&p, &[0, 0], 1, [50.0, 10.0]), [(0, 0.5)]);
        assert_eq!(at(&p, &[0, 1], 1, [50.0, 10.0]), []);
        let mut hard = p.clone();
        hard.zones[0].soft_edge = 0.0;
        assert_eq!(at(&hard, &[0, 0], 1, [50.0, 10.0]), []);
    }

    #[test]
    fn an_area_cuts_through_strips_and_the_first_zone_is_on_top() {
        let p = project(serde_json::json!({
            "fixtures": [strip("a", 0.0, Some("strips")), strip("b", 10.0, None)],
            "zones": [
                {"id": "area", "name": "Area", "soft_edge": 10.0,
                 "area": {"x": 20.0, "y": 0.0, "w": 40.0, "h": 40.0}},
                {"id": "strips", "name": "Strips"},
            ],
        }));
        assert_eq!(at(&p, &[0, 0], 0, [30.0, 0.0]), [(1, 1.0), (0, 1.0)]);
        assert_eq!(at(&p, &[0, 0], 0, [45.0, 0.0]), [(1, 1.0), (0, 0.5)]);
        assert_eq!(at(&p, &[0, 0], 1, [60.0, 10.0]), []);
    }

    #[test]
    fn distances_to_turned_boxes_and_ellipses() {
        let mut a = ZoneArea {
            x: 0.0,
            y: 0.0,
            w: 40.0,
            h: 20.0,
            rotation: 90.0,
            round: false,
        };
        assert!(outside(&a, [0.0, 19.0]) <= 0.0);
        assert!((outside(&a, [15.0, 0.0]) - 5.0).abs() < 1e-3);
        a.round = true;
        assert!(outside(&a, [9.0, 18.0]) > 0.0);
        assert!((outside(&a, [0.0, 26.0]) - 6.0).abs() < 1e-3);
    }
}
