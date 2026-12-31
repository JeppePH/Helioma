//! Generators, layers and per-pixel sampling.
//!
//! A scene is a stack of layers. Each layer is a generator evaluated at every pixel, then blended
//! onto the layers below with a blend mode and opacity. Generators see both coordinate systems:
//! the stage (room) and the strip (position along the fixture).

use serde::{Deserialize, Serialize};

pub use crate::generators::{Generator, Space, Stop};

/// Linear RGB, 0..1 per channel. Converted to 8 bits only at output.
pub type Rgb = [f32; 3];

/// Where a pixel is, in both coordinate systems a generator may use.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct PixelCtx {
    /// Stage position normalised to 0..1 across the stage width and height.
    pub x: f32,
    pub y: f32,
    /// Stage position in units of the stage's longest side (keeps shapes round in noise).
    pub sx: f32,
    pub sy: f32,
    /// Position along its fixture, 0 at the first pixel and 1 at the last.
    pub u: f32,
    /// Pixel index on its fixture.
    pub index: u32,
    /// A number unique to this pixel in the project, for random-looking effects.
    pub seed: u32,
    /// Stage position in centimetres, for layers placed in an area of the stage.
    pub cx: f32,
    pub cy: f32,
    /// Width / height of the area the pixel is in (keeps radial shapes round).
    pub aspect: f32,
    /// The fixture's zone as `zone_hash(id)`; `ZONE_NONE` without one; 0 (default): any zone,
    /// used for the content picture where every layer shows.
    pub zone: u32,
    /// The fixture as `strip_hash(id)`, for a scene's per-strip settings; 0 (default): no strip,
    /// which every strip setting leaves alone (the content picture).
    pub strip: u32,
}

/// `PixelCtx::zone` of a pixel on a fixture without a zone.
pub const ZONE_NONE: u32 = 1;

/// A zone id as a number for `PixelCtx::zone` (FNV-1a, never 0 or 1).
pub fn zone_hash(id: &str) -> u32 {
    let mut h: u32 = 0x811c9dc5;
    for b in id.bytes() {
        h = (h ^ b as u32).wrapping_mul(0x01000193);
    }
    h.max(2)
}

/// A fixture id as a number for `PixelCtx::strip` (never 0).
pub fn strip_hash(id: &str) -> u32 {
    zone_hash(id)
}

/// A scene's own setting for one strip: how strongly it shows the scene, muted, or solo.
/// Only strips that differ from the default are listed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(from = "StripLookFile")]
pub struct StripLook {
    /// Fixture id.
    pub id: String,
    /// 0..1: how much of the scene this strip shows.
    #[serde(default = "one", skip_serializing_if = "is_one")]
    pub opacity: f32,
    /// Dark in this scene.
    #[serde(default, skip_serializing_if = "is_false")]
    pub mute: bool,
    /// When any strip in the scene is solo, only solo strips light.
    #[serde(default, skip_serializing_if = "is_false")]
    pub solo: bool,
    /// `strip_hash(id)`, worked out once when the scene is read.
    #[serde(skip)]
    pub(crate) hash: u32,
}

impl StripLook {
    pub fn new(id: &str) -> Self {
        Self {
            id: id.into(),
            opacity: 1.0,
            mute: false,
            solo: false,
            hash: strip_hash(id),
        }
    }
}

/// `StripLook` as stored, before its hash is worked out.
#[derive(Deserialize)]
struct StripLookFile {
    id: String,
    #[serde(default = "one")]
    opacity: f32,
    #[serde(default)]
    mute: bool,
    #[serde(default)]
    solo: bool,
}

impl From<StripLookFile> for StripLook {
    fn from(f: StripLookFile) -> Self {
        Self {
            hash: strip_hash(&f.id),
            id: f.id,
            opacity: f.opacity,
            mute: f.mute,
            solo: f.solo,
        }
    }
}

fn one() -> f32 {
    1.0
}

fn is_one(v: &f32) -> bool {
    *v == 1.0
}

fn is_false(b: &bool) -> bool {
    !*b
}

/// A rectangle on the stage that a layer's content is drawn into: centre, size (cm) and rotation
/// (degrees, clockwise). Pixels outside it do not see the layer.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Area {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    #[serde(default)]
    pub rotation: f32,
}

impl Area {
    /// The pixel in the area's own 0..1 coordinates, or None when it is outside.
    pub fn local(&self, p: &PixelCtx) -> Option<PixelCtx> {
        let (w, h) = (self.w.max(0.01), self.h.max(0.01));
        let (dx, dy) = (p.cx - self.x, p.cy - self.y);
        let (s, c) = self.rotation.to_radians().sin_cos();
        let lx = dx * c + dy * s;
        let ly = -dx * s + dy * c;
        let (nx, ny) = (lx / w + 0.5, ly / h + 0.5);
        if !(0.0..=1.0).contains(&nx) || !(0.0..=1.0).contains(&ny) {
            return None;
        }
        let longest = w.max(h);
        Some(PixelCtx {
            x: nx,
            y: ny,
            sx: nx * w / longest,
            sy: ny * h / longest,
            aspect: w / h,
            ..*p
        })
    }
}

/// A scene and where it is drawn: across the whole stage, or inside the box of the space each
/// pixel is in (so one scene from the library fits any building or floor).
#[derive(Debug, Clone, PartialEq)]
pub struct Look {
    pub scene: std::sync::Arc<Scene>,
    /// Drawn in the pixel's space (its local coordinates) rather than across the stage.
    pub local: bool,
}

impl Look {
    pub fn stage(scene: std::sync::Arc<Scene>) -> Self {
        Self {
            scene,
            local: false,
        }
    }

    pub fn space(scene: std::sync::Arc<Scene>) -> Self {
        Self { scene, local: true }
    }

    /// Colour of a pixel that is at `g` on the stage and at `l` in its space.
    #[inline]
    pub fn sample(&self, g: &PixelCtx, l: &PixelCtx, t: f64) -> Rgb {
        self.scene.sample(if self.local { l } else { g }, t)
    }
}

/// A pixel's place in a space's box: the same pixel as `p` (stage), with its coordinates taken
/// from the box (top-left `x, y`, size `w, h`, in cm).
pub fn in_box(p: &PixelCtx, x: f32, y: f32, w: f32, h: f32) -> PixelCtx {
    let (w, h) = (w.max(1.0), h.max(1.0));
    let longest = w.max(h);
    let (cx, cy) = (p.cx - x, p.cy - y);
    PixelCtx {
        x: cx / w,
        y: cy / h,
        sx: cx / longest,
        sy: cy / longest,
        cx,
        cy,
        aspect: w / h,
        ..*p
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Scene {
    pub layers: Vec<Layer>,
    /// Per-strip opacity, mute and solo in this scene.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub strips: Vec<StripLook>,
}

impl Scene {
    pub fn warm_white() -> Self {
        Scene {
            layers: vec![Layer {
                id: "layer1".into(),
                name: "Warm white".into(),
                generator: Generator::Kelvin { kelvin: 2700.0 },
                ..Layer::default()
            }],
            strips: vec![],
        }
    }

    /// The colour at `p` from the layers `include` picks (used to draw the content image, which
    /// leaves out effects that only exist along strips).
    pub fn sample_where(&self, p: &PixelCtx, t: f64, include: impl Fn(&Layer) -> bool) -> Rgb {
        let mut out = [0.0; 3];
        for l in self.layers.iter().filter(|l| include(l)) {
            if !l.enabled || l.opacity <= 0.0 {
                continue;
            }
            if !l.zones.is_empty() && p.zone != 0 && !l.zones.iter().any(|z| zone_hash(z) == p.zone)
            {
                continue;
            }
            let c = match &l.area {
                None => l.generator.sample(p, t),
                Some(a) => match a.local(p) {
                    Some(q) => l.generator.sample(&q, t),
                    None => continue,
                },
            };
            out = l.blend.apply(out, c, l.opacity.min(1.0));
        }
        out
    }

    pub fn sample(&self, p: &PixelCtx, t: f64) -> Rgb {
        let g = self.strip_gain(p.strip);
        if g <= 0.0 {
            return [0.0; 3];
        }
        let c = self.sample_where(p, t, |_| true);
        if g >= 1.0 {
            c
        } else {
            c.map(|v| v * g)
        }
    }

    /// How much of the scene the strip `strip` (`PixelCtx::strip`) shows, 0..1, from the
    /// scene's per-strip opacity, mute and solo. 1 for no strip (0).
    pub fn strip_gain(&self, strip: u32) -> f32 {
        if self.strips.is_empty() || strip == 0 {
            return 1.0;
        }
        let own = self.strips.iter().find(|s| s.hash == strip);
        let solo = self.strips.iter().any(|s| s.solo);
        match own {
            Some(s) if s.mute || (solo && !s.solo) => 0.0,
            Some(s) if s.opacity.is_nan() => 1.0,
            Some(s) => s.opacity.clamp(0.0, 1.0),
            None if solo => 0.0,
            None => 1.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Layer {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub generator: Generator,
    pub blend: Blend,
    pub opacity: f32,
    /// Where on the stage the content is drawn. None: the whole stage.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub area: Option<Area>,
    /// Only pixels on fixtures in these zones see the layer. Empty: every pixel.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub zones: Vec<String>,
    /// Settings of this layer that follow a signal (sun height, time of day, weather, a sensor).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub follow: Vec<crate::signals::Follow>,
}

impl Default for Layer {
    fn default() -> Self {
        Self {
            id: "layer".into(),
            name: "Layer".into(),
            enabled: true,
            generator: Generator::default(),
            blend: Blend::Normal,
            opacity: 1.0,
            area: None,
            zones: vec![],
            follow: vec![],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Blend {
    #[default]
    Normal,
    Add,
    Multiply,
    Screen,
    Max,
    /// Takes away the light underneath where this layer is bright, whatever its colour: full
    /// brightness leaves it dark, black leaves it as it is. The colour underneath keeps its tint.
    Subtract,
}

impl Blend {
    pub fn apply(self, base: Rgb, c: Rgb, opacity: f32) -> Rgb {
        let mut out = [0.0; 3];
        let keep = 1.0 - c[0].max(c[1]).max(c[2]).clamp(0.0, 1.0);
        for i in 0..3 {
            let (b, c) = (base[i], c[i]);
            let mixed = match self {
                Blend::Normal => c,
                Blend::Add => b + c,
                Blend::Multiply => b * c,
                Blend::Screen => 1.0 - (1.0 - b.min(1.0)) * (1.0 - c.min(1.0)),
                Blend::Max => b.max(c),
                Blend::Subtract => b * keep,
            };
            out[i] = b + (mixed - b) * opacity;
        }
        out
    }
}

/// Colour of a black body at `kelvin`, scaled so the brightest channel is 1.
/// Tanner Helland's fit, converted to linear light.
pub fn kelvin_to_rgb(kelvin: f32) -> Rgb {
    let t = kelvin.clamp(1000.0, 12000.0) / 100.0;
    let r = if t <= 66.0 {
        255.0
    } else {
        329.699 * (t - 60.0).powf(-0.133_204_76)
    };
    let g = if t <= 66.0 {
        99.470_8 * t.ln() - 161.119_57
    } else {
        288.122_16 * (t - 60.0).powf(-0.075_514_85)
    };
    let b = if t >= 66.0 {
        255.0
    } else if t <= 19.0 {
        0.0
    } else {
        138.517_73 * (t - 10.0).ln() - 305.044_8
    };
    let lin = |v: f32| (v.clamp(0.0, 255.0) / 255.0).powf(2.2);
    let c = [lin(r), lin(g), lin(b)];
    let m = c[0].max(c[1]).max(c[2]).max(1e-6);
    [c[0] / m, c[1] / m, c[2] / m]
}

pub fn hsv(h: f32, s: f32, v: f32) -> Rgb {
    let i = (h * 6.0).floor();
    let f = h * 6.0 - i;
    let p = v * (1.0 - s);
    let q = v * (1.0 - f * s);
    let t = v * (1.0 - (1.0 - f) * s);
    match i as i32 % 6 {
        0 => [v, t, p],
        1 => [q, v, p],
        2 => [p, v, t],
        3 => [p, q, v],
        4 => [t, p, v],
        _ => [v, p, q],
    }
}

/// An image of the content (spatial layers only, sRGB-encoded for the screen) for the map, over
/// the box around every space (the stage when there are none): `u16 cols, u16 rows`, then the
/// box `f32 x, y, w, h` in cm (all little endian), then RGB bytes row by row. Each image pixel is
/// sampled at its centre.
pub fn content_image(scene: &Scene, stage: (f32, f32), cols: u32, t: f64) -> Vec<u8> {
    content_image_spaces(scene, &[], stage, cols, t)
}

/// [`content_image`] with spaces: inside each box (`x, y, w, h` in cm) its own scene, or the
/// house's scene when it has none, is drawn in the box's own coordinates. Between the boxes the
/// image is dark.
pub fn content_image_spaces(
    scene: &Scene,
    spaces: &[([f32; 4], Option<std::sync::Arc<Scene>>)],
    stage: (f32, f32),
    cols: u32,
    t: f64,
) -> Vec<u8> {
    let (sw, sh) = (stage.0.max(1.0), stage.1.max(1.0));
    let (x0, y0, w, h) = if spaces.is_empty() {
        (0.0, 0.0, sw, sh)
    } else {
        let (mut a, mut b, mut c, mut d) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
        for (bx, _) in spaces {
            a = a.min(bx[0]);
            b = b.min(bx[1]);
            c = c.max(bx[0] + bx[2]);
            d = d.max(bx[1] + bx[3]);
        }
        (a, b, (c - a).max(1.0), (d - b).max(1.0))
    };
    let cols = cols.clamp(1, 400);
    let rows = ((cols as f32 * h / w).round() as u32).clamp(1, 400);
    let longest = sw.max(sh);
    let mut out = Vec::with_capacity(20 + (cols * rows * 3) as usize);
    out.extend_from_slice(&(cols as u16).to_le_bytes());
    out.extend_from_slice(&(rows as u16).to_le_bytes());
    for v in [x0, y0, w, h] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for r in 0..rows {
        for c in 0..cols {
            let cx = x0 + (c as f32 + 0.5) / cols as f32 * w;
            let cy = y0 + (r as f32 + 0.5) / rows as f32 * h;
            let p = PixelCtx {
                x: cx / sw,
                y: cy / sh,
                sx: cx / longest,
                sy: cy / longest,
                cx,
                cy,
                aspect: sw / sh,
                seed: r * cols + c,
                ..Default::default()
            };
            let spatial = |l: &Layer| l.generator.is_spatial();
            let rgb = match spaces
                .iter()
                .find(|(b, _)| cx >= b[0] && cx <= b[0] + b[2] && cy >= b[1] && cy <= b[1] + b[3])
            {
                Some((b, own)) => own.as_deref().unwrap_or(scene).sample_where(
                    &in_box(&p, b[0], b[1], b[2], b[3]),
                    t,
                    spatial,
                ),
                // Between spaces nothing is drawn (strips there light, but have no room of their own).
                None if !spaces.is_empty() => [0.0; 3],
                None => scene.sample_where(&p, t, spatial),
            };
            // Screens expect sRGB: encode so warm white looks like warm white, not orange.
            out.extend(rgb.iter().map(|v| to_u8(v.max(0.0).powf(1.0 / 2.2))));
        }
    }
    out
}

/// The layer in `prev` whose motion `layer` carries on from: the same id and the same kind of
/// pattern (phases mean something else in another kind).
fn moving_from<'a>(layer: &Layer, prev: &'a Scene) -> Option<&'a Layer> {
    let kind = std::mem::discriminant(&layer.generator);
    prev.layers
        .iter()
        .find(|o| o.id == layer.id && std::mem::discriminant(&o.generator) == kind)
        .filter(|_| !layer.generator.rests())
}

/// Gives each layer of `next` the motion of the layer with the same id in `prev`, unchanged, so
/// two scenes that differ only in where their patterns have got to compare equal.
pub fn keep_motion(next: &mut Scene, prev: &Scene) {
    for l in &mut next.layers {
        let old = moving_from(l, prev);
        if let (Some(m), Some((om, _))) = (
            l.generator.motion_mut(),
            old.and_then(|o| o.generator.motion()),
        ) {
            *m = om;
        }
    }
}

/// `next` replaces `prev` at `t`: each moving layer carries on from where the layer with the same
/// id in `prev` had got to, so a new speed or direction turns the pattern smoothly instead of
/// making it jump. A new layer starts from zero, and so does every layer without a `prev`: layer
/// ids are only unique within a scene, so pass None when another scene was on.
pub fn carry_motion(next: &mut Scene, prev: Option<&Scene>, t: f64) {
    for l in &mut next.layers {
        let old = prev
            .and_then(|p| moving_from(l, p))
            .and_then(|o| o.generator.motion());
        let rests = l.generator.rests();
        if let Some(m) = l.generator.motion_mut() {
            if rests {
                *m = Default::default();
                continue;
            }
            *m = crate::generators::Motion {
                at: t,
                base: old.map_or([0.0; 3], |(om, rates)| om.phase(rates, t)),
            };
        }
    }
}

/// Linear 0..1 to 8 bits, clamped. Gamma and white balance come with the colour pipeline.
#[inline]
pub fn to_u8(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    fn px(x: f32, u: f32) -> PixelCtx {
        PixelCtx {
            x,
            y: 0.5,
            sx: x,
            sy: 0.5,
            u,
            index: 0,
            seed: 1,
            ..Default::default()
        }
    }

    #[test]
    fn blend_modes() {
        let base = [0.5, 0.5, 0.5];
        let c = [1.0, 0.0, 0.5];
        assert_eq!(Blend::Normal.apply(base, c, 1.0), c);
        assert_eq!(Blend::Normal.apply(base, c, 0.0), base);
        assert_eq!(Blend::Add.apply(base, c, 1.0), [1.5, 0.5, 1.0]);
        assert_eq!(Blend::Multiply.apply(base, c, 1.0), [0.5, 0.0, 0.25]);
        assert_eq!(Blend::Max.apply(base, c, 1.0), [1.0, 0.5, 0.5]);
    }

    #[test]
    fn subtract_removes_light_and_keeps_the_tint() {
        let base = [1.0, 0.5, 0.25];
        let sub = |c, opacity| Blend::Subtract.apply(base, c, opacity);
        assert_eq!(sub([0.0; 3], 1.0), base);
        assert_eq!(sub([0.5; 3], 1.0), [0.5, 0.25, 0.125]);
        // The layer's own colour doesn't matter, only how bright it is.
        assert_eq!(sub([1.0, 0.0, 0.0], 1.0), [0.0; 3]);
        assert_eq!(sub([1.0; 3], 0.5), [0.5, 0.25, 0.125]);
        // Layers that add up past full never turn the light negative.
        assert_eq!(sub([2.0; 3], 1.0), [0.0; 3]);
        assert_eq!(
            serde_json::from_str::<Blend>("\"subtract\"").unwrap(),
            Blend::Subtract
        );
    }

    #[test]
    fn scene_stacks_layers_and_skips_disabled() {
        let solid = |color| Layer {
            generator: Generator::Solid { color },
            ..Layer::default()
        };
        let scene = Scene {
            strips: vec![],
            layers: vec![
                solid([1.0, 0.0, 0.0]),
                Layer {
                    blend: Blend::Add,
                    opacity: 0.5,
                    ..solid([0.0, 0.0, 1.0])
                },
                Layer {
                    enabled: false,
                    ..solid([0.0, 1.0, 0.0])
                },
            ],
        };
        assert_eq!(scene.sample(&px(0.0, 0.0), 0.0), [1.0, 0.0, 0.5]);
    }

    #[test]
    fn area_places_content_on_the_stage() {
        let layer = Layer {
            generator: Generator::Gradient(crate::generators::Gradient {
                stops: vec![
                    Stop {
                        pos: 0.0,
                        color: [0.0; 3],
                        ..Stop::default()
                    },
                    Stop {
                        pos: 1.0,
                        color: [1.0; 3],
                        ..Stop::default()
                    },
                ],
                ..Default::default()
            }),
            area: Some(Area {
                x: 100.0,
                y: 50.0,
                w: 100.0,
                h: 20.0,
                rotation: 0.0,
            }),
            ..Layer::default()
        };
        let scene = Scene {
            strips: vec![],
            layers: vec![layer.clone()],
        };
        let at = |cx: f32, cy: f32| PixelCtx {
            cx,
            cy,
            ..Default::default()
        };
        // Left edge of the box is black, the right edge white, outside it nothing.
        assert!(scene.sample(&at(51.0, 50.0), 0.0)[0] < 0.05);
        assert!(scene.sample(&at(149.0, 50.0), 0.0)[0] > 0.95);
        assert_eq!(scene.sample(&at(160.0, 50.0), 0.0), [0.0; 3]);
        assert_eq!(scene.sample(&at(100.0, 70.0), 0.0), [0.0; 3]);
        // Rotated 90 degrees clockwise: the gradient now runs top to bottom.
        let mut rotated = layer;
        rotated.area.as_mut().unwrap().rotation = 90.0;
        let scene = Scene {
            strips: vec![],
            layers: vec![rotated],
        };
        assert!(scene.sample(&at(100.0, 1.0), 0.0)[0] < 0.05);
        assert!(scene.sample(&at(100.0, 99.0), 0.0)[0] > 0.95);
        assert_eq!(scene.sample(&at(140.0, 50.0), 0.0), [0.0; 3]);
    }

    #[test]
    fn content_image_has_stage_aspect() {
        let img = content_image(&Scene::warm_white(), (400.0, 200.0), 40, 0.0);
        assert_eq!(u16::from_le_bytes([img[0], img[1]]), 40);
        assert_eq!(u16::from_le_bytes([img[2], img[3]]), 20);
        assert_eq!(img.len(), 20 + 40 * 20 * 3);
        assert_eq!(
            f32::from_le_bytes([img[12], img[13], img[14], img[15]]),
            400.0
        );
        assert_eq!(img[20], 255);
    }

    #[test]
    fn content_image_covers_the_spaces_and_draws_the_house_scene_in_each() {
        // The image spans the box around both spaces, not the (smaller) stage.
        let mut scene = Scene::warm_white();
        scene.layers[0].generator = Generator::Solid {
            color: [1.0, 1.0, 1.0],
        };
        let spaces = [
            ([100.0, 0.0, 100.0, 100.0], None),
            ([300.0, 0.0, 100.0, 100.0], None),
        ];
        let img = content_image_spaces(&scene, &spaces, (50.0, 50.0), 30, 0.0);
        assert_eq!(f32::from_le_bytes([img[4], img[5], img[6], img[7]]), 100.0);
        assert_eq!(
            f32::from_le_bytes([img[12], img[13], img[14], img[15]]),
            300.0
        );
        assert_eq!(u16::from_le_bytes([img[2], img[3]]), 10);
        let px = |c: usize, r: usize| img[20 + (r * 30 + c) * 3];
        assert_eq!(px(5, 5), 255);
        assert_eq!(px(15, 5), 0);
        assert_eq!(px(25, 5), 255);
    }

    #[test]
    fn to_u8_clamps_and_rounds() {
        assert_eq!(to_u8(-1.0), 0);
        assert_eq!(to_u8(2.0), 255);
        assert_eq!(to_u8(0.5), 128);
    }

    #[test]
    fn carried_motion_turns_without_a_jump() {
        use crate::generators::Noise;
        let noise = |angle: f32| Scene {
            strips: vec![],
            layers: vec![Layer {
                generator: Generator::Noise(Noise {
                    drift_angle: angle,
                    drift_speed: 0.8,
                    evolve: 0.3,
                    ..Noise::default()
                }),
                ..Layer::default()
            }],
        };
        let t = 5000.0;
        let p = px(0.37, 0.0);
        let before = noise(0.0);
        let mut after = noise(120.0);
        keep_motion(&mut after, &before);
        assert_ne!(after, before);
        // Without carrying, the new direction moves the pattern by thousands of features at once.
        let jumped = (after.sample(&p, t)[0] - before.sample(&p, t)[0]).abs();
        carry_motion(&mut after, Some(&before), t);
        assert_eq!(after.sample(&p, t), before.sample(&p, t));
        assert!(jumped > 0.0);
        // A scene that is the same apart from motion compares equal once the motion is kept.
        let mut same = noise(120.0);
        keep_motion(&mut same, &after);
        assert_eq!(same, after);
    }

    #[test]
    fn a_still_gradient_shows_as_set_whatever_played_before() {
        use crate::generators::{Gradient, Noise};
        let one = |generator: Generator| Scene {
            strips: vec![],
            layers: vec![Layer {
                id: "layer1".into(),
                generator,
                ..Layer::default()
            }],
        };
        let still = one(Generator::Gradient(Gradient::default()));
        let t = 5000.0;
        let p = px(0.8, 0.0);
        let want = still.sample(&p, t);
        // The layer was a drifting noise, or a gradient that ran past its end colour.
        for before in [
            Generator::Noise(Noise {
                drift_speed: 0.05,
                ..Noise::default()
            }),
            Generator::Gradient(Gradient {
                speed: 0.05,
                ..Gradient::default()
            }),
        ] {
            let before = one(before);
            let mut after = still.clone();
            keep_motion(&mut after, &before);
            carry_motion(&mut after, Some(&before), t);
            assert_eq!(after.sample(&p, t), want);
            // And compares equal to the same scene again: nothing to redo.
            assert_eq!(after, still);
        }
    }
}
