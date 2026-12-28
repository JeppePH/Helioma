//! Output: turns a project into a fixed list of universes once, then fills and sends them each frame
//! without allocating.

use crate::model::{Project, PIXELS_PER_UNIVERSE};
use crate::render::{PixelCtx, Scene};
use crate::zones::Cover;
use helioma_artnet as artnet;
use std::collections::BTreeMap;
use std::io;
use std::net::SocketAddr;
use tokio::net::UdpSocket;

/// Bytes of pixel data per universe: 170 RGB pixels.
const UNIVERSE_BYTES: usize = PIXELS_PER_UNIVERSE as usize * 3;

#[derive(Debug, Clone)]
pub struct NodeTarget {
    pub id: String,
    pub addr: SocketAddr,
    pub sync: bool,
    /// Range of `OutputFrame::slots` that belong to this node.
    slots: std::ops::Range<usize>,
    first_universe: u16,
    universes_per_output: u16,
}

/// One whole node output lit for identify, wired pixels or not, so people can find where an
/// output's strip hangs before they draw it.
#[derive(Debug, Clone)]
struct LitOutput {
    node: usize,
    output: u16,
    /// Universes of the output, `first..end`.
    universes: std::ops::Range<u16>,
    /// The output's universes that no fixture uses yet (not in `OutputFrame::slots`).
    extra: Vec<Slot>,
    /// Lit now; false while the extra universes go on being sent dark for a moment.
    on: bool,
    /// Frames left to send the extra universes dark after identify ends.
    linger: u32,
}

/// A line drawn on the map to check where strips really hang: the LEDs under it light white.
#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize)]
pub struct TestLine {
    /// Its ends on the stage, in cm.
    pub from: [f32; 2],
    pub to: [f32; 2],
    /// How wide it is, in cm.
    pub width: f32,
    /// Everything not under the line goes dark, instead of playing on.
    #[serde(default)]
    pub others_off: bool,
}

impl TestLine {
    /// Is this place on the stage (cm) under the line? Its ends are round.
    fn covers(&self, x: f32, y: f32) -> bool {
        let [ax, ay] = self.from;
        let (dx, dy) = (self.to[0] - ax, self.to[1] - ay);
        let len2 = dx * dx + dy * dy;
        let k = if len2 > 0.0 {
            (((x - ax) * dx + (y - ay) * dy) / len2).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let (ex, ey) = (x - (ax + k * dx), y - (ay + k * dy));
        let r = self.width / 2.0;
        ex * ex + ey * ey <= r * r
    }
}

#[derive(Debug, Clone)]
pub struct Slot {
    pub universe: u16,
    pub data: [u8; UNIVERSE_BYTES],
}

#[derive(Debug, Clone)]
struct MappedPixel {
    slot: u32,
    /// Index of the node in `OutputFrame::nodes`.
    node: u16,
    offset: u16,
    fixture: u32,
    /// Wire byte k carries colour channel order[k].
    order: [u8; 3],
    /// Most each channel may give (white balance), 0..1.
    balance: [f32; 3],
    /// The strip's wiring light factor: 0 when switched off, else its max brightness.
    wiring: f32,
    /// The zones that cover it, as a range of `OutputFrame::covers`.
    covers: (u32, u32),
    /// Byte offset of this pixel in the preview buffer.
    preview: u32,
    /// Index of its space in the project's spaces; `spaces.len()` (or 0 without spaces) when in none.
    space: u16,
    ctx: PixelCtx,
    /// The pixel's place in its space's box (the same as `ctx` when in no space).
    local: PixelCtx,
}

/// Counters for one node since the engine started.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NodeCounters {
    pub packets: u64,
    pub errors: u64,
    pub last_error: Option<String>,
}

/// Everything the frame loop needs, prepared from the project.
#[derive(Debug, Clone)]
pub struct OutputFrame {
    pub nodes: Vec<NodeTarget>,
    pub slots: Vec<Slot>,
    pixels: Vec<MappedPixel>,
    /// Fixture ids in project order, for identify and preview.
    pub fixture_ids: Vec<String>,
    /// Pixels per fixture in the preview (every pixel of its shape, sent or not).
    pub preview_counts: Vec<u32>,
    /// RGB of every fixture's pixels in project and wiring order, after brightness and the power limit, before white balance (the colour meant).
    pub preview: Vec<u8>,
    pub counters: Vec<NodeCounters>,
    /// Estimated current per node in the last frame, in amps (after the power limit).
    pub node_amps: Vec<f32>,
    /// Per node: the last frame was dimmed to stay under its power limit.
    pub node_limited: Vec<bool>,
    /// Per node: the most channel-units (sum of 0..1 channel values) its power supply allows,
    /// after the idle current of its LEDs.
    node_budget: Vec<Option<f32>>,
    /// Per node: what its LEDs draw when dark (driver chips), in amps.
    node_idle_amps: Vec<f32>,
    /// Amps per channel unit (a channel at full).
    amps_per_unit: f32,
    /// Spatial dithering: levels between the 8-bit steps, spread over neighbouring pixels.
    dither: bool,
    /// This frame's colours (after brightness), before the power limit and rounding.
    lin: Vec<[f32; 3]>,
    /// Zones over each pixel, the bottom one first (see `MappedPixel::covers`).
    covers: Vec<Cover>,
    /// Problems found while patching, e.g. a fixture on an unknown node.
    pub warnings: Vec<String>,
    sequence: u8,
    packet: Vec<u8>,
    sync_packet: Vec<u8>,
    lit: Option<LitOutput>,
    test_line: Option<TestLine>,
}

impl OutputFrame {
    pub fn new(project: &Project) -> Self {
        let mut warnings = Vec::new();
        let node_index: BTreeMap<&str, usize> = project
            .nodes
            .iter()
            .enumerate()
            .map(|(i, n)| (n.id.as_str(), i))
            .collect();

        // First pass: find every pixel's (node, universe, offset).
        struct Pending {
            node: usize,
            universe: u16,
            offset: u16,
            fixture: u32,
            order: [u8; 3],
            balance: [f32; 3],
            wiring: f32,
            covers: (u32, u32),
            preview: u32,
            space: u16,
            ctx: PixelCtx,
        }
        let mut pending = Vec::new();
        let spaces: Vec<u16> = project
            .fixtures
            .iter()
            .map(|f| project.space_of(f).unwrap_or(project.spaces.len()) as u16)
            .collect();
        let masks = crate::zones::Masks::new(project, &spaces);
        let mut covers = Vec::new();
        let (sw, sh) = (project.stage.width.max(1.0), project.stage.height.max(1.0));
        let longest = sw.max(sh);
        let preview_counts: Vec<u32> = project
            .fixtures
            .iter()
            .map(|f| f.pixel_positions().len() as u32)
            .collect();
        let mut preview_offsets = Vec::with_capacity(preview_counts.len());
        let mut total = 0u32;
        for c in &preview_counts {
            preview_offsets.push(total);
            total += c;
        }
        for (fi, f) in project.fixtures.iter().enumerate() {
            let Some(&ni) = node_index.get(f.patch.node.as_str()) else {
                warnings.push(format!(
                    "{}: node '{}' is not in the project",
                    f.name, f.patch.node
                ));
                continue;
            };
            let node = &project.nodes[ni];
            if !(1..=8).contains(&f.patch.output) {
                warnings.push(format!(
                    "{}: output {} is not 1 to 8",
                    f.name, f.patch.output
                ));
                continue;
            }
            let upo = node.universes_per_output.clamp(1, 4);
            let space = spaces[fi];
            let positions = f.pixel_positions();
            let n = positions.len();
            let mut cut = false;
            for (i, p) in positions.iter().enumerate() {
                let pixel = f.patch.start_pixel + i as u32;
                let uni_in_output = (pixel / PIXELS_PER_UNIVERSE) as u16;
                if uni_in_output >= upo {
                    cut = true;
                    break;
                }
                let first_cover = covers.len() as u32;
                masks.covers(fi, space, *p, &mut covers);
                pending.push(Pending {
                    node: ni,
                    universe: node.first_universe + (f.patch.output - 1) * upo + uni_in_output,
                    offset: ((pixel % PIXELS_PER_UNIVERSE) * 3) as u16,
                    fixture: fi as u32,
                    order: f.color_order.wire(),
                    balance: crate::model::clamp_balance(
                        f.white_balance.unwrap_or(project.power.white_balance),
                    ),
                    wiring: f.wiring_gain(),
                    covers: (first_cover, covers.len() as u32),
                    preview: (preview_offsets[fi] + i as u32) * 3,
                    space,
                    ctx: PixelCtx {
                        x: p[0] / sw,
                        y: p[1] / sh,
                        sx: p[0] / longest,
                        sy: p[1] / longest,
                        seed: preview_offsets[fi] + i as u32,
                        u: if n > 1 {
                            i as f32 / (n - 1) as f32
                        } else {
                            0.0
                        },
                        index: i as u32,
                        cx: p[0],
                        cy: p[1],
                        aspect: sw / sh,
                        zone: f
                            .zone
                            .as_deref()
                            .map(crate::render::zone_hash)
                            .unwrap_or(crate::render::ZONE_NONE),
                        strip: crate::render::strip_hash(&f.id),
                    },
                });
            }
            if cut {
                warnings.push(format!(
                    "{}: pixels past {} on output {} are not sent (node carries {} universe(s) per output)",
                    f.name,
                    upo as u32 * PIXELS_PER_UNIVERSE,
                    f.patch.output,
                    upo
                ));
            }
        }

        warnings.extend(overlaps(project));

        // Second pass: one slot per (node, universe), ordered so each node's slots are contiguous.
        let mut keys: BTreeMap<(usize, u16), usize> = BTreeMap::new();
        for p in &pending {
            keys.insert((p.node, p.universe), 0);
        }
        let mut slots = Vec::with_capacity(keys.len());
        for (i, ((_, universe), idx)) in keys.iter_mut().enumerate() {
            *idx = i;
            slots.push(Slot {
                universe: *universe,
                data: [0; UNIVERSE_BYTES],
            });
        }
        let nodes = project
            .nodes
            .iter()
            .enumerate()
            .map(|(ni, n)| {
                let start = keys
                    .range((ni, 0)..)
                    .next()
                    .map(|(_, &i)| i)
                    .unwrap_or(slots.len());
                let end = keys
                    .range((ni + 1, 0)..)
                    .next()
                    .map(|(_, &i)| i)
                    .unwrap_or(slots.len());
                NodeTarget {
                    id: n.id.clone(),
                    addr: SocketAddr::new(n.ip, n.port),
                    sync: n.sync,
                    slots: start..end.max(start),
                    first_universe: n.first_universe,
                    universes_per_output: n.universes_per_output.clamp(1, 4),
                }
            })
            .collect::<Vec<_>>();
        let pixels: Vec<MappedPixel> = pending
            .into_iter()
            .map(|p| MappedPixel {
                slot: keys[&(p.node, p.universe)] as u32,
                node: p.node as u16,
                offset: p.offset,
                fixture: p.fixture,
                order: p.order,
                balance: p.balance,
                wiring: p.wiring,
                covers: p.covers,
                preview: p.preview,
                space: p.space,
                local: match project.spaces.get(p.space as usize) {
                    Some(b) => crate::render::in_box(&p.ctx, b.x, b.y, b.w, b.h),
                    None => p.ctx,
                },
                ctx: p.ctx,
            })
            .collect();
        let amps_per_unit = project.power.ma_per_channel.max(0.0) / 1000.0;
        let idle_amps = project.power.idle_ma_per_led.max(0.0) / 1000.0;
        let mut node_idle_amps = vec![0.0f32; project.nodes.len()];
        // A strip switched off in the wiring is left out of the power count.
        for p in pixels
            .iter()
            .filter(|p| !project.fixtures[p.fixture as usize].off)
        {
            node_idle_amps[p.node as usize] += idle_amps;
        }
        let node_budget = project
            .nodes
            .iter()
            .zip(&node_idle_amps)
            .map(|(n, idle)| {
                n.max_amps
                    .filter(|a| *a > 0.0 && amps_per_unit > 0.0)
                    .map(|a| (a - idle).max(0.0) / amps_per_unit)
            })
            .collect();
        Self {
            node_amps: vec![0.0; nodes.len()],
            node_limited: vec![false; nodes.len()],
            node_budget,
            node_idle_amps,
            amps_per_unit,
            dither: project.power.dither,
            lin: vec![[0.0; 3]; pixels.len()],
            fixture_ids: project.fixtures.iter().map(|f| f.id.clone()).collect(),
            preview: vec![0; total as usize * 3],
            preview_counts,
            counters: vec![NodeCounters::default(); nodes.len()],
            nodes,
            slots,
            pixels,
            covers,
            warnings,
            sequence: 0,
            packet: Vec::with_capacity(18 + 512),
            sync_packet: artnet::art_sync(),
            lit: None,
            test_line: None,
        }
    }

    /// Light every pixel of one node output (wired to a fixture or not) on the next renders, or
    /// stop with None. Everything else keeps showing the scene. Cheap when nothing changes, so the frame loop can call it every frame.
    pub fn light_output(&mut self, target: Option<(&str, u16)>) {
        let want = target.and_then(|(id, out)| {
            let ni = self.nodes.iter().position(|n| n.id == id)?;
            (1..=8).contains(&out).then_some((ni, out))
        });
        let current = self
            .lit
            .as_ref()
            .filter(|l| l.on)
            .map(|l| (l.node, l.output));
        if want == current {
            return;
        }
        // Whatever was lit goes dark: unwired bytes are not rewritten by `render`.
        if let Some(l) = self.lit.as_mut() {
            let node = &self.nodes[l.node];
            for slot in &mut self.slots[node.slots.clone()] {
                if l.universes.contains(&slot.universe) {
                    slot.data.fill(0);
                }
            }
            for slot in &mut l.extra {
                slot.data.fill(0);
            }
            l.on = false;
            l.linger = LIT_LINGER_FRAMES;
        }
        let Some((ni, out)) = want else { return };
        let node = &self.nodes[ni];
        let first = node.first_universe + (out - 1) * node.universes_per_output;
        let universes = first..first + node.universes_per_output;
        let wired: Vec<u16> = self.slots[node.slots.clone()]
            .iter()
            .map(|s| s.universe)
            .collect();
        let extra = universes
            .clone()
            .filter(|u| !wired.contains(u))
            .map(|universe| Slot {
                universe,
                data: [0; UNIVERSE_BYTES],
            })
            .collect();
        self.lit = Some(LitOutput {
            node: ni,
            output: out,
            universes,
            extra,
            on: true,
            linger: 0,
        });
    }

    /// Light the LEDs under a line on the next renders, or stop with None.
    pub fn light_line(&mut self, line: Option<TestLine>) {
        self.test_line = line;
    }

    pub fn slots_of(&self, node: &NodeTarget) -> &[Slot] {
        &self.slots[node.slots.clone()]
    }

    pub fn pixel_count(&self) -> usize {
        self.pixels.len()
    }

    /// Where every mapped pixel is (wiring order), e.g. to sample a scene without sending it.
    pub fn pixel_ctxs(&self) -> impl Iterator<Item = &crate::render::PixelCtx> + '_ {
        self.pixels.iter().map(|p| &p.ctx)
    }

    /// Every mapped pixel as (space index, place on the stage, place in its space).
    pub fn pixel_places(
        &self,
    ) -> impl Iterator<Item = (usize, &crate::render::PixelCtx, &crate::render::PixelCtx)> + '_
    {
        self.pixels
            .iter()
            .map(|p| (p.space as usize, &p.ctx, &p.local))
    }

    /// Fill every universe from `scene` at time `t`, scaled by `gain` (0..1).
    /// With `identify` (one flag per fixture, in project order), the flagged fixtures light in
    /// white on top of the scene, which keeps playing everywhere else.
    pub fn render(&mut self, scene: &Scene, t: f64, gain: f32, identify: Option<&[bool]>) {
        self.render_with(|_, p, _, t| scene.sample(p, t), t, gain, identify)
    }

    /// Like `render`, with any colour function (used for crossfades between scenes and for
    /// spaces with scenes of their own). It gets the pixel's space index (see
    /// [`Self::pixel_places`]), its place on the stage and in its space, and the time.
    pub fn render_with(
        &mut self,
        sample: impl Fn(
            usize,
            &crate::render::PixelCtx,
            &crate::render::PixelCtx,
            f64,
        ) -> crate::render::Rgb,
        t: f64,
        gain: f32,
        identify: Option<&[bool]>,
    ) {
        self.render_layers(sample, |c, _, _, _, _| c, t, gain, identify)
    }

    /// Like [`Self::render_with`], with the zones' light on top: `over` gets the colour of the
    /// scene, the zones that cover the pixel (bottom one first), the pixel's places and the time.
    pub fn render_layers(
        &mut self,
        sample: impl Fn(
            usize,
            &crate::render::PixelCtx,
            &crate::render::PixelCtx,
            f64,
        ) -> crate::render::Rgb,
        over: impl Fn(
            crate::render::Rgb,
            &[Cover],
            &crate::render::PixelCtx,
            &crate::render::PixelCtx,
            f64,
        ) -> crate::render::Rgb,
        t: f64,
        gain: f32,
        identify: Option<&[bool]>,
    ) {
        // 1. Colour of every pixel after brightness, and the load per node.
        let mut load = vec![0.0f32; self.nodes.len()];
        // Identified pixels are marked on top of the running show; everything else keeps playing.
        let line = self.test_line;
        for (i, p) in self.pixels.iter().enumerate() {
            let on_line = line.is_some_and(|l| l.covers(p.ctx.cx, p.ctx.cy));
            let marked = identify.is_some_and(|m| m.get(p.fixture as usize) == Some(&true));
            let (c, gain) = if marked {
                (identify_color(p.ctx.index), 1.0)
            } else if on_line {
                (IDENTIFY_COLOR, 1.0)
            } else if line.is_some_and(|l| l.others_off) {
                ([0.0; 3], 0.0)
            } else {
                let c = sample(p.space as usize, &p.ctx, &p.local, t);
                let covers = &self.covers[p.covers.0 as usize..p.covers.1 as usize];
                let c = if covers.is_empty() {
                    c
                } else {
                    over(c, covers, &p.ctx, &p.local, t)
                };
                (c, gain * p.wiring)
            };
            let b = p.balance;
            let c = [
                (c[0] * gain).clamp(0.0, 1.0) * b[0],
                (c[1] * gain).clamp(0.0, 1.0) * b[1],
                (c[2] * gain).clamp(0.0, 1.0) * b[2],
            ];
            load[p.node as usize] += c[0] + c[1] + c[2];
            self.lin[i] = c;
        }
        // A lit output: count all its pixels, the unwired ones too (a strip may hang there).
        let lit = self
            .lit
            .as_ref()
            .filter(|l| l.on && identify.is_some())
            .map(|l| (l.node, l.universes.clone()));
        if let Some((node, unis)) = &lit {
            let px = unis.len() as f32 * PIXELS_PER_UNIVERSE as f32;
            load[*node] += px * LIT_LEVEL * 3.0;
        }
        // 2. Power limit: scale a node down when its strips would draw more than its supply gives.
        let mut scale = vec![1.0f32; self.nodes.len()];
        for (n, l) in load.iter().enumerate() {
            let limit = self.node_budget.get(n).copied().flatten();
            scale[n] = match limit {
                Some(b) if *l > b => b / l,
                _ => 1.0,
            };
            self.node_limited[n] = scale[n] < 1.0;
            self.node_amps[n] = self.node_idle_amps[n] + l * scale[n] * self.amps_per_unit;
        }
        // The lit output's universes in plain white (same on every colour order); wired pixels
        // are written over below with their identify colour.
        if let Some((node, unis)) = &lit {
            let v = (LIT_LEVEL * scale[*node] * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
            for slot in &mut self.slots[self.nodes[*node].slots.clone()] {
                if unis.contains(&slot.universe) {
                    slot.data.fill(v);
                }
            }
            if let Some(l) = self.lit.as_mut() {
                for slot in &mut l.extra {
                    slot.data.fill(v);
                }
            }
        }
        // 3. To 8 bits. With dithering, a level between two steps is shown by lighting a share of
        //    neighbouring pixels one step higher, in a fixed pattern. Nothing changes from frame to
        //    frame, so a steady scene never flickers (temporal dithering did: 0/1 toggling is very
        //    visible on WS281x at 40 fps), and in a fade each pixel steps once, at its own moment.
        //    The step is taken by the colour as a whole: the brightest channel is dithered and the
        //    others follow it in proportion. Dithering each channel on its own gave neighbouring
        //    pixels different colours when dim (warm white as 3,1,0 next to 4,2,1: orange next
        //    to white), so a steady colour showed as a mix of tints.
        for (i, p) in self.pixels.iter().enumerate() {
            let s = scale[p.node as usize];
            let mut rgb = [0u8; 3];
            let mut shown = [0u8; 3];
            let v = self.lin[i].map(|x| x * s * 255.0);
            let peak = v[0].max(v[1]).max(v[2]);
            // Level of the brightest channel for this pixel, and the factor to bring the colour
            // to it (0 for black).
            let level = (peak + DITHER[(p.ctx.index & 15) as usize])
                .floor()
                .clamp(0.0, 255.0);
            let to_level = if peak > 0.0 { level / peak } else { 0.0 };
            #[allow(clippy::needless_range_loop)]
            for k in 0..3 {
                let v = v[k];
                // The preview shows the colour meant, before white balance corrects the LEDs.
                let b = p.balance[k];
                shown[k] = if b > 0.0 {
                    (v / b + 0.5).clamp(0.0, 255.0) as u8
                } else {
                    0
                };
                rgb[k] = if self.dither {
                    (v * to_level + 0.5).clamp(0.0, 255.0) as u8
                } else {
                    (v + 0.5).clamp(0.0, 255.0) as u8
                };
            }
            let d = &mut self.slots[p.slot as usize].data[p.offset as usize..p.offset as usize + 3];
            for k in 0..3 {
                d[k] = rgb[p.order[k] as usize];
            }
            let o = p.preview as usize;
            self.preview[o..o + 3].copy_from_slice(&shown);
        }
    }

    /// Send every universe as ArtDmx, unicast per node, then ArtSync to nodes that have sync on.
    /// Never waits: a send the OS cannot take right now is counted as an error.
    pub fn send(&mut self, socket: &UdpSocket) -> SendReport {
        self.sequence = self.sequence.wrapping_add(1).max(1);
        let mut report = SendReport::default();
        for (ni, node) in self.nodes.iter().enumerate() {
            let c = &mut self.counters[ni];
            for slot in &self.slots[node.slots.clone()] {
                artnet::write_art_dmx(&mut self.packet, slot.universe, self.sequence, &slot.data);
                record(socket.try_send_to(&self.packet, node.addr), c, &mut report);
            }
            let extra = match &self.lit {
                Some(l) if l.node == ni => l.extra.as_slice(),
                _ => &[],
            };
            for slot in extra {
                artnet::write_art_dmx(&mut self.packet, slot.universe, self.sequence, &slot.data);
                record(socket.try_send_to(&self.packet, node.addr), c, &mut report);
            }
            if node.sync && (!node.slots.is_empty() || !extra.is_empty()) {
                record(
                    socket.try_send_to(&self.sync_packet, node.addr),
                    c,
                    &mut report,
                );
            }
        }
        // After identify ends, the extra universes are sent dark a little longer, then dropped.
        if let Some(l) = self.lit.as_mut().filter(|l| !l.on) {
            l.linger = l.linger.saturating_sub(1);
            if l.linger == 0 {
                self.lit = None;
            }
        }
        report
    }
}

/// Level of a lit output's pixels: dimmer than fixture identify, since an output can carry up
/// to 680 pixels.
const LIT_LEVEL: f32 = 0.3;
/// Frames to keep sending a lit output's unwired universes dark after it stops (about 1 s).
const LIT_LINGER_FRAMES: u32 = 40;

/// Identify colour: half white, bright enough to find a strip, gentle on power supplies.
const IDENTIFY_COLOR: [f32; 3] = [0.5, 0.5, 0.5];
/// Pixels from the data end that fade from green to white, so you see which way a strip runs.
const IDENTIFY_HEAD: u32 = 5;

/// Ordered-dither thresholds for 16 neighbouring pixels: bit-reversed order, so any share of
/// them that steps up is spread evenly along the strip (e.g. a quarter is every fourth pixel).
/// Each pixel's three channels share a threshold, so its colour stays together.
const DITHER: [f32; 16] = {
    let mut t = [0.0; 16];
    let mut i = 0;
    while i < 16 {
        let r = ((i & 1) << 3) | ((i & 2) << 1) | ((i & 4) >> 1) | ((i & 8) >> 3);
        t[i] = 1.0 - (r as f32 + 0.5) / 16.0;
        i += 1;
    }
    t
};

/// Identify colour of pixel `index` on its fixture: pixel 0 green, fading to white over the
/// first `IDENTIFY_HEAD` pixels, then white.
fn identify_color(index: u32) -> [f32; 3] {
    let w = IDENTIFY_COLOR[1];
    let k = (index as f32 / IDENTIFY_HEAD as f32).min(1.0);
    [w * k, w, w * k]
}

/// Strips whose pixel ranges overlap on the same node output.
fn overlaps(project: &Project) -> Vec<String> {
    // (node, output) -> [(first pixel, end pixel, strip name)]
    type Ranges<'a> = BTreeMap<(&'a str, u16), Vec<(u32, u32, &'a str)>>;
    let mut by_output: Ranges = BTreeMap::new();
    for f in &project.fixtures {
        by_output
            .entry((f.patch.node.as_str(), f.patch.output))
            .or_default()
            .push((
                f.patch.start_pixel,
                f.patch.start_pixel + f.pixel_count,
                f.name.as_str(),
            ));
    }
    let mut out = Vec::new();
    for ((node, output), mut ranges) in by_output {
        ranges.sort();
        for w in ranges.windows(2) {
            if w[1].0 < w[0].1 {
                out.push(format!(
                    "{} and {} overlap on {node} output {output} (pixels {} to {})",
                    w[0].2,
                    w[1].2,
                    w[1].0,
                    w[0].1.min(w[1].1) - 1
                ));
            }
        }
    }
    out
}

fn record(r: io::Result<usize>, c: &mut NodeCounters, report: &mut SendReport) {
    match r {
        Ok(_) => {
            c.packets += 1;
            report.packets += 1;
        }
        Err(e) => {
            c.errors += 1;
            report.errors += 1;
            if c.last_error.as_deref() != Some(&e.to_string()) {
                c.last_error = Some(e.to_string());
            }
        }
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct SendReport {
    pub packets: u64,
    pub errors: u64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Fixture, Node, Patch, Stage};

    fn node(id: &str, upo: u16, first: u16, sync: bool) -> Node {
        Node {
            id: id.into(),
            name: id.into(),
            ip: "127.0.0.1".parse().unwrap(),
            universes_per_output: upo,
            first_universe: first,
            sync,
            port: 6454,
            max_amps: None,
            volts: 5.0,
        }
    }

    fn strip(id: &str, node: &str, output: u16, start: u32, count: u32) -> Fixture {
        Fixture {
            id: id.into(),
            name: id.into(),
            points: vec![[0.0, 0.0], [100.0, 0.0]],
            pixel_count: count,
            patch: Patch {
                node: node.into(),
                output,
                start_pixel: start,
            },
            ..Default::default()
        }
    }

    fn solid(color: [f32; 3]) -> Scene {
        Scene {
            strips: vec![],
            layers: vec![crate::render::Layer {
                generator: crate::render::Generator::Solid { color },
                ..Default::default()
            }],
        }
    }

    fn project(nodes: Vec<Node>, fixtures: Vec<Fixture>) -> Project {
        Project {
            stage: Stage {
                width: 100.0,
                height: 100.0,
            },
            nodes,
            fixtures,
            ..Project::empty()
        }
    }

    #[test]
    fn universe_math_matches_lightnode() {
        // UPO 2, first universe 10: output 3 starts at 10 + 2*2 = 14. A 240 px strip spans 14 and 15.
        let p = project(
            vec![node("a", 2, 10, false)],
            vec![strip("s", "a", 3, 0, 240)],
        );
        let f = OutputFrame::new(&p);
        let unis: Vec<u16> = f.slots.iter().map(|s| s.universe).collect();
        assert_eq!(unis, vec![14, 15]);
        assert!(f.warnings.is_empty());
        assert_eq!(f.pixel_count(), 240);
    }

    #[test]
    fn pixels_past_the_output_are_cut_with_a_warning() {
        let p = project(
            vec![node("a", 1, 0, false)],
            vec![strip("s", "a", 1, 100, 100)],
        );
        let f = OutputFrame::new(&p);
        assert_eq!(f.pixel_count(), 70);
        assert_eq!(f.warnings.len(), 1);
    }

    #[test]
    fn unknown_node_is_a_warning_not_a_crash() {
        let p = project(vec![], vec![strip("s", "ghost", 1, 0, 10)]);
        let f = OutputFrame::new(&p);
        assert_eq!(f.pixel_count(), 0);
        assert_eq!(f.warnings.len(), 1);
    }

    #[test]
    fn render_writes_rgb_at_offsets_and_applies_gain() {
        let mut p = project(vec![node("a", 1, 0, false)], vec![strip("s", "a", 1, 2, 2)]);
        p.power.dither = false;
        let mut f = OutputFrame::new(&p);
        f.render(&solid([1.0, 0.5, 0.0]), 0.0, 0.5, None);
        let d = &f.slots[0].data;
        assert_eq!(&d[0..6], &[0; 6]); // pixels 0 and 1 are not mapped
        assert_eq!(&d[6..12], &[128, 64, 0, 128, 64, 0]);
    }

    #[test]
    fn white_balance_lowers_channels_on_the_wire_not_in_the_preview() {
        let mut p = project(vec![node("a", 1, 0, false)], vec![strip("s", "a", 1, 0, 2)]);
        p.power.dither = false;
        p.power.white_balance = [1.0, 0.8, 0.5];
        // The second strip has its own balance.
        let mut other = strip("t", "a", 1, 2, 1);
        other.white_balance = Some([0.5, 1.0, 1.0]);
        p.fixtures.push(other);
        let mut f = OutputFrame::new(&p);
        f.render(&solid([1.0, 1.0, 1.0]), 0.0, 1.0, None);
        let d = &f.slots[0].data;
        assert_eq!(&d[0..3], &[255, 204, 128]);
        assert_eq!(&d[6..9], &[128, 255, 255]);
        assert_eq!(&f.preview[0..3], &[255, 255, 255]);
        assert_eq!(&f.preview[6..9], &[255, 255, 255]);
    }

    #[test]
    fn zones_lie_over_the_scene_only_where_they_cover() {
        let mut p = project(vec![node("a", 1, 0, false)], vec![strip("s", "a", 1, 0, 1)]);
        p.power.dither = false;
        p.zones = vec![crate::model::Zone {
            id: "z".into(),
            name: "Z".into(),
            color: "#fff".into(),
            space: None,
            area: None,
            soft_edge: 0.0,
        }];
        p.fixtures[0].zone = Some("z".into());
        p.fixtures.push(strip("t", "a", 1, 1, 1));
        let mut f = OutputFrame::new(&p);
        f.render_layers(
            |_, _, _, _| [1.0, 0.0, 0.0],
            |_, covers, _, _, _| {
                assert_eq!(covers.len(), 1);
                [0.0, covers[0].amount, 0.0]
            },
            0.0,
            1.0,
            None,
        );
        assert_eq!(&f.slots[0].data[0..6], &[0, 255, 0, 255, 0, 0]);
    }

    #[test]
    fn white_balance_counts_in_the_power_estimate_and_is_clamped() {
        let mut p = project(vec![node("a", 1, 0, false)], vec![strip("s", "a", 1, 0, 1)]);
        p.power.white_balance = [2.0, f32::NAN, -1.0];
        p.power.idle_ma_per_led = 0.0;
        let mut f = OutputFrame::new(&p);
        f.render(&solid([1.0, 1.0, 1.0]), 0.0, 1.0, None);
        assert_eq!(&f.slots[0].data[0..3], &[255, 255, 0]);
        let full = {
            let mut q = p.clone();
            q.power.white_balance = [1.0; 3];
            let mut g = OutputFrame::new(&q);
            g.render(&solid([1.0, 1.0, 1.0]), 0.0, 1.0, None);
            g.node_amps[0]
        };
        assert!((f.node_amps[0] - full * 2.0 / 3.0).abs() < 1e-4);
    }

    #[test]
    fn a_strip_switched_off_stays_dark_and_out_of_the_power_count() {
        let mut p = project(
            vec![node("a", 1, 0, false)],
            vec![strip("on", "a", 1, 0, 1), strip("off", "a", 1, 1, 1)],
        );
        p.power.dither = false;
        let lit = {
            let mut f = OutputFrame::new(&p);
            f.render(&solid([1.0, 1.0, 1.0]), 0.0, 1.0, None);
            f.node_amps[0]
        };
        p.fixtures[1].off = true;
        let mut f = OutputFrame::new(&p);
        f.render(&solid([1.0, 1.0, 1.0]), 0.0, 1.0, None);
        assert_eq!(&f.slots[0].data[0..6], &[255, 255, 255, 0, 0, 0]);
        // Half the light, and only one LED's idle current.
        let idle = p.power.idle_ma_per_led / 1000.0;
        assert!((f.node_amps[0] - (lit - idle) / 2.0 - idle / 2.0).abs() < 1e-4);
        // The preview shows it dark too, but identify still finds it.
        assert_eq!(&f.preview[3..6], &[0, 0, 0]);
        f.render(&solid([1.0, 1.0, 1.0]), 0.0, 1.0, Some(&[false, true]));
        assert!(f.slots[0].data[3..6].iter().any(|&v| v > 0));
    }

    #[test]
    fn max_brightness_caps_one_strip() {
        let mut p = project(
            vec![node("a", 1, 0, false)],
            vec![strip("a", "a", 1, 0, 1), strip("b", "a", 1, 1, 1)],
        );
        p.power.dither = false;
        p.fixtures[1].max_brightness = Some(0.5);
        let mut f = OutputFrame::new(&p);
        f.render(&solid([1.0, 1.0, 1.0]), 0.0, 1.0, None);
        assert_eq!(&f.slots[0].data[0..6], &[255, 255, 255, 128, 128, 128]);
        // Out of range values are clamped.
        p.fixtures[1].max_brightness = Some(3.0);
        let mut f = OutputFrame::new(&p);
        f.render(&solid([1.0, 1.0, 1.0]), 0.0, 1.0, None);
        assert_eq!(&f.slots[0].data[3..6], &[255, 255, 255]);
    }

    #[test]
    fn a_scene_mutes_solos_and_fades_strips() {
        use crate::render::StripLook;
        let p = project(
            vec![node("a", 1, 0, false)],
            vec![
                strip("a", "a", 1, 0, 1),
                strip("b", "a", 1, 1, 1),
                strip("c", "a", 1, 2, 1),
            ],
        );
        let mut f = OutputFrame::new(&p);
        f.dither = false;
        let mut scene = solid([1.0, 1.0, 1.0]);
        let red = |f: &OutputFrame| [0, 3, 6].map(|i| f.slots[0].data[i]);
        scene.strips = vec![
            StripLook {
                opacity: 0.5,
                ..StripLook::new("a")
            },
            StripLook {
                mute: true,
                ..StripLook::new("b")
            },
        ];
        f.render(&scene, 0.0, 1.0, None);
        assert_eq!(red(&f), [128, 0, 255]);
        // A solo strip: only solo strips light, each with its own opacity.
        scene.strips.push(StripLook {
            solo: true,
            ..StripLook::new("a")
        });
        scene.strips.remove(0);
        f.render(&scene, 0.0, 1.0, None);
        assert_eq!(red(&f), [255, 0, 0]);
        // Mute wins over solo.
        scene.strips[0].solo = true;
        f.render(&scene, 0.0, 1.0, None);
        assert_eq!(red(&f), [255, 0, 0]);
        // Read from a file: the strip is found by its id.
        let back: Scene = serde_json::from_str(&serde_json::to_string(&scene).unwrap()).unwrap();
        assert_eq!(back, scene);
        f.render(&back, 0.0, 1.0, None);
        assert_eq!(red(&f), [255, 0, 0]);
        assert!(!serde_json::to_string(&solid([1.0; 3]))
            .unwrap()
            .contains("strips"));
    }

    #[test]
    fn dithering_spreads_levels_over_pixels_and_never_flickers() {
        let p = project(
            vec![node("a", 1, 0, false)],
            vec![strip("s", "a", 1, 0, 160)],
        );
        let mut f = OutputFrame::new(&p);
        // 0.25 of one 8-bit step: without dithering every pixel would be 0.
        let level = 0.25 / 255.0;
        f.render(&solid([level, 0.0, 0.0]), 0.0, 1.0, None);
        let first: Vec<u8> = (0..160).map(|i| f.slots[0].data[i * 3]).collect();
        assert_eq!(first.iter().map(|&v| v as u32).sum::<u32>(), 40);
        assert!(first.iter().all(|&v| v <= 1));
        // Every fourth pixel: evenly spread, not in clumps.
        let lit: Vec<usize> = (0..16).filter(|&i| first[i] == 1).collect();
        assert_eq!(lit.len(), 4);
        assert!(lit.windows(2).all(|w| w[1] - w[0] == 4), "{lit:?}");
        // A steady scene sends the very same bytes every frame.
        for _ in 0..50 {
            f.render(&solid([level, 0.0, 0.0]), 0.0, 1.0, None);
            let now: Vec<u8> = (0..160).map(|i| f.slots[0].data[i * 3]).collect();
            assert_eq!(now, first);
        }
        // Higher up, pixels differ by at most one step and keep the average.
        f.render(&solid([40.6 / 255.0, 0.0, 0.0]), 0.0, 1.0, None);
        let v: Vec<u8> = (0..160).map(|i| f.slots[0].data[i * 3]).collect();
        assert!(v.iter().all(|&x| x == 40 || x == 41));
        let avg = v.iter().map(|&x| x as f32).sum::<f32>() / 160.0;
        assert!((avg - 40.6).abs() < 0.05, "{avg}");
        // A dim warm white shows as one tint: pixels are either colour A or a step brighter
        // colour B, never a mix like orange next to white.
        f.render(
            &solid([3.6 / 255.0, 1.8 / 255.0, 0.45 / 255.0]),
            0.0,
            1.0,
            None,
        );
        let mut tints: Vec<[u8; 3]> = (0..160)
            .map(|i| [0, 1, 2].map(|k| f.slots[0].data[i * 3 + k]))
            .collect();
        tints.sort();
        tints.dedup();
        assert_eq!(tints.len(), 2, "{tints:?}");
        assert!((0..3).all(|k| tints[0][k] <= tints[1][k]), "{tints:?}");
        assert_eq!(tints[0][0], 3);
        assert_eq!(tints[1][0], 4);
        // Full and black stay exact.
        f.render(&solid([1.0, 0.0, 0.0]), 0.0, 1.0, None);
        assert_eq!(&f.slots[0].data[0..3], &[255, 0, 0]);
        let mut p2 = p.clone();
        p2.power.dither = false;
        let mut f = OutputFrame::new(&p2);
        f.render(&solid([level, 0.0, 0.0]), 0.0, 1.0, None);
        assert_eq!(f.slots[0].data[0], 0);
    }

    #[test]
    fn power_limit_dims_only_the_node_over_its_supply() {
        let mut a = node("a", 1, 0, false);
        a.max_amps = Some(1.2); // 20 mA per channel: 60 channel-units
        let mut b = node("b", 1, 0, false);
        b.ip = "127.0.0.2".parse().unwrap();
        let p = project(
            vec![a, b],
            vec![strip("s1", "a", 1, 0, 100), strip("s2", "b", 1, 0, 100)],
        );
        let mut f = OutputFrame::new(&p);
        f.render(&solid([1.0, 1.0, 1.0]), 0.0, 1.0, None);
        assert!(f.node_limited[0] && !f.node_limited[1]);
        assert!((f.node_amps[0] - 1.2).abs() < 0.01, "{}", f.node_amps[0]);
        // 100 LEDs at full white (6 A) plus 1 mA idle each.
        assert!((f.node_amps[1] - 6.1).abs() < 0.01);
        assert!(f.slots[0].data[0] < 60 && f.slots[1].data[0] == 255);
    }

    #[test]
    fn idle_current_counts_in_the_draw_and_the_limit() {
        let mut a = node("a", 1, 0, false);
        // 100 LEDs at 1 mA idle: 0.1 A of a 0.7 A supply, 0.6 A (30 channel-units) left for light.
        a.max_amps = Some(0.7);
        let p = project(vec![a], vec![strip("s", "a", 1, 0, 100)]);
        let mut f = OutputFrame::new(&p);
        f.render(&solid([0.0; 3]), 0.0, 1.0, None);
        assert!((f.node_amps[0] - 0.1).abs() < 1e-4, "{}", f.node_amps[0]);
        assert!(!f.node_limited[0]);
        f.render(&solid([1.0, 0.0, 0.0]), 0.0, 1.0, None);
        assert!(f.node_limited[0]);
        assert!((f.node_amps[0] - 0.7).abs() < 0.01, "{}", f.node_amps[0]);
        // 30 of 100 units: red at 0.3.
        let red = *f.slots[0].data[0..3].iter().max().unwrap();
        assert!((76..=77).contains(&red), "{red}");
        // A supply smaller than the idle draw leaves the LEDs dark.
        let mut q = p.clone();
        q.nodes[0].max_amps = Some(0.05);
        let mut g = OutputFrame::new(&q);
        g.render(&solid([1.0; 3]), 0.0, 1.0, None);
        assert!(g.slots[0].data.iter().all(|&v| v == 0));
    }

    #[test]
    fn zoned_layers_reach_only_their_zone() {
        let mut a = strip("s1", "a", 1, 0, 1);
        a.zone = Some("ceiling".into());
        let b = strip("s2", "a", 1, 1, 1);
        let mut p = project(vec![node("a", 1, 0, false)], vec![a, b]);
        p.zones.push(crate::model::Zone {
            id: "ceiling".into(),
            name: "Ceiling".into(),
            color: "#fff".into(),
            space: None,
            area: None,
            soft_edge: 0.0,
        });
        let mut scene = solid([0.0, 0.0, 1.0]);
        scene.layers.push(crate::render::Layer {
            generator: crate::render::Generator::Solid {
                color: [1.0, 0.0, 0.0],
            },
            zones: vec!["ceiling".into()],
            ..Default::default()
        });
        let mut f = OutputFrame::new(&p);
        f.render(&scene, 0.0, 1.0, None);
        assert_eq!(&f.slots[0].data[0..6], &[255, 0, 0, 0, 0, 255]);
    }

    #[test]
    fn identify_marks_one_fixture_and_the_rest_keeps_playing() {
        let mut p = project(
            vec![node("a", 1, 0, false)],
            vec![strip("s1", "a", 1, 0, 2), strip("s2", "a", 1, 2, 2)],
        );
        p.power.dither = false;
        let mut f = OutputFrame::new(&p);
        f.render(&solid([1.0, 0.0, 0.0]), 0.0, 0.1, Some(&[false, true]));
        // s1 keeps the scene at its brightness (0.1 of red);
        // s2: pixel 0 green (the data end), pixel 1 on its way to white.
        assert_eq!(&f.slots[0].data[0..9], &[26, 0, 0, 26, 0, 0, 0, 128, 0]);
        let p1 = &f.slots[0].data[9..12];
        assert_eq!(p1[1], 128);
        assert!(p1[0] > 0 && p1[0] < 128 && p1[0] == p1[2], "{p1:?}");
    }

    #[test]
    fn a_test_line_lights_the_leds_under_it() {
        // 5 LEDs from x = 0 to 100, one every 25 cm, and a line across the middle one.
        let mut p = project(vec![node("a", 1, 0, false)], vec![strip("s", "a", 1, 0, 5)]);
        p.fixtures[0].points = vec![[0.0, 10.0], [100.0, 10.0]];
        p.power.dither = false;
        let mut f = OutputFrame::new(&p);
        let lit = |f: &OutputFrame| -> Vec<[u8; 3]> {
            f.slots[0].data[..15]
                .chunks(3)
                .map(|c| [c[0], c[1], c[2]])
                .collect()
        };
        let (red, white) = ([255, 0, 0], [128, 128, 128]);
        let mut line = TestLine {
            from: [50.0, 0.0],
            to: [50.0, 20.0],
            width: 5.0,
            others_off: false,
        };
        f.light_line(Some(line));
        f.render(&solid([1.0, 0.0, 0.0]), 0.0, 1.0, None);
        assert_eq!(lit(&f), [red, red, white, red, red]);
        // A wider line reaches the neighbours; the rest can go dark.
        line.width = 60.0;
        line.others_off = true;
        f.light_line(Some(line));
        f.render(&solid([1.0, 0.0, 0.0]), 0.0, 1.0, None);
        assert_eq!(lit(&f), [[0; 3], white, white, white, [0; 3]]);
        // It ends where it was drawn to: this one stops short of the strip.
        line.width = 5.0;
        line.to = [50.0, 5.0];
        f.light_line(Some(line));
        f.render(&solid([1.0, 0.0, 0.0]), 0.0, 1.0, None);
        assert_eq!(lit(&f), [[0; 3]; 5]);
        f.light_line(None);
        f.render(&solid([1.0, 0.0, 0.0]), 0.0, 1.0, None);
        assert_eq!(lit(&f), [red; 5]);
    }

    #[test]
    fn lit_output_sends_its_unwired_universes_too() {
        // Node with 2 universes per output; one 10 px strip on output 1, nothing on output 2.
        let p = project(
            vec![node("a", 2, 0, false)],
            vec![strip("s", "a", 1, 0, 10)],
        );
        let mut f = OutputFrame::new(&p);
        f.light_output(Some(("a", 2)));
        f.render(&solid([1.0, 0.0, 0.0]), 0.0, 1.0, Some(&[false]));
        let lit = f.lit.as_ref().unwrap();
        let unis: Vec<u16> = lit.extra.iter().map(|s| s.universe).collect();
        assert_eq!(unis, vec![2, 3]);
        let v = (LIT_LEVEL * 255.0 + 0.5) as u8;
        assert!(lit.extra.iter().all(|s| s.data.iter().all(|b| *b == v)));
        // The strip on output 1 keeps showing the scene while output 2 is lit.
        assert_eq!(&f.slots[0].data[0..6], &[255, 0, 0, 255, 0, 0]);
    }

    #[test]
    fn lit_output_fills_unwired_pixels_and_clears_after() {
        let p = project(vec![node("a", 1, 0, false)], vec![strip("s", "a", 1, 0, 2)]);
        let mut f = OutputFrame::new(&p);
        f.light_output(Some(("a", 1)));
        f.render(&solid([1.0, 0.0, 0.0]), 0.0, 1.0, Some(&[true]));
        let v = (LIT_LEVEL * 255.0 + 0.5) as u8;
        // Wired pixel 0 shows the green data end; the unwired rest of the universe is white.
        assert_eq!(&f.slots[0].data[0..3], &[0, 128, 0]);
        assert!(f.slots[0].data[6..].iter().all(|b| *b == v));
        assert!(f.lit.as_ref().unwrap().extra.is_empty());
        // Stop: the unwired bytes go dark at once, and normal rendering carries on.
        f.light_output(None);
        f.render(&solid([1.0, 0.0, 0.0]), 0.0, 1.0, None);
        assert_eq!(&f.slots[0].data[0..6], &[255, 0, 0, 255, 0, 0]);
        assert!(f.slots[0].data[6..].iter().all(|b| *b == 0));
    }

    #[test]
    fn lit_output_respects_the_power_limit() {
        let mut n = node("a", 1, 0, false);
        // 170 px * 3 channels * 0.3 = 153 units at 20 mA would be 3.06 A; allow half.
        n.max_amps = Some(1.53);
        let p = project(vec![n], vec![]);
        let mut f = OutputFrame::new(&p);
        f.light_output(Some(("a", 1)));
        f.render(&solid([0.0; 3]), 0.0, 1.0, Some(&[]));
        let v = f.lit.as_ref().unwrap().extra[0].data[0];
        assert!(v < (LIT_LEVEL * 255.0) as u8 / 2 + 2, "{v}");
        assert!(f.node_limited[0]);
    }

    #[test]
    fn lit_output_unknown_node_or_output_is_ignored() {
        let p = project(vec![node("a", 1, 0, false)], vec![]);
        let mut f = OutputFrame::new(&p);
        f.light_output(Some(("ghost", 1)));
        assert!(f.lit.is_none());
        f.light_output(Some(("a", 9)));
        assert!(f.lit.is_none());
    }

    #[test]
    fn identify_head_fades_from_green_to_white() {
        assert_eq!(identify_color(0), [0.0, 0.5, 0.0]);
        assert_eq!(identify_color(5), IDENTIFY_COLOR);
        assert_eq!(identify_color(40), IDENTIFY_COLOR);
        let c = identify_color(2);
        assert!(c[0] > 0.0 && c[0] < 0.5);
    }

    #[test]
    fn color_order_reorders_bytes() {
        let mut fx = strip("s", "a", 1, 0, 1);
        fx.color_order = crate::model::ColorOrder::Grb;
        let p = project(vec![node("a", 1, 0, false)], vec![fx]);
        let mut f = OutputFrame::new(&p);
        f.render(&solid([1.0, 0.0, 0.0]), 0.0, 1.0, None);
        assert_eq!(&f.slots[0].data[0..3], &[0, 255, 0]);
    }

    #[test]
    fn overlapping_strips_are_warned() {
        let p = project(
            vec![node("a", 2, 0, false)],
            vec![
                strip("s1", "a", 1, 0, 100),
                strip("s2", "a", 1, 90, 50),
                strip("s3", "a", 2, 0, 100),
            ],
        );
        let f = OutputFrame::new(&p);
        assert_eq!(
            f.warnings,
            vec!["s1 and s2 overlap on a output 1 (pixels 90 to 99)".to_string()]
        );
    }

    #[test]
    fn slots_are_grouped_per_node() {
        let p = project(
            vec![node("a", 1, 0, false), node("b", 1, 0, true)],
            vec![
                strip("s1", "b", 2, 0, 10),
                strip("s2", "a", 1, 0, 10),
                strip("s3", "b", 1, 0, 10),
            ],
        );
        let f = OutputFrame::new(&p);
        assert_eq!(f.nodes[0].slots, 0..1);
        assert_eq!(f.nodes[1].slots, 1..3);
        assert_eq!(f.slots[1].universe, 0);
        assert_eq!(f.slots[2].universe, 1);
    }
}
