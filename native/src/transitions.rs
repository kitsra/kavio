//! Visual primitives, deliberately independent of transition names and timing.
//! The shared TypeScript evaluator owns all transition recipes.
use super::{sample, worker_count, Layer, Pixels, State, PARALLEL_TRANSFORM_PIXELS};
use serde::Deserialize;
use std::thread;

/// Explicit numeric discriminants are shared with the Metal helper and shader.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
#[repr(u32)]
pub enum Blend {
    #[default]
    Normal = 0,
    Multiply = 1,
    Screen = 2,
    Overlay = 3,
    Darken = 4,
    Lighten = 5,
    Difference = 6,
    Exclusion = 7,
    HardLight = 8,
}

impl Blend {
    #[inline]
    fn channel(self, back: f32, src: f32) -> f32 {
        match self {
            Self::Normal => src,
            Self::Multiply => back * src / 255.0,
            Self::Screen => back + src - back * src / 255.0,
            Self::Darken => back.min(src),
            Self::Lighten => back.max(src),
            Self::Difference => (back - src).abs(),
            Self::Exclusion => back + src - 2.0 * back * src / 255.0,
            Self::Overlay | Self::HardLight => {
                let pivot = if self == Self::Overlay { back } else { src };
                if pivot <= 127.5 {
                    2.0 * back * src / 255.0
                } else {
                    255.0 - 2.0 * (255.0 - back) * (255.0 - src) / 255.0
                }
            }
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Effects {
    #[serde(default)]
    pub blend: Blend,
    pub reveal: Option<Inset>,
    pub reveal_shape: Option<Shape>,
    pub reveal_pattern: Option<Pattern>,
    pub transform: Option<Transform>,
    pub blur: Option<f32>,
    pub grayscale: Option<f32>,
    pub wash: Option<Wash>,
    pub brightness: Option<f32>,
    pub contrast: Option<f32>,
    pub saturate: Option<f32>,
    pub tint: Option<[u8; 4]>,
    pub mask: Option<Mask>,
}
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Inset {
    top: f32,
    right: f32,
    bottom: f32,
    left: f32,
}
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Shape {
    shape: String,
    progress: f32,
}
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Pattern {
    kind: String,
    progress: f32,
    direction: String,
    rows: usize,
    columns: usize,
    #[serde(default)]
    corner: Option<String>,
}
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Transform {
    rotate_x: f32,
    rotate_y: f32,
    skew_x: f32,
    skew_y: f32,
    scale_x: f32,
    scale_y: f32,
}
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Wash {
    color: [u8; 4],
    opacity: f32,
}

impl Wash {
    /// Stable straight-alpha descriptor for the sibling Metal helper.
    pub(crate) fn metal_descriptor(&self) -> ([u8; 4], f32) {
        (self.color, self.opacity)
    }
}
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Mask {
    shape: String,
    opacity: f32,
    invert: bool,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    direction: Option<String>,
    #[serde(default)]
    edge: Option<u8>,
    #[serde(default)]
    period: Option<u16>,
    #[serde(default)]
    offset: Option<u16>,
}

/// A predecoded one-byte local-layer matte. It is intentionally separate from
/// the serialized effect so asset bytes are never read in the frame loop.
pub(crate) struct MaskCoverage {
    pub(crate) pixels: Vec<u8>,
    pub(crate) width: usize,
    pub(crate) height: usize,
}

impl Effects {
    pub fn validate(&self) -> bool {
        let unit = |v: f32| v.is_finite() && (0.0..=1.0).contains(&v);
        self.blur
            .is_none_or(|v| v.is_finite() && (0.0..=48.0).contains(&v))
            && self
                .grayscale
                .is_none_or(|v| v.is_finite() && (0.0..=1.0).contains(&v))
            && self.wash.as_ref().is_none_or(|v| unit(v.opacity))
            && self
                .brightness
                .is_none_or(|v| v.is_finite() && (0.0..=4.0).contains(&v))
            && self
                .contrast
                .is_none_or(|v| v.is_finite() && (0.0..=4.0).contains(&v))
            && self
                .saturate
                .is_none_or(|v| v.is_finite() && (0.0..=4.0).contains(&v))
            && self.reveal.as_ref().is_none_or(|v| {
                [v.top, v.right, v.bottom, v.left]
                    .iter()
                    .all(|v| v.is_finite() && (0.0..=100.0).contains(v))
            })
            && self.reveal_shape.as_ref().is_none_or(|v| {
                unit(v.progress) && ["circle", "diamond"].contains(&v.shape.as_str())
            })
            && self.reveal_pattern.as_ref().is_none_or(|v| {
                unit(v.progress)
                    && ["clock", "bars", "grid", "tiles", "diagonal"].contains(&v.kind.as_str())
                    && ["up", "down", "left", "right"].contains(&v.direction.as_str())
                    && (1..=32).contains(&v.rows)
                    && (1..=32).contains(&v.columns)
                    && (v.kind == "diagonal"
                        || v.corner.is_none()
                        || ["top-left", "top-right", "bottom-left", "bottom-right"]
                            .contains(&v.corner.as_deref().unwrap_or_default()))
            })
            && self.mask.as_ref().is_none_or(|v| v.valid() && unit(v.opacity))
            && self.transform.as_ref().is_none_or(|v| {
                [
                    v.rotate_x, v.rotate_y, v.skew_x, v.skew_y, v.scale_x, v.scale_y,
                ]
                .iter()
                .all(|v| v.is_finite() && v.abs() <= 10000.0)
            })
    }

    /// Stable protocol-7 descriptor for the GPU's hard-edged geometric
    /// clipping. Parameter slots are `[progress, direction/corner, rows,
    /// columns]` for patterns. A non-replacing pattern combined with an inset
    /// or shape remains CPU-only because this compact record represents one
    /// clip operation, not two composed clip operations.
    pub(crate) fn metal_reveal_descriptor(&self) -> Option<(u32, [f32; 4])> {
        if let Some(pattern) = &self.reveal_pattern {
            let direction = match pattern.direction.as_str() {
                "left" => 0.0,
                "up" => 1.0,
                "down" => 2.0,
                "right" => 3.0,
                _ => return None,
            };
            return match pattern.kind.as_str() {
                "diagonal" => {
                    let corner = match pattern.corner.as_deref().unwrap_or("top-left") {
                        "top-left" => 0.0,
                        "top-right" => 1.0,
                        "bottom-left" => 2.0,
                        "bottom-right" => 3.0,
                        _ => return None,
                    };
                    Some((4, [pattern.progress, corner, 0.0, 0.0]))
                }
                "clock" => Some((5, [pattern.progress, direction, 0.0, 0.0])),
                "bars" | "grid" | "tiles" => {
                    if self.reveal.is_some() || self.reveal_shape.is_some() {
                        return None;
                    }
                    let mode = if pattern.kind == "bars" {
                        6
                    } else if pattern.kind == "grid" {
                        7
                    } else {
                        8
                    };
                    Some((
                        mode,
                        [
                            pattern.progress,
                            direction,
                            pattern.rows as f32,
                            pattern.columns as f32,
                        ],
                    ))
                }
                _ => None,
            };
        }
        if let Some(shape) = &self.reveal_shape {
            return match shape.shape.as_str() {
                "circle" => Some((2, [shape.progress, 0.0, 0.0, 0.0])),
                "diamond" => Some((3, [shape.progress, 0.0, 0.0, 0.0])),
                _ => None,
            };
        }
        if let Some(inset) = &self.reveal {
            return Some((1, [inset.top, inset.right, inset.bottom, inset.left]));
        }
        Some((0, [0.0; 4]))
    }

    fn visible(&self, u: f32, v: f32, w: f32, h: f32) -> bool {
        let replaces_clip = self
            .reveal_pattern
            .as_ref()
            .is_some_and(|r| r.kind == "clock" || r.kind == "diagonal");
        if !replaces_clip {
            // CSS gives shape clips precedence over insets. Clock masks replace
            // either clip; tiled masks combine with the selected clip.
            if let Some(r) = &self.reveal_shape {
                let (x, y) = (u - w / 2.0, v - h / 2.0);
                let inside = if r.shape == "circle" {
                    x * x + y * y <= (r.progress * 0.75).powi(2) * (w * w + h * h) / 2.0
                } else {
                    x.abs() / w + y.abs() / h <= r.progress
                };
                if !inside {
                    return false;
                }
            } else if let Some(r) = &self.reveal {
                if u < w * r.left / 100.0
                    || u >= w * (1.0 - r.right / 100.0)
                    || v < h * r.top / 100.0
                    || v >= h * (1.0 - r.bottom / 100.0)
                {
                    return false;
                }
            }
        }
        if let Some(r) = &self.reveal_pattern {
            if r.progress <= 0.0 {
                return false;
            }
            if r.progress >= 1.0 {
                return true;
            }
            if u < 0.0 || v < 0.0 || u >= w || v >= h {
                return false;
            }
            if r.kind == "clock" {
                // Match the browser's polygon, including its corner approximation.
                let steps = ((r.progress * 24.0).ceil() as usize).max(2);
                let sign = if r.direction == "left" || r.direction == "up" {
                    -1.0
                } else {
                    1.0
                };
                let (px, py) = (u / w - 0.5, v / h - 0.5);
                let mut previous = (0.0, 0.0);
                let mut inside = false;
                for i in 0..=steps + 1 {
                    let next = if i > steps {
                        (0.0, 0.0)
                    } else {
                        let a = (-90.0 + sign * r.progress * 360.0 * i as f32 / steps as f32)
                            .to_radians();
                        let (s, c) = a.sin_cos();
                        let scale = 0.5 / c.abs().max(s.abs());
                        (c * scale, s * scale)
                    };
                    if (previous.1 > py) != (next.1 > py)
                        && px
                            < (next.0 - previous.0) * (py - previous.1) / (next.1 - previous.1)
                                + previous.0
                    {
                        inside = !inside;
                    }
                    previous = next;
                }
                return inside;
            }
            if r.kind == "diagonal" {
                let (mut x, mut y) = (u / w, v / h);
                match r.corner.as_deref().unwrap_or("top-left") {
                    "top-right" => x = 1.0 - x,
                    "bottom-left" => y = 1.0 - y,
                    "bottom-right" => {
                        x = 1.0 - x;
                        y = 1.0 - y;
                    }
                    _ => {}
                }
                return x + y <= r.progress * 2.0;
            }
            let (x, y) = (u / w * r.columns as f32, v / h * r.rows as f32);
            let (col, row) = (x.floor() as usize, y.floor() as usize);
            let total = r.rows * r.columns;
            let order = if r.kind == "tiles" {
                let (cy, cx) = ((r.rows - 1) as f32 / 2.0, (r.columns - 1) as f32 / 2.0);
                (((row as f32 - cy).hypot(col as f32 - cx) / {
                    let d = cy.hypot(cx);
                    if d == 0.0 {
                        1.0
                    } else {
                        d
                    }
                }) * (total - 1) as f32)
                    .round() as usize
            } else {
                match r.direction.as_str() {
                    "left" => row * r.columns + r.columns - 1 - col,
                    "up" => col * r.rows + r.rows - 1 - row,
                    "down" => col * r.rows + row,
                    _ => row * r.columns + col,
                }
            };
            let delay = if total <= 1 || r.kind == "bars" {
                0.0
            } else {
                order as f32 / (total - 1) as f32 * if r.kind == "tiles" { 0.55 } else { 0.75 }
            };
            let p = ((r.progress - delay) / (1.0 - delay)).clamp(0.0, 1.0);
            let (x, y) = (x.fract(), y.fract());
            return if r.kind == "tiles" {
                (x - 0.5).abs() <= p / 2.0 && (y - 0.5).abs() <= p / 2.0
            } else {
                match r.direction.as_str() {
                    "left" => x >= 1.0 - p,
                    "up" => y >= 1.0 - p,
                    "down" => y < p,
                    _ => x < p,
                }
            };
        }
        true
    }
}

impl Mask {
    /// Stable wire descriptor for the sibling Metal helper. Zero is reserved
    /// for no mask; callers only use this after Effects validation.
    pub(crate) fn metal_descriptor(&self) -> Option<(u32, f32)> {
        if !self.valid() {
            return None;
        }
        let (mode, edge, direction, period, offset) = match self.shape.as_str() {
            "rect" => (1, 0, 0, 0, 0),
            "circle" => (2, 0, 0, 0, 0),
            "diamond" => (3, 0, 0, 0, 0),
            "linearGradient" => (4, self.edge? as u32, self.direction_code()? as u32, 0, 0),
            "radialGradient" => (5, self.edge? as u32, 0, 0, 0),
            "scanlines" => (6, 0, 0, self.period? as u32 - 1, self.offset? as u32),
            "asset" => (7, 0, 0, 0, 0),
            _ => return None,
        };
        Some((
            mode
                | (edge << 3)
                | (direction << 9)
                | (period << 11)
                | (offset << 19)
                // Asset coverage is inverted while retained pixels are
                // prepared, so CPU and Metal sample identical bytes.
                | if self.invert && self.shape != "asset" { 0x8000_0000 } else { 0 },
            self.opacity,
        ))
    }
    fn valid(&self) -> bool {
        match self.shape.as_str() {
            "rect" | "circle" | "diamond" => {
                self.path.is_none() && self.mode.is_none()
                    && self.direction.is_none() && self.edge.is_none() && self.period.is_none() && self.offset.is_none()
            }
            "linearGradient" => {
                self.path.is_none() && self.mode.is_none()
                    && self.direction_code().is_some()
                    && self.edge.is_some_and(|edge| edge <= 49)
                    && self.period.is_none()
                    && self.offset.is_none()
            }
            "radialGradient" => {
                self.path.is_none() && self.mode.is_none()
                    && self.direction.is_none()
                    && self.edge.is_some_and(|edge| edge <= 49)
                    && self.period.is_none()
                    && self.offset.is_none()
            }
            "scanlines" => {
                self.path.is_none() && self.mode.is_none()
                    && self.direction.is_none()
                    && self.edge.is_none()
                    && self.period.is_some_and(|period| (2..=256).contains(&period))
                    && self.offset.zip(self.period).is_some_and(|(offset, period)| offset < period)
            }
            "asset" => {
                self.path.as_deref().is_some_and(|path| std::path::Path::new(path).is_absolute())
                    && matches!(self.mode.as_deref(), Some("alpha" | "luminance"))
                    && self.direction.is_none()
                    && self.edge.is_none()
                    && self.period.is_none()
                    && self.offset.is_none()
            }
            _ => false,
        }
    }
    pub(crate) fn asset_source(&self) -> Option<(&str, &str, bool)> {
        (self.shape == "asset")
            .then(|| self.path.as_deref().zip(self.mode.as_deref()).map(|(path, mode)| (path, mode, self.invert)))
            .flatten()
    }
    fn direction_code(&self) -> Option<u8> {
        match self.direction.as_deref()? {
            "up" => Some(0),
            "down" => Some(1),
            "left" => Some(2),
            "right" => Some(3),
            _ => None,
        }
    }
    // This deliberately follows the browser's CSS mask images, rather than a
    // semantic approximation. A CSS circle radial gradient defaults to the
    // farthest corner, has an opaque 50% stop, then fades to transparent by
    // 50.5%; its opaque half therefore has one quarter of that diagonal.
    // The existing diamond conic gradient is alternating diagonal quadrants.
    #[cfg(test)]
    fn coverage(&self, u: f32, v: f32, w: f32, h: f32) -> f32 {
        self.coverage_with_retained(u, v, w, h, None)
    }
    fn coverage_with_retained(
        &self,
        u: f32,
        v: f32,
        w: f32,
        h: f32,
        retained: Option<&MaskCoverage>,
    ) -> f32 {
        if u < 0.0 || v < 0.0 || u >= w || v >= h {
            return 0.0;
        }
        let x = u / w - 0.5;
        let y = v / h - 0.5;
        let coverage = match self.shape.as_str() {
            "rect" => 1.0,
            "circle" => {
                let distance = ((x * w).powi(2) + (y * h).powi(2)).sqrt();
                let diagonal = (w * w + h * h).sqrt();
                let inner = diagonal * 0.25;
                let outer = diagonal * 0.2525;
                ((outer - distance) / (outer - inner)).clamp(0.0, 1.0)
            }
            "diamond" => {
                // CSS conic-gradient starts at 12 o'clock and advances
                // clockwise. `from 45deg` leaves the lower-right and
                // upper-left quadrants opaque.
                if (x >= 0.0 && y >= 0.0) || (x < 0.0 && y < 0.0) {
                    1.0
                } else {
                    0.0
                }
            }
            "linearGradient" => {
                let edge = self.edge.expect("validated mask edge") as f32 / 100.0;
                let position = match self.direction_code().expect("validated mask direction") {
                    0 => 1.0 - v / h,
                    1 => v / h,
                    2 => 1.0 - u / w,
                    _ => u / w,
                };
                gradient_coverage(position, edge, false)
            }
            "radialGradient" => {
                let x = u / w - 0.5;
                let y = v / h - 0.5;
                let distance = ((x * w).powi(2) + (y * h).powi(2)).sqrt();
                let farthest_corner = (w * w + h * h).sqrt() * 0.5;
                gradient_coverage(
                    distance / farthest_corner,
                    self.edge.expect("validated mask edge") as f32 / 100.0,
                    true,
                )
            }
            "scanlines" => {
                let period = self.period.expect("validated mask period") as i32;
                let offset = self.offset.expect("validated mask offset") as i32;
                // CSS mask-position moves the full-height image first. The
                // repeating image then evaluates its own scanline period.
                // Transforming a rasterized CSS mask interpolates between
                // pixel centers. Keep hard stripes on integral translations.
                let y = (v - 0.5).clamp(0.0, h - 1.0);
                let row = y.floor() as i32;
                let image_y = (row - offset).rem_euclid(h as i32);
                let stripe = |index: i32| if index % period < period / 2 { 1.0 } else { 0.0 };
                let top = stripe(image_y);
                let fraction = y.fract();
                if fraction == 0.0 {
                    top
                } else {
                    let bottom = stripe((image_y + 1) % h as i32);
                    top + (bottom - top) * fraction
                }
            }
            "asset" => retained.map_or(0.0, |mask| mask.sample(u, v, w, h)),
            _ => 0.0,
        };
        // Asset inversion is already baked into its retained coverage during
        // preparation, which keeps the CPU and GPU samples identical.
        let coverage = if self.invert && self.shape != "asset" {
            1.0 - coverage
        } else {
            coverage
        };
        coverage * self.opacity
    }
}

impl MaskCoverage {
    fn sample(&self, u: f32, v: f32, layer_width: f32, layer_height: f32) -> f32 {
        if self.width == 0 || self.height == 0 || !u.is_finite() || !v.is_finite() {
            return 0.0;
        }
        let x = (u / layer_width * self.width as f32 - 0.5).clamp(0.0, (self.width - 1) as f32);
        let y = (v / layer_height * self.height as f32 - 0.5).clamp(0.0, (self.height - 1) as f32);
        let (x0, y0) = (x.floor() as usize, y.floor() as usize);
        let (fx, fy) = (x.fract(), y.fract());
        let x1 = (x0 + 1).min(self.width - 1);
        let y1 = (y0 + 1).min(self.height - 1);
        let pixel = |x, y| self.pixels[y * self.width + x] as f32 / 255.0;
        pixel(x0, y0) * (1.0 - fx) * (1.0 - fy)
            + pixel(x1, y0) * fx * (1.0 - fy)
            + pixel(x0, y1) * (1.0 - fx) * fy
            + pixel(x1, y1) * fx * fy
    }
}

fn gradient_coverage(position: f32, edge: f32, radial: bool) -> f32 {
    let low = 0.5 - edge;
    let high = 0.5 + edge;
    if edge == 0.0 {
        let visible = if radial { position <= 0.5 } else { position >= 0.5 };
        return if visible { 1.0 } else { 0.0 };
    }
    let value = ((position - low) / (high - low)).clamp(0.0, 1.0);
    if radial { 1.0 - value } else { value }
}

// A local plane under CSS perspective is a homography. Invert it once per
// layer/frame rather than reproducing perspective math for every output pixel.
pub(super) fn matrix(l: &Layer, s: &State, e: &Effects) -> [[f32; 3]; 3] {
    let project = |u: f32, v: f32| {
        let (sin, cos) = s.rotation.to_radians().sin_cos();
        let (u, v) = (
            u - l.anchor[0] * l.width as f32,
            v - l.anchor[1] * l.height as f32,
        );
        let (mut x, mut y, mut z) = (
            (u * cos - v * sin) * s.scale,
            (u * sin + v * cos) * s.scale,
            0.0,
        );
        if let Some(t) = &e.transform {
            x *= t.scale_x;
            y *= t.scale_y;
            y += x * t.skew_y.to_radians().tan();
            x += y * t.skew_x.to_radians().tan();
            let (a, b) = t.rotate_y.to_radians().sin_cos();
            z = -x * a;
            x *= b;
            let (a, b) = t.rotate_x.to_radians().sin_cos();
            let new_y = y * b - z * a;
            z = y * a + z * b;
            y = new_y;
        }
        let q = 1.0 - z / 1200.0;
        [x + s.x * q, y + s.y * q, q]
    };
    let o = project(0.0, 0.0);
    let x = project(1.0, 0.0);
    let y = project(0.0, 1.0);
    std::array::from_fn(|i| [x[i] - o[i], y[i] - o[i], o[i]])
}
pub(super) fn inverse(m: [[f32; 3]; 3]) -> Option<[[f32; 3]; 3]> {
    let mut out = [[0.0; 3]; 3];
    for (i, row) in out.iter_mut().enumerate() {
        for (j, v) in row.iter_mut().enumerate() {
            *v = m[(j + 1) % 3][(i + 1) % 3] * m[(j + 2) % 3][(i + 2) % 3]
                - m[(j + 1) % 3][(i + 2) % 3] * m[(j + 2) % 3][(i + 1) % 3];
        }
    }
    let det = m[0][0] * out[0][0] + m[0][1] * out[1][0] + m[0][2] * out[2][0];
    if !det.is_finite() || det.abs() < 1e-8 {
        return None;
    }
    for row in &mut out {
        for v in row {
            *v /= det;
        }
    }
    Some(out)
}

// Keep each horizontal accumulator in one worker. Changing the number of
// workers cannot change the order of the floating-point operations.
fn box_pass(src: &[[f32; 4]], dst: &mut [[f32; 4]], width: usize, radius: usize, workers: usize) {
    let denominator = (2 * radius + 1) as f32;
    let rows = |input: &[[f32; 4]], output: &mut [[f32; 4]]| {
        for (row, out) in input
            .chunks_exact(width)
            .zip(output.chunks_exact_mut(width))
        {
            let mut sum = [0.0; 4];
            for pixel in row.iter().take(radius) {
                for c in 0..4 {
                    sum[c] += pixel[c];
                }
            }
            for (x, pixel) in out.iter_mut().enumerate() {
                if let Some(right) = row.get(x + radius) {
                    for c in 0..4 {
                        sum[c] += right[c];
                    }
                }
                if x > radius {
                    for c in 0..4 {
                        sum[c] -= row[x - radius - 1][c];
                    }
                }
                *pixel = sum.map(|v| v / denominator);
            }
        }
    };
    if workers == 1 {
        return rows(src, dst);
    }
    let size = (src.len() / width).div_ceil(workers) * width;
    thread::scope(|scope| {
        for (input, output) in src.chunks(size).zip(dst.chunks_mut(size)) {
            scope.spawn(move || rows(input, output));
        }
    });
}

// Maintain a single row of column sums. Contiguous row reads avoid walking
// down the whole image at a stride of 16 * width bytes for each column.
fn vertical_pass(src: &[[f32; 4]], dst: &mut [[f32; 4]], width: usize, radius: usize) {
    let denominator = (2 * radius + 1) as f32;
    let mut sums = vec![[0.0; 4]; width];
    let mut rows = src.chunks_exact(width);
    for row in rows.by_ref().take(radius) {
        for (sum, p) in sums.iter_mut().zip(row) {
            for c in 0..4 {
                sum[c] += p[c];
            }
        }
    }
    for (y, out) in dst.chunks_exact_mut(width).enumerate() {
        if let Some(row) = rows.next() {
            for (sum, p) in sums.iter_mut().zip(row) {
                for c in 0..4 {
                    sum[c] += p[c];
                }
            }
        }
        if y > radius {
            let start = (y - radius - 1) * width;
            for (sum, p) in sums.iter_mut().zip(&src[start..start + width]) {
                for c in 0..4 {
                    sum[c] -= p[c];
                }
            }
        }
        for (pixel, sum) in out.iter_mut().zip(&sums) {
            *pixel = sum.map(|v| v / denominator);
        }
    }
}

/// Shared by the CPU sliding boxes and the Metal dispatch protocol.
pub(crate) fn blur_radii(sigma: f32) -> [usize; 3] {
    let ideal = (4.0 * sigma * sigma + 1.0).sqrt();
    let mut lower = ideal.floor() as usize;
    if lower % 2 == 0 {
        lower = lower.saturating_sub(1);
    }
    lower = lower.max(1);
    let count = ((12.0 * sigma * sigma - 3.0 * (lower * lower) as f32 - 12.0 * lower as f32 - 9.0)
        / (-4.0 * lower as f32 - 4.0))
        .round()
        .clamp(0.0, 3.0) as usize;
    std::array::from_fn(|pass| (if pass < count { lower } else { lower + 2 }) / 2)
}

// Three sliding box passes approximate a Gaussian in O(pixels), with transparent
// padding and premultiplied alpha. No dependency or per-pixel kernel allocations.
fn blurred(
    l: &Layer,
    surface: &Pixels,
    e: &Effects,
    allow_parallel: bool,
) -> (Vec<[f32; 4]>, usize, usize, usize) {
    let sigma = e.blur.unwrap_or(0.0);
    let pad = (sigma * 3.0).ceil() as usize;
    let (w, h) = (l.width + 2 * pad, l.height + 2 * pad);
    let mut data = vec![[0.0; 4]; w * h];
    for y in 0..l.height {
        for x in 0..l.width {
            let mut p = sample(surface, l.width, l.height, x as f32 + 0.5, y as f32 + 0.5);
            if let Some(wash) = &e.wash {
                wash_pixel(&mut p, wash);
            }
            let a = p[3] / 255.0;
            data[(y + pad) * w + x + pad] = [p[0] * a, p[1] * a, p[2] * a, p[3]];
        }
    }
    if sigma > 0.0 {
        let mut scratch = vec![[0.0; 4]; w * h];
        for radius in blur_radii(sigma) {
            let workers = if allow_parallel {
                worker_count(h, w, PARALLEL_TRANSFORM_PIXELS)
            } else {
                1
            };
            box_pass(&data, &mut scratch, w, radius, workers);
            vertical_pass(&scratch, &mut data, w, radius);
        }
    }
    for p in &mut data {
        if p[3] > 0.0 {
            let inv = 255.0 / p[3];
            for c in &mut p[..3] {
                *c *= inv;
            }
        }
    }
    (data, w, h, pad)
}
fn wash_pixel(p: &mut [f32; 4], wash: &Wash) {
    let a = wash.opacity * wash.color[3] as f32 / 255.0;
    let base = p[3] / 255.0 * (1.0 - a);
    let alpha = a + base;
    if alpha > 0.0 {
        for (c, v) in p[..3].iter_mut().enumerate() {
            *v = (wash.color[c] as f32 * a + *v * base) / alpha;
        }
    }
    p[3] = alpha * 255.0;
}

fn grayscale_pixel(p: &mut [f32; 4], amount: f32) {
    if amount <= 0.0 {
        return;
    }
    let luma = p[0] * 0.2126 + p[1] * 0.7152 + p[2] * 0.0722;
    for channel in &mut p[..3] {
        *channel = *channel * (1.0 - amount) + luma * amount;
    }
}

/// General layer color effects use a fixed CSS-inspired order after transition
/// filters. Tint multiplies channels toward its color by the tint alpha.
fn color_effects_pixel(p: &mut [f32; 4], e: &Effects) {
    if let Some(brightness) = e.brightness {
        for channel in &mut p[..3] {
            *channel *= brightness;
        }
    }
    if let Some(contrast) = e.contrast {
        for channel in &mut p[..3] {
            *channel = (*channel - 127.5) * contrast + 127.5;
        }
    }
    if let Some(saturate) = e.saturate {
        let luma = p[0] * 0.2126 + p[1] * 0.7152 + p[2] * 0.0722;
        for channel in &mut p[..3] {
            *channel = luma + (*channel - luma) * saturate;
        }
    }
    if let Some(tint) = e.tint {
        let amount = tint[3] as f32 / 255.0;
        for (index, channel) in p[..3].iter_mut().enumerate() {
            *channel *= 1.0 - amount + amount * tint[index] as f32 / 255.0;
        }
    }
}

pub fn draw(
    output: &mut [u8],
    width: usize,
    height: usize,
    l: &Layer,
    surface: &Pixels,
    s: &State,
    e: &Effects,
    retained_mask: Option<&MaskCoverage>,
) {
    draw_with_workers(output, width, height, l, surface, s, e, retained_mask, true);
}

fn draw_with_workers(
    output: &mut [u8],
    width: usize,
    height: usize,
    l: &Layer,
    surface: &Pixels,
    s: &State,
    e: &Effects,
    retained_mask: Option<&MaskCoverage>,
    allow_parallel: bool,
) {
    if s.opacity <= 0.0 {
        return;
    }
    if e.transform
        .as_ref()
        .is_some_and(|t| t.rotate_x.to_radians().cos() * t.rotate_y.to_radians().cos() < 0.0)
    {
        return;
    }
    let m = matrix(l, s, e);
    let Some(inv) = inverse(m) else {
        return;
    };
    let blurred = if e.blur.unwrap_or(0.0) > 0.01 {
        Some(blurred(l, surface, e, allow_parallel))
    } else {
        None
    };
    let pad = blurred.as_ref().map_or(0, |v| v.3) as f32;
    let corners = [
        (-pad, -pad),
        (l.width as f32 + pad, -pad),
        (-pad, l.height as f32 + pad),
        (l.width as f32 + pad, l.height as f32 + pad),
    ]
    .map(|(u, v)| {
        let q = m[2][0] * u + m[2][1] * v + m[2][2];
        (
            (m[0][0] * u + m[0][1] * v + m[0][2]) / q,
            (m[1][0] * u + m[1][1] * v + m[1][2]) / q,
            q,
        )
    });
    let crossing = corners.iter().any(|p| p.2 <= 0.01);
    let x0 = if crossing {
        0
    } else {
        corners
            .iter()
            .map(|p| p.0)
            .fold(f32::INFINITY, f32::min)
            .floor()
            .clamp(0.0, width as f32) as usize
    };
    let y0 = if crossing {
        0
    } else {
        corners
            .iter()
            .map(|p| p.1)
            .fold(f32::INFINITY, f32::min)
            .floor()
            .clamp(0.0, height as f32) as usize
    };
    let x1 = if crossing {
        width
    } else {
        corners
            .iter()
            .map(|p| p.0)
            .fold(f32::NEG_INFINITY, f32::max)
            .ceil()
            .clamp(0.0, width as f32) as usize
    };
    let y1 = if crossing {
        height
    } else {
        corners
            .iter()
            .map(|p| p.1)
            .fold(f32::NEG_INFINITY, f32::max)
            .ceil()
            .clamp(0.0, height as f32) as usize
    };
    let row_bytes = width * 3;
    let rows = y1 - y0;
    let region = &mut output[y0 * row_bytes..y1 * row_bytes];
    let workers = if allow_parallel {
        worker_count(rows, x1 - x0, PARALLEL_TRANSFORM_PIXELS)
    } else {
        1
    };
    // Dispatch once per layer. Plain transforms never need a reveal test,
    // a blur surface, color processing or a mask lookup in the pixel loop.
    let draw_rows = if *e == Effects::default() {
        draw_rows::<true>
    } else {
        draw_rows::<false>
    };
    if workers == 1 {
        draw_rows(
            region,
            y0,
            width,
            x0,
            x1,
            l,
            surface,
            s,
            e,
            retained_mask,
            inv,
            blurred.as_ref(),
            pad,
        );
        return;
    }
    let rows_per_worker = rows.div_ceil(workers);
    let blurred_ref = blurred.as_ref();
    thread::scope(|scope| {
        for (index, chunk) in region.chunks_mut(rows_per_worker * row_bytes).enumerate() {
            let first_y = y0 + index * rows_per_worker;
            scope.spawn(move || {
                draw_rows(
                    chunk,
                    first_y,
                    width,
                    x0,
                    x1,
                    l,
                    surface,
                    s,
                    e,
                    retained_mask,
                    inv,
                    blurred_ref,
                    pad,
                )
            });
        }
    });
}

fn draw_rows<const PLAIN: bool>(
    region: &mut [u8],
    first_y: usize,
    width: usize,
    x0: usize,
    x1: usize,
    l: &Layer,
    surface: &Pixels,
    s: &State,
    e: &Effects,
    retained_mask: Option<&MaskCoverage>,
    inv: [[f32; 3]; 3],
    blurred: Option<&(Vec<[f32; 4]>, usize, usize, usize)>,
    pad: f32,
) {
    for (row_index, row) in region.chunks_exact_mut(width * 3).enumerate() {
        let y = first_y + row_index;
        for x in x0..x1 {
            let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
            let q = inv[2][0] * px + inv[2][1] * py + inv[2][2];
            if q <= 0.0 {
                continue;
            }
            let (u, v) = (
                (inv[0][0] * px + inv[0][1] * py + inv[0][2]) / q,
                (inv[1][0] * px + inv[1][1] * py + inv[1][2]) / q,
            );
            if u < -pad
                || v < -pad
                || u >= l.width as f32 + pad
                || v >= l.height as f32 + pad
                || (!PLAIN && !e.visible(u, v, l.width as f32, l.height as f32))
            {
                continue;
            }
            let mut p = if PLAIN {
                sample(surface, l.width, l.height, u, v)
            } else if let Some((data, w, h, _)) = blurred {
                let (a, b) = (
                    (u + pad - 0.5).clamp(0.0, (*w - 1) as f32),
                    (v + pad - 0.5).clamp(0.0, (*h - 1) as f32),
                );
                let (ix, iy) = (a.floor() as usize, b.floor() as usize);
                let (fx, fy) = (a.fract(), b.fract());
                let mut p = [0.0; 4];
                for (sx, sy, weight) in [
                    (ix, iy, (1.0 - fx) * (1.0 - fy)),
                    ((ix + 1).min(w - 1), iy, fx * (1.0 - fy)),
                    (ix, (iy + 1).min(h - 1), (1.0 - fx) * fy),
                    ((ix + 1).min(w - 1), (iy + 1).min(h - 1), fx * fy),
                ] {
                    let a = data[sy * w + sx][3] / 255.0;
                    for c in 0..3 {
                        p[c] += data[sy * w + sx][c] * a * weight;
                    }
                    p[3] += a * weight * 255.0;
                }
                if p[3] > 0.0 {
                    let inv = 255.0 / p[3];
                    for v in &mut p[..3] {
                        *v *= inv;
                    }
                }
                p
            } else {
                sample(surface, l.width, l.height, u, v)
            };
            let mask = if PLAIN {
                if p[3] == 0.0 {
                    continue;
                }
                1.0
            } else {
                if blurred.is_none() {
                    if let Some(wash) = &e.wash {
                        wash_pixel(&mut p, wash);
                    }
                }
                if let Some(grayscale) = e.grayscale {
                    grayscale_pixel(&mut p, grayscale);
                }
                color_effects_pixel(&mut p, e);
                e.mask.as_ref().map_or(1.0, |mask| {
                    mask.coverage_with_retained(u, v, l.width as f32, l.height as f32, retained_mask)
                })
            };
            let a = p[3] / 255.0 * s.opacity * mask;
            let i = x * 3;
            for c in 0..3 {
                let back = row[i + c] as f32;
                let source = if PLAIN {
                    p[c]
                } else {
                    e.blend.channel(back, p[c])
                };
                row[i + c] = (source * a + back * (1.0 - a)).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn masks_hide_and_reveal_endpoints_and_small_centered_grids() {
        for kind in ["clock", "bars", "grid", "tiles"] {
            let mut e = Effects {
                reveal_pattern: Some(Pattern {
                    kind: kind.into(),
                    progress: 0.0,
                    direction: "right".into(),
                    rows: 2,
                    columns: 2,
                    corner: None,
                }),
                ..Default::default()
            };
            assert!(!e.visible(25.0, 25.0, 100.0, 100.0));
            e.reveal_pattern.as_mut().unwrap().progress = 1.0;
            assert!(e.visible(25.0, 25.0, 100.0, 100.0));
        }
        let e = Effects {
            reveal_pattern: Some(Pattern {
                kind: "tiles".into(),
                progress: 0.6,
                direction: "right".into(),
                rows: 2,
                columns: 2,
                corner: None,
            }),
            ..Default::default()
        };
        // All four cells are equally far from the center in a 2x2 grid.
        assert!(e.visible(25.0, 25.0, 100.0, 100.0));
        assert!(!e.visible(28.0, 28.0, 100.0, 100.0));
    }
    #[test]
    fn shape_masks_match_browser_gradient_geometry_and_alpha() {
        let circle = Mask {
            shape: "circle".into(),
            opacity: 0.5,
            invert: false,
            path: None,
            mode: None,
            direction: None,
            edge: None,
            period: None,
            offset: None,
        };
        assert_eq!(circle.coverage(50.0, 50.0, 100.0, 100.0), 0.5);
        assert_eq!(circle.coverage(0.5, 0.5, 100.0, 100.0), 0.0);
        // The browser's 50%-50.5% gradient feather is retained as coverage.
        let feather = circle.coverage(75.15, 75.15, 100.0, 100.0);
        assert!(feather > 0.0 && feather < 0.5, "{feather}");
        let inverted = Mask {
            invert: true,
            ..circle.clone()
        };
        assert_eq!(inverted.coverage(50.0, 50.0, 100.0, 100.0), 0.0);
        assert_eq!(inverted.coverage(0.5, 0.5, 100.0, 100.0), 0.5);

        // shapeMaskImage("diamond") is a conic mask: opposing quadrants,
        // not an L1 diamond. Match its browser sectors exactly.
        let diamond = Mask {
            shape: "diamond".into(),
            opacity: 1.0,
            invert: false,
            path: None,
            mode: None,
            direction: None,
            edge: None,
            period: None,
            offset: None,
        };
        assert_eq!(diamond.coverage(75.0, 75.0, 100.0, 100.0), 1.0);
        assert_eq!(diamond.coverage(25.0, 75.0, 100.0, 100.0), 0.0);
        assert_eq!(diamond.coverage(25.0, 25.0, 100.0, 100.0), 1.0);
    }
    #[test]
    fn procedural_masks_match_gradient_and_css_image_wrapping_rules() {
        let linear = Mask {
            shape: "linearGradient".into(), opacity: 1.0, invert: false,
            path: None, mode: None,
            direction: Some("right".into()), edge: Some(10), period: None, offset: None,
        };
        assert_eq!(linear.coverage(40.0, 50.0, 100.0, 100.0), 0.0);
        assert!((linear.coverage(50.0, 50.0, 100.0, 100.0) - 0.5).abs() < 0.0001);
        assert_eq!(linear.coverage(60.0, 50.0, 100.0, 100.0), 1.0);
        assert_eq!(linear.metal_descriptor().map(|value| value.0 & 7), Some(4));

        let radial = Mask {
            shape: "radialGradient".into(), opacity: 1.0, invert: false,
            path: None, mode: None,
            direction: None, edge: Some(0), period: None, offset: None,
        };
        assert_eq!(radial.coverage(50.0, 50.0, 100.0, 100.0), 1.0);
        assert_eq!(radial.coverage(99.9, 99.9, 100.0, 100.0), 0.0);

        let scanlines = Mask {
            shape: "scanlines".into(), opacity: 1.0, invert: false,
            path: None, mode: None,
            direction: None, edge: None, period: Some(6), offset: Some(3),
        };
        // mask-position shifts the 10px image by 3px before the 6px repeating
        // gradient is evaluated: y=0 resolves to source y=7, then line 1.
        assert_eq!(scanlines.coverage(0.5, 0.5, 10.0, 10.0), 1.0);
        assert_eq!(scanlines.coverage(0.5, 2.5, 10.0, 10.0), 0.0);
        let inverted = Mask { invert: true, ..scanlines.clone() };
        assert_eq!(inverted.coverage(0.5, 0.5, 10.0, 10.0), 0.0);

        let invalid = Mask { offset: Some(6), ..scanlines };
        assert!(!invalid.valid());
        assert_eq!(invalid.metal_descriptor(), None);
    }
    #[test]
    fn retained_asset_masks_sample_local_coordinates_and_clip_blur_padding() {
        let asset = Mask {
            shape: "asset".into(), opacity: 0.5, invert: false,
            path: Some("/tmp/matte.png".into()), mode: Some("alpha".into()),
            direction: None, edge: None, period: None, offset: None,
        };
        let retained = MaskCoverage { pixels: vec![0, 255], width: 2, height: 1 };
        assert_eq!(asset.coverage_with_retained(0.5, 0.5, 2.0, 1.0, Some(&retained)), 0.0);
        assert!((asset.coverage_with_retained(1.5, 0.5, 2.0, 1.0, Some(&retained)) - 0.5).abs() < 0.001);
        assert_eq!(asset.coverage_with_retained(-0.1, 0.5, 2.0, 1.0, Some(&retained)), 0.0);
        assert_eq!(asset.metal_descriptor().map(|value| value.0 & 7), Some(7));
        let inverted = Mask { invert: true, ..asset };
        assert_eq!(inverted.metal_descriptor().map(|value| value.0 & 0x8000_0000), Some(0));
    }
    #[test]
    fn diagonal_masks_match_browser_corner_mirroring() {
        for (corner, visible, hidden) in [
            ("top-left", (20.0, 20.0), (80.0, 80.0)),
            ("top-right", (80.0, 20.0), (20.0, 80.0)),
            ("bottom-left", (20.0, 80.0), (80.0, 20.0)),
            ("bottom-right", (80.0, 80.0), (20.0, 20.0)),
        ] {
            let effects = Effects {
                reveal_pattern: Some(Pattern {
                    kind: "diagonal".into(),
                    progress: 0.5,
                    direction: "right".into(),
                    rows: 1,
                    columns: 1,
                    corner: Some(corner.into()),
                }),
                ..Default::default()
            };
            assert!(effects.visible(visible.0, visible.1, 100.0, 100.0));
            assert!(!effects.visible(hidden.0, hidden.1, 100.0, 100.0));
        }
    }
    #[test]
    fn metal_reveal_descriptor_accepts_only_exact_gpu_geometry() {
        let inset = Effects {
            reveal: Some(Inset {
                top: 10.0,
                right: 20.0,
                bottom: 30.0,
                left: 40.0,
            }),
            ..Default::default()
        };
        assert_eq!(
            inset.metal_reveal_descriptor(),
            Some((1, [10.0, 20.0, 30.0, 40.0]))
        );
        let circle = Effects {
            reveal_shape: Some(Shape {
                shape: "circle".into(),
                progress: 0.4,
            }),
            ..Default::default()
        };
        assert_eq!(
            circle.metal_reveal_descriptor(),
            Some((2, [0.4, 0.0, 0.0, 0.0]))
        );
        let diagonal = Effects {
            reveal_pattern: Some(Pattern {
                kind: "diagonal".into(),
                progress: 0.25,
                direction: "right".into(),
                rows: 1,
                columns: 1,
                corner: Some("bottom-right".into()),
            }),
            ..Default::default()
        };
        assert_eq!(
            diagonal.metal_reveal_descriptor(),
            Some((4, [0.25, 3.0, 0.0, 0.0]))
        );
        let grid = Effects {
            reveal_pattern: Some(Pattern {
                kind: "grid".into(),
                progress: 0.5,
                direction: "right".into(),
                rows: 2,
                columns: 2,
                corner: None,
            }),
            ..Default::default()
        };
        assert_eq!(
            grid.metal_reveal_descriptor(),
            Some((7, [0.5, 3.0, 2.0, 2.0]))
        );
        let unsupported = Effects {
            reveal_pattern: Some(Pattern {
                kind: "unknown".into(),
                progress: 0.5,
                direction: "right".into(),
                rows: 2,
                columns: 2,
                corner: None,
            }),
            ..Default::default()
        };
        assert_eq!(unsupported.metal_reveal_descriptor(), None);
    }
    #[test]
    fn grayscale_uses_css_luminance_coefficients() {
        let mut pixel = [100.0, 200.0, 50.0, 127.0];
        grayscale_pixel(&mut pixel, 1.0);
        let luma = 100.0 * 0.2126 + 200.0 * 0.7152 + 50.0 * 0.0722;
        assert!(pixel[..3].iter().all(|value| (*value - luma).abs() < 0.001));
        assert_eq!(pixel[3], 127.0);
    }
    #[test]
    fn general_color_effects_are_bounded_and_apply_in_canonical_order() {
        let effects = Effects {
            brightness: Some(0.5),
            contrast: Some(1.0),
            saturate: Some(0.0),
            tint: Some([255, 0, 0, 128]),
            ..Default::default()
        };
        assert!(effects.validate());
        let mut pixel = [100.0, 200.0, 50.0, 255.0];
        color_effects_pixel(&mut pixel, &effects);
        assert!((pixel[0] - 84.0).abs() < 0.2, "{pixel:?}");
        assert!((pixel[1] - 41.8).abs() < 0.2, "{pixel:?}");
        assert!((pixel[2] - 41.8).abs() < 0.2, "{pixel:?}");
        assert_eq!(pixel[3], 255.0);
        assert!(!Effects {
            contrast: Some(4.1),
            ..Default::default()
        }
        .validate());
    }
    #[test]
    fn singular_projection_and_invalid_untrusted_effects_are_safe() {
        assert!(inverse([[0.0; 3]; 3]).is_none());
        let mut e = Effects {
            blur: Some(49.0),
            ..Default::default()
        };
        assert!(!e.validate());
        e.blur = Some(f32::NAN);
        assert!(!e.validate());
        e.blur = Some(48.0);
        assert!(e.validate());
        e.reveal_pattern = Some(Pattern {
            kind: "grid".into(),
            progress: 0.5,
            direction: "right".into(),
            rows: usize::MAX,
            columns: 1,
            corner: None,
        });
        assert!(!e.validate());
    }
    #[test]
    fn box_passes_match_column_reference_with_odd_edges() {
        for (w, h) in [(1, 1), (11, 6), (83, 91)] {
            let input: Vec<_> = (0..w * h)
                .map(|i| [i as f32 / 31.0, (i % 13) as f32, 0.0, 255.0])
                .collect();
            for r in [0, 1, 3, 7, 48] {
                let mut horizontal = vec![[0.0; 4]; w * h];
                box_pass(&input, &mut horizontal, w, r, 3);
                let mut out = vec![[0.0; 4]; w * h];
                vertical_pass(&horizontal, &mut out, w, r);
                for (src, dst, lines, len, stride, step) in [
                    (&input, &horizontal, h, w, w, 1),
                    (&horizontal, &out, w, h, 1, w),
                ] {
                    for line in 0..lines {
                        let at = |pos: usize| line * stride + pos * step;
                        for c in 0..4 {
                            let mut sum: f32 = (0..r.min(len)).map(|pos| src[at(pos)][c]).sum();
                            for pos in 0..len {
                                if pos + r < len {
                                    sum += src[at(pos + r)][c];
                                }
                                if pos > r {
                                    sum -= src[at(pos - r - 1)][c];
                                }
                                assert_eq!(dst[at(pos)][c], sum / (2 * r + 1) as f32);
                            }
                        }
                    }
                }
            }
        }
    }
    #[test]
    fn washes_preserve_alpha_and_blur_spreads_without_dark_edges() {
        let mut p = [255.0, 0.0, 0.0, 0.0];
        wash_pixel(
            &mut p,
            &Wash {
                color: [0, 255, 0, 128],
                opacity: 1.0,
            },
        );
        assert!(p
            .iter()
            .zip([0.0, 255.0, 0.0, 128.0])
            .all(|(a, b)| (a - b).abs() < 0.001));
        let l = Layer {
            id: "test".into(),
            width: 1,
            height: 1,
            anchor: [0.0, 0.0],
            start: 0,
            end: 1,
            content: super::super::Content::Rect {
                gradient: None,
                color: [255, 0, 0, 255],
                radius: 0.0,
                stroke: None,
            },
            states: vec![],
        };
        let (data, w, _, pad) = blurred(
            &l,
            &Pixels::Solid([255, 0, 0, 255]),
            &Effects {
                blur: Some(2.0),
                ..Default::default()
            },
            false,
        );
        assert!(data[pad * w + pad][3] > 0.0 && data[pad * w + pad][3] < 255.0);
        let energy: f32 = data.iter().map(|p| p[3]).sum();
        assert!((energy - 255.0).abs() < 0.1);
        assert!(data
            .iter()
            .filter(|p| p[3] > 0.01)
            .all(|p| (p[0] - 255.0).abs() < 0.01));
    }
    #[test]
    fn transformed_parallel_scanlines_match_serial_compositing() {
        let l = Layer {
            id: "parallel".into(),
            width: 1024,
            height: 768,
            anchor: [0.5, 0.5],
            start: 0,
            end: 1,
            content: super::super::Content::Rect {
                gradient: None,
                color: [93, 181, 207, 220],
                radius: 0.0,
                stroke: None,
            },
            states: vec![],
        };
        let state = State {
            frame: 0,
            x: 512.0,
            y: 384.0,
            scale: 0.98,
            rotation: 4.0,
            opacity: 0.83,
            effects: None,
        };
        let surface = Pixels::Solid([93, 181, 207, 220]);
        let effects = Effects::default();
        let mut serial = [9, 21, 33].repeat(1024 * 768);
        let mut parallel = serial.clone();
        draw_with_workers(
            &mut serial,
            1024,
            768,
            &l,
            &surface,
            &state,
            &effects,
            None,
            false,
        );
        draw_with_workers(
            &mut parallel,
            1024,
            768,
            &l,
            &surface,
            &state,
            &effects,
            None,
            true,
        );
        assert_eq!(parallel, serial);
        // A full-coverage rectangular mask forces the general kernel while
        // preserving coverage, including fractional and transparent samples.
        let reference = Effects {
            mask: Some(Mask {
                shape: "rect".into(),
                opacity: 1.0,
                invert: false,
                path: None,
                mode: None,
                direction: None,
                edge: None,
                period: None,
                offset: None,
            }),
            ..Effects::default()
        };
        let mut general = [9, 21, 33].repeat(1024 * 768);
        draw_with_workers(
            &mut general,
            1024,
            768,
            &l,
            &surface,
            &state,
            &reference,
            None,
            false,
        );
        assert_eq!(general, serial);
        let mut small = l;
        small.width = 19;
        small.height = 13;
        let rgba = Pixels::Rgba((0..19 * 13 * 4).map(|i| (i * 43) as u8).collect());
        let shifted = State {
            x: 11.25,
            y: 7.5,
            ..state
        };
        let mut a = [17, 61, 31].repeat(32 * 24);
        let mut b = a.clone();
        draw_with_workers(&mut a, 32, 24, &small, &rgba, &shifted, &effects, None, false);
        draw_with_workers(&mut b, 32, 24, &small, &rgba, &shifted, &reference, None, false);
        assert_eq!(a, b);
    }
}
