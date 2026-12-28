//! Bounded retained-surface renderer. Kavio's existing evaluator compiles frame
//! states once; this crate rasterizes each content surface once and streams RGB.
pub mod gradient;
mod metal;
pub use metal::MetalCodec;
mod loop_range;
mod reverse;
mod transitions;
use filmcraft_text::{Align, ParagraphStyle, StyleRun, TextStyle};
use serde::Deserialize;
use std::borrow::Cow;
use unicode_segmentation::UnicodeSegmentation;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{ChildStderr, Command, Stdio};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread;

pub type Result<T> = std::result::Result<T, String>;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decoder {
    Software,
    VideoToolbox,
}
impl Decoder {
    pub fn parse(value: &str) -> Result<Self> {
        match value {
            "software" => Ok(Self::Software),
            "videotoolbox" => Ok(Self::VideoToolbox),
            _ => Err("Unsupported video decoder; use software or videotoolbox".into()),
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Software => "software",
            Self::VideoToolbox => "videotoolbox",
        }
    }
}
pub const MAX_PIXELS: usize = 3840 * 2160;
const MAX_SURFACE_BYTES: usize = 256 * 1024 * 1024;
const MAX_VIDEO_WINDOW_BYTES: usize = 128 * 1024 * 1024;
const MAX_VT_CROP_INFLIGHT_BYTES: usize = 256 * 1024 * 1024;
const MAX_MASK_BYTES: usize = 64 * 1024 * 1024;
const MAX_VIDEO_DECODERS: usize = 8;
const MAX_CAPTION_HIGHLIGHTS: usize = 1_024;
const MAX_FONT_BYTES: u64 = 32 * 1024 * 1024;
const MAX_FONT_TOTAL_BYTES: u64 = 128 * 1024 * 1024;
const NATIVE_BUNDLED_FAMILIES: &[&str] = &["Inter", "JetBrains Mono", "Noto Serif"];
// Transformed samples are significantly more expensive than direct blits.
// Scale workers with affected pixels to avoid spawning eight threads for a
// small title while still accelerating full-HD and 4K transforms.
pub const PARALLEL_DIRECT_PIXELS: usize = 512 * 1024;
pub const PARALLEL_TRANSFORM_PIXELS: usize = 100 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scene {
    pub protocol: u32,
    pub width: usize,
    pub height: usize,
    pub frames: usize,
    pub background: [u8; 4],
    pub layers: Vec<Layer>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Layer {
    pub id: String,
    pub width: usize,
    pub height: usize,
    pub anchor: [f32; 2],
    pub start: usize,
    pub end: usize,
    pub content: Content,
    pub states: Vec<State>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
pub enum Content {
    #[serde(rename = "rect")]
    Rect {
        color: [u8; 4],
        #[serde(default)]
        radius: f32,
        #[serde(default)]
        stroke: Option<ShapeStroke>,
        #[serde(default)]
        gradient: Option<gradient::Gradient>,
    },
    #[serde(rename = "image")]
    Image { path: String, fit: String },
    #[serde(rename = "video")]
    Video {
        path: String,
        fit: String,
        /// Decoder output samples per second. The compiler supplies the source
        /// timebase here, so source time remains independent of export cadence.
        fps: f64,
        offset_frames: usize,
        playback_rate: f64,
        #[serde(default)]
        reverse_frames: Option<usize>,
        #[serde(default)]
        trim_end_frames: Option<usize>,
        /// Finite local source loop. A loop always has an explicit exclusive
        /// source end, preventing unbounded decoder reads.
        #[serde(default)]
        looped: bool,
        /// A static subject focus for cover fitting. Animated focus is kept
        /// out of this decoder because the retained-frame path would freeze
        /// crop motion along with the source picture.
        #[serde(default)]
        crop: Option<VideoCrop>,
    },
    #[serde(rename = "text")]
    Text {
        text: String,
        family: String,
        style: String,
        size: f32,
        color: [u8; 4],
        align: String,
        line_height: Option<f32>,
        letter_spacing: f32,
        #[serde(default)]
        font_path: Option<String>,
        #[serde(default)]
        font_weight: Option<u16>,
        #[serde(default)]
        font_italic: Option<bool>,
        #[serde(default)]
        font_fallbacks: Vec<FontFallback>,
        #[serde(default)]
        background: Option<[u8; 4]>,
        #[serde(default)]
        padding: f32,
        #[serde(default)]
        stroke: Option<TextStroke>,
        #[serde(default)]
        shadow: Option<TextShadow>,
        #[serde(default)]
        gradient: Option<gradient::Gradient>,
        /// Area text wraps by default. `false` selects point layout: only
        /// explicit line breaks are honoured and the shaped text must fit.
        #[serde(default)]
        wrap: Option<bool>,
        #[serde(default)]
        rtl: Option<bool>,
        /// Maximum wrapped or explicit lines to paint. When truncation is
        /// needed, native text appends one Unicode ellipsis to the last line.
        #[serde(default)]
        max_lines: Option<usize>,
        /// CSS `ch`-style width cap, measured from the resolved primary zero.
        #[serde(default)]
        max_chars_per_line: Option<usize>,
        #[serde(default)]
        captions: Vec<CaptionSample>,
    },
}

/// A compiler-selected fallback face. Fallback order is CSS order and every
/// custom face is still exact weight/style; no system discovery is allowed.
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FontFallback {
    family: String,
    style: String,
    #[serde(default)]
    font_path: Option<String>,
    #[serde(default)]
    font_weight: Option<u16>,
    #[serde(default)]
    font_italic: Option<bool>,
}

#[derive(Clone)]
struct FontSelection {
    family: String,
    style: String,
    font_path: Option<String>,
    font_weight: Option<u16>,
    font_italic: Option<bool>,
}

fn text_font_selections(
    family: &str,
    style: &str,
    font_path: &Option<String>,
    font_weight: Option<u16>,
    font_italic: Option<bool>,
    fallbacks: &[FontFallback],
) -> Vec<FontSelection> {
    let mut selections = vec![FontSelection {
        family: family.into(),
        style: style.into(),
        font_path: font_path.clone(),
        font_weight,
        font_italic,
    }];
    selections.extend(fallbacks.iter().map(|fallback| FontSelection {
        family: fallback.family.clone(),
        style: fallback.style.clone(),
        font_path: fallback.font_path.clone(),
        font_weight: fallback.font_weight,
        font_italic: fallback.font_italic,
    }));
    selections
}

fn supported_explicit_font_weight(weight: u16) -> bool {
    (100..=900).contains(&weight) && weight % 100 == 0
}

fn bundled_style_uses_supported_weight(style: &str) -> bool {
    let style = style.to_ascii_lowercase().replace([' ', '-'], "");
    !["thin", "hairline", "extralight", "ultralight", "light", "extrabold", "ultrabold", "black", "heavy"]
        .iter()
        .any(|name| style.contains(name))
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VideoCrop {
    x: f32,
    y: f32,
    #[serde(default)]
    samples: Vec<VideoCropSample>,
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VideoCropSample {
    frame: usize,
    x: f32,
    y: f32,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TextStroke {
    color: [u8; 4],
    width: f32,
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShapeStroke {
    color: [u8; 4],
    width: f32,
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TextShadow {
    color: [u8; 4],
    x: f32,
    y: f32,
    blur: f32,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CaptionSample {
    pub frame: usize,
    pub text: String,
    #[serde(default)]
    pub highlights: Vec<[usize; 2]>,
    pub color: [u8; 4],
    #[serde(default = "caption_scale")]
    pub scale: f32,
    #[serde(default)]
    pub visible: Option<Vec<[usize; 2]>>,
    #[serde(default)]
    pub motion: Vec<CaptionMotion>,
    #[serde(default)]
    pub sweep: Vec<[usize; 2]>,
    /// Optional retained paint box height. The compositor keeps the full
    /// layer surface, with rows after this box transparent.
    #[serde(default, rename = "boxHeight")]
    pub box_height: Option<usize>,
}

/// Paint-only motion for a retained type-on layout. The compiler emits ranges
/// in source UTF-8 bytes; layout and line breaking always remain unchanged.
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CaptionMotion {
    pub range: [usize; 2],
    pub x: f32,
    pub y: f32,
    pub opacity: f32,
}

fn caption_scale() -> f32 {
    1.0
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct State {
    pub frame: usize,
    pub x: f32,
    pub y: f32,
    pub scale: f32,
    pub rotation: f32,
    pub opacity: f32,
    #[serde(default)]
    pub effects: Option<transitions::Effects>,
}

enum Pixels {
    Solid([u8; 4]),
    Rgba(Vec<u8>),
    Video(VideoPixels),
    Reverse(reverse::Window),
    // Only the Metal export owns a decoder for this layer. Rust retains its clock.
    DeviceVideo(Option<usize>),
    Caption(CaptionPixels),
}

struct CaptionPixels {
    samples: Vec<CaptionSample>,
    rendered: Option<usize>,
    current: Vec<u8>,
    layouts: CaptionLayoutCache,
}

const MAX_CAPTION_LAYOUTS: usize = 16;
const MAX_CAPTION_LAYOUT_TEXT_BYTES: usize = 256 * 1024;

/// A caption layer owns one paint surface, but type-on samples can share a
/// shaped layout. Keep a tiny LRU of layouts only; it is bounded independently
/// from frame surfaces and never changes glyph placement or diagnostics.
#[derive(Default)]
struct CaptionLayoutCache {
    entries: Vec<CachedCaptionLayout>,
    text_bytes: usize,
    clock: u64,
}
struct CachedCaptionLayout {
    text: String,
    box_height: usize,
    layout: Arc<filmcraft_text::Layout>,
    used: u64,
}

impl CaptionLayoutCache {
    fn get_or_insert(
        &mut self,
        text: &str,
        box_height: usize,
        build: impl FnOnce() -> Result<Arc<filmcraft_text::Layout>>,
    ) -> Result<Arc<filmcraft_text::Layout>> {
        self.clock = self.clock.wrapping_add(1);
        if let Some(entry) = self
            .entries
            .iter_mut()
            .find(|entry| entry.text == text && entry.box_height == box_height)
        {
            entry.used = self.clock;
            return Ok(entry.layout.clone());
        }
        let layout = build()?;
        // A single cue can be 16 KiB, so reject cache admission rather than
        // evicting its way around the aggregate bound. It still renders once.
        if text.len() > MAX_CAPTION_LAYOUT_TEXT_BYTES {
            return Ok(layout);
        }
        while self.entries.len() >= MAX_CAPTION_LAYOUTS
            || self.text_bytes.saturating_add(text.len()) > MAX_CAPTION_LAYOUT_TEXT_BYTES
        {
            let Some((index, _)) = self
                .entries
                .iter()
                .enumerate()
                .min_by_key(|(_, entry)| entry.used)
            else {
                break;
            };
            let removed = self.entries.swap_remove(index);
            self.text_bytes = self.text_bytes.saturating_sub(removed.text.len());
        }
        self.text_bytes = self.text_bytes.saturating_add(text.len());
        self.entries.push(CachedCaptionLayout {
            text: text.into(),
            box_height,
            layout: layout.clone(),
            used: self.clock,
        });
        Ok(layout)
    }
}

/// A sequential decoder with exactly one retained RGBA frame. FFmpeg owns the
/// codec implementation for this first slice, while Rust owns deterministic
/// source-time sampling and bounded buffering.
struct VideoPixels {
    child: std::process::Child,
    reader: VideoReader,
    stderr: Option<ChildStderr>,
    current: Vec<u8>,
    decoded: Option<usize>,
    width: usize,
    height: usize,
    /// Source-sized VideoToolbox decode pixels for CPU reframing. The ordinary
    /// current buffer remains at layer dimensions and is what the compositor
    /// samples.
    source: Option<VideoSource>,
}
struct VideoSource {
    pixels: Vec<u8>,
    width: usize,
    height: usize,
}

enum VideoReader {
    Sync(std::process::ChildStdout),
    Prefetch(Prefetch),
}

/// A zero-capacity two-buffer handoff. The renderer owns `current`; the worker
/// owns exactly one spare buffer. Ownership swaps only after a frame is read.
struct Prefetch {
    ready: Mutex<Option<Receiver<Result<Vec<u8>>>>>,
    free: Mutex<Option<SyncSender<Vec<u8>>>>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Prefetch {
    fn start(mut stdout: std::process::ChildStdout, bytes: usize) -> Self {
        let (ready_sender, ready_receiver) = sync_channel(0);
        let (free_sender, free_receiver) = sync_channel(0);
        let worker =
            thread::spawn(move || prefetch_worker(&mut stdout, bytes, ready_sender, free_receiver));
        Self {
            ready: Mutex::new(Some(ready_receiver)),
            free: Mutex::new(Some(free_sender)),
            worker: Some(worker),
        }
    }

    fn swap(&self, current: Vec<u8>) -> Result<Vec<u8>> {
        let ready = self
            .ready
            .lock()
            .map_err(|_| "prefetch ready queue was poisoned".to_owned())?;
        let message = ready
            .as_ref()
            .ok_or("prefetch reader is closed")?
            .recv()
            .map_err(|_| "prefetch decoder stopped before a frame was available".to_owned())?;
        let next = message?;
        let free = self
            .free
            .lock()
            .map_err(|_| "prefetch free queue was poisoned".to_owned())?;
        free.as_ref()
            .ok_or("prefetch writer is closed")?
            .send(current)
            .map_err(|_| {
                "prefetch decoder stopped before accepting a reusable frame buffer".to_owned()
            })?;
        Ok(next)
    }

    fn close(&mut self) {
        if let Ok(mut ready) = self.ready.lock() {
            ready.take();
        }
        if let Ok(mut free) = self.free.lock() {
            free.take();
        }
    }
    fn join(&mut self) {
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn prefetch_worker<R: Read>(
    reader: &mut R,
    bytes: usize,
    ready: SyncSender<Result<Vec<u8>>>,
    free: Receiver<Vec<u8>>,
) {
    let mut spare = vec![0; bytes];
    loop {
        if let Err(error) = reader.read_exact(&mut spare) {
            let _ = ready.send(Err(format!("prefetch decoder stream ended: {error}")));
            return;
        }
        if ready.send(Ok(spare)).is_err() {
            return;
        }
        spare = match free.recv() {
            Ok(buffer) => buffer,
            Err(_) => return,
        };
    }
}

impl Drop for VideoPixels {
    fn drop(&mut self) {
        if let VideoReader::Prefetch(prefetch) = &mut self.reader {
            prefetch.close();
        }
        let _ = self.child.kill();
        if let VideoReader::Prefetch(prefetch) = &mut self.reader {
            prefetch.join();
        }
        let _ = self.child.wait();
    }
}

pub struct Renderer {
    scene: Scene,
    surfaces: Vec<Pixels>,
    masks: Vec<Option<transitions::MaskCoverage>>,
    cursors: Vec<usize>,
    frame: Vec<u8>,
    previous: Option<Vec<Option<usize>>>,
    pub rasterizations: usize,
    pub composites: usize,
}

fn pixel_count(w: usize, h: usize) -> Result<usize> {
    w.checked_mul(h)
        .filter(|&n| w > 0 && h > 0 && w <= 3840 && h <= 2160 && n <= MAX_PIXELS)
        .ok_or_else(|| "Surface dimensions exceed the native renderer limits".into())
}

impl Scene {
    pub fn validate(&self) -> Result<()> {
        pixel_count(self.width, self.height)?;
        if self.protocol != 2
            || self.frames == 0
            || self.frames > 216_000
            || self.layers.len() > 512
        {
            return Err("Unsupported scene protocol or resource limits".into());
        }
        if self.background[3] != 255 {
            return Err("Native output requires an opaque background".into());
        }
        let mut bytes = 0usize;
        let mut mask_bytes = 0usize;
        let mut samples = 0usize;
        let mut videos = 0usize;
        for l in &self.layers {
            bytes = bytes
                .checked_add(pixel_count(l.width, l.height)? * 4)
                .ok_or("Surface size overflow")?;
            samples += l.states.len();
            if bytes > MAX_SURFACE_BYTES || samples > 100_000 {
                return Err("Native scene exceeds the surface or animation-state budget".into());
            }
            if l.start >= l.end
                || l.end > self.frames
                || l.states.first().map(|s| s.frame) != Some(l.start)
                || l.states.windows(2).any(|s| s[0].frame >= s[1].frame)
                || l.anchor
                    .iter()
                    .any(|v| !v.is_finite() || !(0.0..=1.0).contains(v))
            {
                return Err(format!("Invalid layer range, anchor or states: {}", l.id));
            }
            for s in &l.states {
                if s.effects.as_ref().is_some_and(|e| !e.validate()) {
                    return Err(format!("Invalid native effects: {}", l.id));
                }
                if s.effects.as_ref().and_then(|e| e.blur).is_some_and(|blur| {
                    blur > 0.0
                        && (l.width + 2 * (blur * 3.0).ceil() as usize)
                            * (l.height + 2 * (blur * 3.0).ceil() as usize)
                            > 9_437_184
                }) {
                    return Err("Native blur scratch surface exceeds memory budget".into());
                }
                if s.frame >= l.end
                    || [s.x, s.y, s.scale, s.rotation, s.opacity]
                        .iter()
                        .any(|v| !v.is_finite())
                    || !(0.0..=1.0).contains(&s.opacity)
                    || s.scale.abs() > 100.0
                    || s.x.abs() > 1_000_000.0
                    || s.y.abs() > 1_000_000.0
                {
                    return Err(format!("Invalid native state: {}", l.id));
                }
            }
            let mut retained_asset: Option<(&str, &str, bool)> = None;
            for state in &l.states {
                let Some(mask) = state.effects.as_ref().and_then(|effects| effects.mask.as_ref()) else {
                    continue;
                };
                let Some(asset) = mask.asset_source() else {
                    continue;
                };
                if retained_asset.is_some_and(|existing| existing != asset) {
                    return Err(format!("Native asset mask must remain stable within layer states: {}", l.id));
                }
                retained_asset = Some(asset);
            }
            if let Some((path, _, _)) = retained_asset {
                let metadata = std::fs::metadata(path).map_err(|error| error.to_string())?;
                if !metadata.is_file() || metadata.len() > 500 * 1024 * 1024 {
                    return Err(format!("Native asset mask must be a local file under 500 MiB: {}", l.id));
                }
                mask_bytes = mask_bytes
                    .checked_add(pixel_count(l.width, l.height)?)
                    .ok_or("Native asset mask size overflow")?;
                if mask_bytes > MAX_MASK_BYTES {
                    return Err("Native asset masks exceed the 64 MiB retained-matte limit".into());
                }
            }
            if let Content::Rect {
                radius,
                stroke,
                gradient,
                ..
            } = &l.content
            {
                if gradient.as_ref().is_some_and(|paint| !paint.valid()) {
                    return Err(format!("Invalid native gradient: {}", l.id));
                }
                if !radius.is_finite()
                    || !(0.0..=4096.0).contains(radius)
                    || stroke.as_ref().is_some_and(|stroke| {
                        !stroke.width.is_finite()
                            || !(0.0..=(l.width.min(l.height) as f32 * 0.5)).contains(&stroke.width)
                    })
                {
                    return Err(format!("Invalid native rectangle geometry: {}", l.id));
                }
            }
            if let Content::Video {
                path,
                fit,
                fps,
                offset_frames,
                playback_rate,
                reverse_frames,
                trim_end_frames,
                looped,
                crop,
            } = &l.content
            {
                videos += 1;
                if videos > MAX_VIDEO_DECODERS {
                    return Err("Native scene exceeds the eight-video decoder limit".into());
                }
                if !std::path::Path::new(path).is_absolute()
                    || !std::path::Path::new(path).is_file()
                {
                    return Err(format!("Video must be a local absolute file: {}", l.id));
                }
                if std::fs::metadata(path).map_err(|e| e.to_string())?.len() > 500 * 1024 * 1024 {
                    return Err(format!("Video exceeds 500 MiB: {}", l.id));
                }
                if !matches!(fit.as_str(), "fill" | "cover" | "contain" | "none")
                    || !fps.is_finite()
                    || !(1.0..=240.0).contains(fps)
                    || !playback_rate.is_finite()
                    || !(0.0..=16.0).contains(playback_rate)
                    || reverse_frames.is_some_and(|n| n < l.end - l.start || n > 216_000)
                    || trim_end_frames.is_some_and(|end| end <= *offset_frames)
                    || (*looped && trim_end_frames.is_none() && *offset_frames != 0)
                    || (*looped && trim_end_frames.is_some_and(|end| end > 216_001))
                    || (crop.is_some() && fit != "cover")
                    || crop.as_ref().is_some_and(|crop| {
                        !crop.x.is_finite()
                            || !crop.y.is_finite()
                            || !(0.0..=1.0).contains(&crop.x)
                            || !(0.0..=1.0).contains(&crop.y)
                            || crop.samples.len() > 8194
                            || crop
                                .samples
                                .windows(2)
                                .any(|pair| pair[0].frame >= pair[1].frame)
                            || crop.samples.iter().any(|sample| {
                                sample.frame >= l.end - l.start
                                    || !sample.x.is_finite()
                                    || !sample.y.is_finite()
                                    || !(0.0..=1.0).contains(&sample.x)
                                    || !(0.0..=1.0).contains(&sample.y)
                            })
                    })
                    || *offset_frames > 216_000
                {
                    return Err(format!("Invalid native video settings: {}", l.id));
                }
            }
            if let Content::Text { text, captions, .. } = &l.content {
                if captions
                    .windows(2)
                    .any(|pair| pair[0].frame >= pair[1].frame)
                    || captions.iter().any(|sample| {
                        sample.frame < l.start
                            || sample.frame >= l.end
                            || sample.box_height.is_some_and(|height| height > l.height)
                            || (sample.box_height == Some(0)
                                && (!sample.text.trim().is_empty()
                                    || (sample.visible.as_ref().is_some_and(|ranges| !ranges.is_empty())
                                        && !text.trim().is_empty())))
                            || sample.text.len() > 16_384
                            || !sample.scale.is_finite()
                            || !(0.0..=4.0).contains(&sample.scale)
                            || sample.highlights.len() > MAX_CAPTION_HIGHLIGHTS
                            || sample
                                .visible
                                .as_ref()
                                .is_some_and(|ranges| ranges.len() > MAX_CAPTION_HIGHLIGHTS)
                            || sample.motion.len() > 128
                            || (!sample.motion.is_empty()
                                && (!sample.text.is_empty()
                                    || sample.visible.is_none()
                                    || !sample.highlights.is_empty()
                                    || sample.scale != 1.0
                                    || sample.motion.windows(2).any(|pair| pair[0].range[1] > pair[1].range[0])
                                    || sample.motion.iter().any(|motion| {
                                        motion.range[0] >= motion.range[1]
                                            || motion.range[1] > text.len()
                                            || !text.is_char_boundary(motion.range[0])
                                            || !text.is_char_boundary(motion.range[1])
                                            || !motion.x.is_finite()
                                            || !motion.y.is_finite()
                                            || motion.x.abs() > 16_384.0
                                            || motion.y.abs() > 16_384.0
                                            || !motion.opacity.is_finite()
                                            || !(0.0..=1.0).contains(&motion.opacity)
                                    })))
                            || sample.sweep.len() > 128
                            || (!sample.sweep.is_empty()
                                && (!sample.text.is_empty()
                                    || sample.visible.is_none()
                                    || !sample.highlights.is_empty()
                                    || !sample.motion.is_empty()
                                    || sample.scale != 1.0
                                    || sample.sweep.windows(2).any(|pair| pair[0][1] > pair[1][0])
                                    || sample.sweep.iter().any(|range| {
                                        range[0] >= range[1]
                                            || range[1] > text.len()
                                            || !text.is_char_boundary(range[0])
                                            || !text.is_char_boundary(range[1])
                                    })))
                            || sample.highlights.iter().any(|range| {
                                range[0] > range[1]
                                    || range[1] > sample.text.len()
                                    || !sample.text.is_char_boundary(range[0])
                                    || !sample.text.is_char_boundary(range[1])
                            })
                            || sample.visible.as_ref().is_some_and(|ranges| {
                                // Type-on samples retain the complete source on the layer and
                                // carry only visibility spans. Ordinary captions keep spans
                                // relative to their own cue text.
                                let visible_text = if sample.text.is_empty() {
                                    text
                                } else {
                                    &sample.text
                                };
                                ranges.iter().any(|range| {
                                    range[0] > range[1]
                                        || range[1] > visible_text.len()
                                        || !visible_text.is_char_boundary(range[0])
                                        || !visible_text.is_char_boundary(range[1])
                                })
                            })
                    })
                {
                    return Err(format!("Invalid native caption samples: {}", l.id));
                }
            }
            if let Content::Text { stroke, shadow, gradient, .. } = &l.content {
                if stroke
                    .as_ref()
                    .is_some_and(|s| !s.width.is_finite() || !(0.0..=64.0).contains(&s.width))
                    || shadow.as_ref().is_some_and(|s| {
                        !s.x.is_finite()
                            || !s.y.is_finite()
                            || !s.blur.is_finite()
                            || s.x.abs() > 512.0
                            || s.y.abs() > 512.0
                            || !(0.0..=64.0).contains(&s.blur)
                    })
                    || gradient.as_ref().is_some_and(|paint| !paint.valid())
                {
                    return Err(format!("Invalid native text effects: {}", l.id));
                }
            }
            if let Content::Text { padding, .. } = &l.content {
                if !padding.is_finite()
                    || !(0.0..=512.0).contains(padding)
                    || *padding * 2.0 >= l.width.min(l.height) as f32
                {
                    return Err(format!("Invalid native text padding: {}", l.id));
                }
            }
            if let Content::Text {
                max_lines,
                max_chars_per_line,
                ..
            } = &l.content
            {
                if max_lines.is_some_and(|value| value == 0 || value > 16_384)
                    || max_chars_per_line.is_some_and(|value| value == 0 || value > 16_384)
                {
                    return Err(format!("Invalid native text line limits: {}", l.id));
                }
            }
            if let Content::Text {
                family,
                style,
                font_path,
                font_weight,
                font_italic,
                font_fallbacks,
                ..
            } = &l.content
            {
                let selections = text_font_selections(
                    family,
                    style,
                    font_path,
                    *font_weight,
                    *font_italic,
                    font_fallbacks,
                );
                if selections.len() > 16 {
                    return Err(format!("Native text has too many fallback faces: {}", l.id));
                }
                let mut seen = std::collections::HashSet::new();
                for selection in selections {
                    if !seen.insert(selection.family.to_ascii_lowercase()) {
                        return Err(format!("Native text repeats a fallback face: {}", l.id));
                    }
                    let explicit_any = selection.font_path.is_some()
                        || selection.font_weight.is_some()
                        || selection.font_italic.is_some();
                    let explicit_complete = selection.font_path.is_some()
                        && selection.font_weight.is_some()
                        && selection.font_italic.is_some();
                    if explicit_any && !explicit_complete {
                        return Err(format!(
                            "Incomplete explicit native font selection: {}",
                            l.id
                        ));
                    }
                    if selection.font_path.is_none()
                        && !NATIVE_BUNDLED_FAMILIES
                            .iter()
                            .any(|family| family.eq_ignore_ascii_case(&selection.family))
                    {
                        return Err(format!("Native font must be a declared local face or supported bundled face: {}", l.id));
                    }
                    if selection.font_path.is_none()
                        && !bundled_style_uses_supported_weight(&selection.style)
                    {
                        return Err(format!("Native bundled font weight is unsupported: {}", l.id));
                    }
                    if let Some(path) = selection.font_path {
                        let path = Path::new(&path);
                        let extension = path
                            .extension()
                            .and_then(|value| value.to_str())
                            .map(str::to_ascii_lowercase);
                        if !path.is_absolute()
                            || !path.is_file()
                            || !matches!(extension.as_deref(), Some("ttf" | "otf" | "ttc" | "otc"))
                        {
                            return Err(format!(
                                "Native font must be a local TTF, OTF, TTC, or OTC file: {}",
                                l.id
                            ));
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

impl Renderer {
    pub fn new(scene: Scene, ffmpeg: &str) -> Result<Self> {
        Self::new_with_decoder(scene, ffmpeg, Decoder::Software)
    }
    pub fn new_with_decoder(scene: Scene, ffmpeg: &str, decoder: Decoder) -> Result<Self> {
        Self::prepare_scene(scene, ffmpeg, decoder, false)
    }

    fn prepare_scene(
        mut scene: Scene,
        ffmpeg: &str,
        decoder: Decoder,
        device_video: bool,
    ) -> Result<Self> {
        scene.validate()?;
        if device_video {
            for layer in &scene.layers {
                if let Content::Video { reverse_frames, looped, trim_end_frames, offset_frames, .. } = &layer.content {
                    if reverse_frames.is_some() {
                        return Err("Reverse playback is unsupported for shared Metal device video".into());
                    }
                    if *looped && trim_end_frames.is_none_or(|end| end - offset_frames > 120) {
                        return Err("Zero-copy loops require an explicit interval of at most 120 frames".into());
                    }
                }
            }
        } else {
            loop_range::resolve(&mut scene)?;
        }
        register_scene_fonts(&scene)?;
        // Reverse and finite-loop playback both retain a bounded source window.
        // Share the fixed 128 MiB budget across every such layer.
        let window_count = scene
            .layers
            .iter()
            .filter(|l| {
                matches!(
                    l.content,
                    Content::Video {
                        reverse_frames: Some(_),
                        ..
                    }
                ) || matches!(l.content, Content::Video { looped: true, .. })
            })
            .count();
        let prefetch = software_prefetch_admission(&scene, decoder, device_video)?;
        let masks = prepare_asset_masks(&scene, ffmpeg)?;
        let reverse_budget = MAX_VIDEO_WINDOW_BYTES / window_count.max(1);
        let retained_bytes = scene.layers.iter().try_fold(0usize, |total, layer| {
            total
                .checked_add(
                    layer
                        .width
                        .checked_mul(layer.height)
                        .and_then(|pixels| pixels.checked_mul(4))
                        .ok_or("Native surface overflow")?,
                )
                .ok_or_else(|| "Native surface overflow".to_owned())
        })?;
        let mut crop_extra_bytes = 0usize;
        let mut vt_crop_inflight_bytes = 0usize;
        // Beyond the ordinary decode queues, each standalone helper can
        // retain a small number of out-of-order pictures. Bound their sum.
        let video_count = scene.layers.iter().filter(|l| matches!(l.content, Content::Video { .. })).count();
        let reorder_budget = (96 * 1024 * 1024) / video_count.max(1);
        let surfaces = scene
            .layers
            .iter()
            .map(|l| {
                if device_video && matches!(l.content, Content::Video { .. }) {
                    Ok(Pixels::DeviceVideo(None))
                } else {
                    prepare(
                        l,
                        ffmpeg,
                        decoder,
                        reverse_budget,
                        reorder_budget,
                        prefetch,
                        retained_bytes,
                        &mut crop_extra_bytes,
                        &mut vt_crop_inflight_bytes,
                    )
                }
            })
            .collect::<Result<Vec<_>>>()?;
        let rasterizations = surfaces.len();
        let frame = if device_video {
            Vec::new()
        } else {
            vec![0; scene.width * scene.height * 3]
        };
        let cursors = vec![0; surfaces.len()];
        Ok(Self {
            scene,
            surfaces,
            masks,
            cursors,
            frame,
            previous: None,
            rasterizations,
            composites: 0,
        })
    }

    /// Strictly increasing frame requests from the export loop; unchanged frames
    /// reuse their RGB buffer instead of re-compositing unchanged content.
    pub fn render(&mut self, frame: usize) -> Result<&[u8]> {
        let mut active = Vec::with_capacity(self.scene.layers.len());
        for (i, l) in self.scene.layers.iter().enumerate() {
            while self.cursors[i] + 1 < l.states.len()
                && l.states[self.cursors[i] + 1].frame <= frame
            {
                self.cursors[i] += 1;
            }
            active.push(if frame >= l.start && frame < l.end {
                Some(self.cursors[i])
            } else {
                None
            });
        }
        let has_dynamic = self.scene.layers.iter().zip(&active).any(|(l, state)| {
            state.is_some()
                && match &l.content {
                    Content::Video { .. } => true,
                    Content::Text { captions, .. } => !captions.is_empty(),
                    _ => false,
                }
        });
        if self.previous.as_ref() == Some(&active) && !has_dynamic {
            return Ok(&self.frame);
        }
        for (index, state) in active.iter().enumerate() {
            if state.is_some() {
                advance_video(&self.scene.layers[index], &mut self.surfaces[index], frame)?;
                advance_caption(&self.scene.layers[index], &mut self.surfaces[index], frame)?;
            }
        }
        reset_frame(&mut self.frame, self.scene.background);
        for (i, state) in active.iter().enumerate() {
            if let Some(index) = state {
                draw(
                    &mut self.frame,
                    self.scene.width,
                    self.scene.height,
                    &self.scene.layers[i],
                    &self.surfaces[i],
                    &self.scene.layers[i].states[*index],
                    self.masks[i].as_ref(),
                );
            }
        }
        self.previous = Some(active);
        self.composites += 1;
        Ok(&self.frame)
    }

    pub fn write_frames(&mut self, writer: &mut impl Write) -> Result<()> {
        self.write_rgb_window(writer, 0..self.scene.frames)
    }

    pub fn write_rgb_window(
        &mut self,
        writer: &mut impl Write,
        window: std::ops::Range<usize>,
    ) -> Result<()> {
        if window.is_empty() || window.end > self.scene.frames {
            return Err("Invalid RGB frame window".into());
        }
        for frame in window {
            writer
                .write_all(self.render(frame)?)
                .map_err(|e| format!("Frame stream closed: {e}"))?;
        }
        writer.flush().map_err(|e| e.to_string())
    }
}

/// Registers only fonts explicitly named by the compiled scene. The text
/// engine's process-wide database is safe to reuse, but each scene verifies
/// that resolution still selects the exact bytes it declared.
fn register_scene_fonts(scene: &Scene) -> Result<()> {
    let mut total_bytes = 0_u64;
    let mut registered: HashMap<std::path::PathBuf, (Vec<u8>, Vec<filmcraft_text::FaceId>)> =
        HashMap::new();
    for layer in &scene.layers {
        let Content::Text {
            family,
            style,
            font_path,
            font_weight,
            font_italic,
            font_fallbacks,
            ..
        } = &layer.content
        else {
            continue;
        };
        for selection in text_font_selections(
            family,
            style,
            font_path,
            *font_weight,
            *font_italic,
            font_fallbacks,
        ) {
            let Some(path) = selection.font_path else {
                continue;
            };
            let canonical = std::fs::canonicalize(&path)
                .map_err(|error| format!("Cannot resolve native font for {}: {error}", layer.id))?;
            if registered.contains_key(&canonical) {
                continue;
            }
            let metadata = std::fs::metadata(&canonical)
                .map_err(|error| format!("Cannot inspect native font for {}: {error}", layer.id))?;
            if !metadata.is_file() || metadata.len() > MAX_FONT_BYTES {
                return Err(format!(
                    "Native font exceeds the 32 MiB file limit: {}",
                    layer.id
                ));
            }
            let mut bytes = Vec::with_capacity(metadata.len() as usize);
            std::fs::File::open(&canonical)
                .map_err(|error| format!("Cannot open native font for {}: {error}", layer.id))?
                .take(MAX_FONT_BYTES + 1)
                .read_to_end(&mut bytes)
                .map_err(|error| format!("Cannot read native font for {}: {error}", layer.id))?;
            if bytes.len() as u64 > MAX_FONT_BYTES {
                return Err(format!(
                    "Native font exceeds the 32 MiB file limit: {}",
                    layer.id
                ));
            }
            total_bytes = total_bytes.saturating_add(bytes.len() as u64);
            if total_bytes > MAX_FONT_TOTAL_BYTES {
                return Err("Native scene fonts exceed the 128 MiB aggregate limit".into());
            }
            let faces = filmcraft_text::fonts::add_font_data(bytes.clone());
            if faces.is_empty() {
                return Err(format!(
                    "Native font is not a supported SFNT font: {}",
                    layer.id
                ));
            }
            registered.insert(canonical, (bytes, faces));
        }
    }
    for layer in &scene.layers {
        let Content::Text {
            family,
            style,
            font_path,
            font_weight,
            font_italic,
            font_fallbacks,
            ..
        } = &layer.content
        else {
            continue;
        };
        for selection in text_font_selections(
            family,
            style,
            font_path,
            *font_weight,
            *font_italic,
            font_fallbacks,
        ) {
            let known = filmcraft_text::fonts::all_faces()
                .iter()
                .any(|face| face.info.family.eq_ignore_ascii_case(&selection.family));
            if !known {
                return Err(format!(
                    "Native font selection does not exactly match the declared face: {}",
                    layer.id
                ));
            }
            let resolved = filmcraft_text::fonts::resolve(&selection.family, &selection.style);
            let face = filmcraft_text::fonts::face(resolved.face);
            if resolved.missing
                || resolved.synth_bold
                || resolved.synth_italic
                || !face.info.family.eq_ignore_ascii_case(&selection.family)
            {
                return Err(format!(
                    "Native font selection does not exactly match the declared face: {}",
                    layer.id
                ));
            }
            if let Some(weight) = selection.font_weight {
                let italic = selection.font_italic.ok_or_else(|| {
                    format!("Incomplete explicit native font selection: {}", layer.id)
                })?;
                if !supported_explicit_font_weight(weight) {
                    return Err(format!(
                        "Native font has unsupported explicit weight: {}",
                        layer.id
                    ));
                }
                // FilmCraft resolves the requested family/style first. Check
                // its OS/2-derived metadata exactly so an explicit bundled or
                // local weight never silently selects a nearby face.
                if face.info.weight != weight || face.info.italic != italic {
                    return Err(format!(
                        "Native font selection does not exactly match the declared face: {}",
                        layer.id
                    ));
                }
            }
            if let Some(path) = selection.font_path {
                let canonical = std::fs::canonicalize(path).map_err(|error| {
                    format!("Cannot resolve native font for {}: {error}", layer.id)
                })?;
                let (bytes, face_ids) = registered
                    .get(&canonical)
                    .ok_or_else(|| format!("Native font was not registered: {}", layer.id))?;
                if !face_ids.contains(&resolved.face)
                    && face.data().as_deref() != Some(bytes.as_slice())
                {
                    return Err(format!(
                        "Native font selection does not exactly match the declared face: {}",
                        layer.id
                    ));
                }
            }
        }
    }
    // Validate every planned string before surfaces or frames are created.
    // This avoids partial exports that discover a later caption cue is tofu.
    for layer in &scene.layers {
        let Content::Text {
            text,
            family,
            style,
            font_fallbacks,
            captions,
            ..
        } = &layer.content
        else {
            continue;
        };
        require_glyph_coverage(&layer.id, family, style, font_fallbacks, text, captions)?;
    }
    Ok(())
}

/// Native rendering never asks the reviewed text library to discover system
/// fonts. It resolves only a previously bundled or explicitly registered face,
/// then reports the first unsupported Unicode scalar deterministically.
fn require_glyph_coverage(
    layer: &str,
    family: &str,
    style: &str,
    fallbacks: &[FontFallback],
    text: &str,
    captions: &[CaptionSample],
) -> Result<()> {
    let check = |source: &str, index: Option<usize>| -> Result<()> {
        let base = TextStyle {
            family: family.into(),
            style: style.into(),
            ..Default::default()
        };
        font_fallback_runs(layer, family, style, fallbacks, source, index, &base).map(|_| ())
    };
    if captions.is_empty() {
        return check(text, None);
    }
    let mut checked_base = false;
    for (index, sample) in captions.iter().enumerate() {
        if sample.text.is_empty() && sample.visible.is_some() {
            if !checked_base {
                check(text, Some(index))?;
                checked_base = true;
            }
        } else {
            check(&sample.text, Some(index))?;
        }
    }
    Ok(())
}

/// Return rich-layout runs for the first explicitly selected face that covers
/// each protected cluster. The text engine may itself have broader fallback
/// facilities, but precomputing these runs keeps Kavio's result confined to
/// the declared CSS stack.
fn font_fallback_runs(
    layer: &str,
    family: &str,
    style: &str,
    fallbacks: &[FontFallback],
    source: &str,
    sample: Option<usize>,
    base_style: &TextStyle,
) -> Result<Vec<StyleRun>> {
    let mut faces = Vec::with_capacity(fallbacks.len() + 1);
    for selection in std::iter::once((family, style)).chain(
        fallbacks
            .iter()
            .map(|fallback| (fallback.family.as_str(), fallback.style.as_str())),
    ) {
        let known = filmcraft_text::fonts::all_faces()
            .iter()
            .any(|face| face.info.family.eq_ignore_ascii_case(selection.0));
        if !known {
            return Err(format!(
                "Native font family is unavailable for layer {layer}: {}",
                selection.0
            ));
        }
        let resolved = filmcraft_text::fonts::resolve(selection.0, selection.1);
        if resolved.missing || resolved.synth_bold || resolved.synth_italic {
            return Err(format!(
                "Native font family is unavailable for layer {layer}: {}",
                selection.0
            ));
        }
        faces.push((
            selection.0,
            selection.1,
            filmcraft_text::fonts::face(resolved.face),
        ));
    }
    let characters: Vec<_> = source.char_indices().collect();
    let mut assigned = Vec::with_capacity(characters.len());
    let mut character_cursor = 0usize;
    for (grapheme_start, grapheme) in UnicodeSegmentation::grapheme_indices(source, true) {
        debug_assert_eq!(characters[character_cursor].0, grapheme_start);
        let grapheme_end = grapheme_start + grapheme.len();
        let mut next = character_cursor;
        while next < characters.len() && characters[next].0 < grapheme_end {
            next += 1;
        }
        let cluster = &characters[character_cursor..next];
        let face_index = match first_common_face(cluster, &faces, |face, character| face.2.has_char(character)) {
            Ok(Some(index)) => index,
            Ok(None) => assigned.last().map_or(0, |(_, _, index)| *index),
            Err(FaceSelectionError::Missing(character)) => {
                let caption = sample.map(|i| format!(" caption sample {i}")).unwrap_or_default();
                return Err(format!(
                    "Native glyph coverage error in layer {layer}{caption}: U+{:04X} is not present in declared font stack",
                    character as u32
                ));
            }
            Err(FaceSelectionError::NoCommon) => {
                let character = cluster.iter().find_map(|(_, character)|
                    (!is_non_glyph_shaping_character(*character)).then_some(*character)
                ).expect("protected cluster has a required scalar");
                let caption = sample.map(|i| format!(" caption sample {i}")).unwrap_or_default();
                return Err(format!(
                    "Native font fallback cannot split a grapheme in layer {layer}{caption}; no declared face covers protected cluster beginning U+{:04X}",
                    character as u32
                ));
            }
        };
        assigned.extend(cluster.iter().map(|(offset, character)| (*offset, character.len_utf8(), face_index)));
        character_cursor = next;
    }
    let mut runs = Vec::new();
    let mut start: Option<usize> = None;
    let mut active = 0usize;
    for (offset, length, face_index) in assigned {
        if face_index != active {
            if let Some(range_start) = start.take() {
                let fallback = &fallbacks[active - 1];
                let mut style = base_style.clone();
                style.family = fallback.family.clone();
                style.style = fallback.style.clone();
                runs.push(StyleRun {
                    range: range_start..offset,
                    style,
                });
            }
            active = face_index;
            if active != 0 {
                start = Some(offset);
            }
        }
        if active != 0 && start.is_none() {
            start = Some(offset);
        }
        if active != 0 && offset + length == source.len() {
            let fallback = &fallbacks[active - 1];
            let mut style = base_style.clone();
            style.family = fallback.family.clone();
            style.style = fallback.style.clone();
            runs.push(StyleRun {
                range: start.take().unwrap_or(offset)..source.len(),
                style,
            });
        }
    }
    Ok(runs)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum FaceSelectionError {
    Missing(char),
    NoCommon,
}

fn first_common_face<T>(
    cluster: &[(usize, char)],
    faces: &[T],
    covers: impl Fn(&T, char) -> bool,
) -> std::result::Result<Option<usize>, FaceSelectionError> {
    if !cluster
        .iter()
        .any(|(_, character)| !is_non_glyph_shaping_character(*character))
    {
        return Ok(None);
    }
    if let Some(index) = faces
        .iter()
        .position(|face| cluster.iter().all(|(_, character)| {
            is_non_glyph_shaping_character(*character) || covers(face, *character)
        }))
    {
        return Ok(Some(index));
    }
    for (_, character) in cluster {
        if !is_non_glyph_shaping_character(*character)
            && !faces.iter().any(|face| covers(face, *character))
        {
            return Err(FaceSelectionError::Missing(*character));
        }
    }
    Err(FaceSelectionError::NoCommon)
}

/// Format controls do not need an outline. Treating them as missing glyphs
/// would reject valid RTL and emoji sequences before their visible scalars are
/// checked against the declared face.
fn is_non_glyph_shaping_character(character: char) -> bool {
    character.is_control()
        || matches!(character, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
            | '\u{2060}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
        || matches!(character as u32, 0xfe00..=0xfe0f | 0xe0100..=0xe01ef | 0xe0000..=0xe007f)
}

fn software_prefetch_admission(
    scene: &Scene,
    decoder: Decoder,
    device_video: bool,
) -> Result<bool> {
    let requested = std::env::var("KAVIO_SOFTWARE_PREFETCH").as_deref() == Ok("1");
    software_prefetch_admission_for(scene, decoder, device_video, requested)
}

fn software_prefetch_admission_for(
    scene: &Scene,
    decoder: Decoder,
    device_video: bool,
    requested: bool,
) -> Result<bool> {
    if !requested {
        return Ok(false);
    }
    if decoder != Decoder::Software || device_video {
        return Err("Software prefetch requires the CPU software decoder".into());
    }
    let mut retained = 0usize;
    let mut forward_video = 0usize;
    for layer in &scene.layers {
        let bytes = layer
            .width
            .checked_mul(layer.height)
            .and_then(|pixels| pixels.checked_mul(4))
            .ok_or("Native prefetch surface overflow")?;
        retained = retained
            .checked_add(bytes)
            .ok_or("Native prefetch surface overflow")?;
        if matches!(
            layer.content,
            Content::Video {
                reverse_frames: None,
                looped: false,
                ..
            }
        ) {
            forward_video = forward_video
                .checked_add(bytes)
                .ok_or("Native prefetch surface overflow")?;
        }
    }
    if forward_video == 0 {
        return Err("Software prefetch requires at least one forward video layer".into());
    }
    if retained
        .checked_add(forward_video)
        .is_none_or(|bytes| bytes > MAX_SURFACE_BYTES)
    {
        return Err("Software prefetch exceeds the 256 MiB retained-surface limit".into());
    }
    Ok(true)
}

#[cfg(test)]
fn rasterize_rect(
    width: usize,
    height: usize,
    fill: [u8; 4],
    radius: f32,
    stroke: Option<&ShapeStroke>,
) -> Vec<u8> {
    rasterize_panel(width, height, fill, radius, stroke, None)
}

fn rasterize_panel(
    width: usize,
    height: usize,
    fill: [u8; 4],
    radius: f32,
    stroke: Option<&ShapeStroke>,
    gradient: Option<&gradient::Gradient>,
) -> Vec<u8> {
    let sampler = gradient.map(|paint| paint.sampler(width, height));
    let mut pixels = vec![0; width * height * 4];
    let outer_radius = radius.min(width.min(height) as f32 * 0.5);
    let inset = stroke.map_or(0.0, |value| value.width);
    let inner_width = (width as f32 - 2.0 * inset).max(0.0);
    let inner_height = (height as f32 - 2.0 * inset).max(0.0);
    let inner_radius = (outer_radius - inset)
        .max(0.0)
        .min(inner_width.min(inner_height) * 0.5);
    for y in 0..height {
        for x in 0..width {
            let offset = (y * width + x) * 4;
            let fill = sampler.as_ref().map_or(fill, |sample| sample(x, y));
            // A central strip of the inner box is entirely fill. Avoid 16 samples
            // per pixel on large panels, including their straight interior edges.
            let (left, top) = (x as f32 - inset, y as f32 - inset);
            let (right, bottom) = (inner_width - left - 1.0, inner_height - top - 1.0);
            let (dx, dy) = (left.min(right), top.min(bottom));
            if dx >= 0.0 && dy >= 0.0 && dx.max(dy) >= inner_radius {
                pixels[offset..offset + 4].copy_from_slice(&fill);
                continue;
            }
            let mut outer_coverage = 0u8;
            let mut stroke_coverage = 0u8;
            for sy in 0..4 {
                for sx in 0..4 {
                    let px = x as f32 + (sx as f32 + 0.5) * 0.25;
                    let py = y as f32 + (sy as f32 + 0.5) * 0.25;
                    if !inside_rounded_rect(
                        px,
                        py,
                        0.0,
                        0.0,
                        width as f32,
                        height as f32,
                        outer_radius,
                    ) {
                        continue;
                    }
                    outer_coverage += 1;
                    if inset > 0.0
                        && !inside_rounded_rect(
                            px,
                            py,
                            inset,
                            inset,
                            inner_width,
                            inner_height,
                            inner_radius,
                        )
                    {
                        stroke_coverage += 1;
                    }
                }
            }
            if outer_coverage == 0 {
                continue;
            }
            // Composite the border over the fill within the covered samples,
            // then apply the outer coverage exactly once to their combined alpha.
            let mut pixel = fill;
            if let Some(border) = stroke.filter(|_| stroke_coverage > 0) {
                let [r, g, b, alpha] = border.color;
                composite_straight(
                    &mut pixel,
                    r,
                    g,
                    b,
                    alpha as f32 / 255.0 * stroke_coverage as f32 / outer_coverage as f32,
                );
            }
            pixel[3] = ((pixel[3] as u16 * outer_coverage as u16 + 8) / 16) as u8;
            pixels[offset..offset + 4].copy_from_slice(&pixel);
        }
    }
    pixels
}

fn inside_rounded_rect(
    x: f32,
    y: f32,
    left: f32,
    top: f32,
    width: f32,
    height: f32,
    radius: f32,
) -> bool {
    if x < left || y < top || x >= left + width || y >= top + height {
        return false;
    }
    if radius <= 0.0 {
        return true;
    }
    let center_x = x.max(left + radius).min(left + width - radius);
    let center_y = y.max(top + radius).min(top + height - radius);
    let dx = x - center_x;
    let dy = y - center_y;
    dx * dx + dy * dy <= radius * radius
}

fn animated_crop(crop: Option<&VideoCrop>) -> bool {
    crop.is_some_and(|crop| !crop.samples.is_empty())
}

/// Mirror `KavioPendingLimit` in the standalone helpers. The coordinator
/// supplies the same per-video reorder budget through the child environment,
/// so admission cannot accept more retained decoder pictures than the helper.
fn videotoolbox_pending_limit(
    frame_bytes: usize,
    depth: usize,
    reorder_budget: usize,
) -> Result<usize> {
    if frame_bytes == 0 {
        return Err("VideoToolbox queue surface overflow".into());
    }
    let extra = (reorder_budget / frame_bytes).min(3);
    depth
        .checked_add(extra)
        .map(|limit| limit.min(7))
        .ok_or("VideoToolbox queue surface overflow".into())
}

/// A sync helper retains its bounded presentation queue. Async additionally
/// owns one Metal target per decode depth and one shared readback surface.
fn videotoolbox_crop_queue_bytes(
    width: usize,
    height: usize,
    asynchronous: bool,
    reorder_budget: usize,
) -> Result<usize> {
    let bytes = width
        .checked_mul(height)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or("VideoToolbox crop queue surface overflow")?;
    let pixels = width
        .checked_mul(height)
        .ok_or("VideoToolbox crop queue surface overflow")?;
    let depth: usize = if asynchronous {
        if pixels > 2_073_600 { 2 } else { 4 }
    } else {
        1
    };
    let pending = videotoolbox_pending_limit(bytes, depth, reorder_budget)?;
    let surfaces = if asynchronous {
        pending
            .checked_add(depth)
            .and_then(|count| count.checked_add(1))
    } else {
        Some(pending)
    }
        .ok_or("VideoToolbox crop queue surface overflow")?;
    bytes
        .checked_mul(surfaces)
        .ok_or("VideoToolbox crop queue surface overflow".into())
}

fn probe_input_dimensions(path: &str) -> Result<(usize, usize)> {
    let probe = std::env::var("KAVIO_FFPROBE_PATH").unwrap_or_else(|_| "ffprobe".into());
    let mut child = Command::new(probe)
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height:stream_tags=rotate:stream_side_data=rotation",
            "-of",
            "json",
            path,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Native video sizing requires ffprobe: {error}"))?;
    let mut text = String::new();
    child
        .stdout
        .take()
        .ok_or("Missing ffprobe stdout")?
        .take(1024)
        .read_to_string(&mut text)
        .map_err(|e| e.to_string())?;
    if !child.wait().map_err(|e| e.to_string())?.success() || text.len() >= 1024 {
        return Err("Animated native crop could not inspect local video dimensions".into());
    }
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| "Animated native crop received invalid ffprobe metadata")?;
    let streams = value
        .get("streams")
        .and_then(serde_json::Value::as_array)
        .ok_or("Animated native crop received no video stream")?;
    let stream = streams
        .first()
        .ok_or("Animated native crop received no video stream")?;
    let source_width = stream
        .get("width")
        .and_then(serde_json::Value::as_u64)
        .and_then(|value| usize::try_from(value).ok())
        .ok_or("Animated native crop received invalid width")?;
    let source_height = stream
        .get("height")
        .and_then(serde_json::Value::as_u64)
        .and_then(|value| usize::try_from(value).ok())
        .ok_or("Animated native crop received invalid height")?;
    // FFmpeg autorotates software inputs. The VideoToolbox helpers apply
    // the same orientation before returning RGBA, so all downstream sizing
    // and crop focus use display coordinates, never the encoded raster.
    let rotation = stream.get("side_data_list")
        .and_then(serde_json::Value::as_array)
        .and_then(|items| items.iter().find_map(|item| item.get("rotation")))
        .or_else(|| stream.get("tags").and_then(|tags| tags.get("rotate")));
    let degrees = match rotation {
        None => 0.0,
        Some(value) => value.as_f64()
            .or_else(|| value.as_str().and_then(|text| text.parse::<f64>().ok()))
            .ok_or("Invalid video rotation metadata")?,
    };
    if source_width == 0 || source_height == 0 || !degrees.is_finite()
        || degrees.rem_euclid(90.0) != 0.0
    {
        return Err("Native video sizing requires a right-angle rotation and valid dimensions".into());
    }
    if degrees.rem_euclid(180.0) == 90.0 {
        Ok((source_height, source_width))
    } else {
        Ok((source_width, source_height))
    }
}

fn probe_cover_dimensions(path: &str, width: usize, height: usize) -> Result<(usize, usize)> {
    let (source_width, source_height) = probe_input_dimensions(path)?;
    let (decoded_width, decoded_height) = if source_width
        .checked_mul(height)
        .ok_or("Animated crop dimension overflow")?
        >= source_height
            .checked_mul(width)
            .ok_or("Animated crop dimension overflow")?
    {
        (
            (source_width
                .checked_mul(height)
                .ok_or("Animated crop dimension overflow")?
                + source_height
                - 1)
                / source_height,
            height,
        )
    } else {
        (
            width,
            (source_height
                .checked_mul(width)
                .ok_or("Animated crop dimension overflow")?
                + source_width
                - 1)
                / source_width,
        )
    };
    pixel_count(decoded_width, decoded_height)?;
    Ok((decoded_width, decoded_height))
}

fn prepare_asset_masks(scene: &Scene, ffmpeg: &str) -> Result<Vec<Option<transitions::MaskCoverage>>> {
    scene.layers.iter().map(|layer| {
        let asset = layer.states.iter().find_map(|state| {
            state.effects.as_ref()?.mask.as_ref()?.asset_source()
        });
        let Some((path, mode, invert)) = asset else {
            return Ok(None);
        };
        let expected = layer.width
            .checked_mul(layer.height)
            .and_then(|pixels| pixels.checked_mul(4))
            .ok_or("Native asset mask surface overflow")?;
        let filter = format!("scale={}:{}:flags=bilinear,format=rgba", layer.width, layer.height);
        let mut child = Command::new(ffmpeg)
            .args([
                "-v", "error", "-nostdin", "-threads", "1", "-filter_threads", "1",
                "-protocol_whitelist", "file,pipe", "-max_pixels", "8294400", "-max_alloc", "268435456",
                "-i", path, "-vf", &filter, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("Cannot start native asset-mask decoder for {}: {error}", layer.id))?;
        let mut rgba = Vec::with_capacity(expected);
        let read = child
            .stdout
            .take()
            .ok_or("Missing native asset-mask decoder stdout")?
            .take((expected + 1) as u64)
            .read_to_end(&mut rgba);
        if read.is_err() || rgba.len() != expected {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("Native asset mask decode failed or exceeded its budget: {}", layer.id));
        }
        if !child.wait().map_err(|error| error.to_string())?.success() {
            return Err(format!("Native asset mask decode failed: {}", layer.id));
        }
        let pixels = rgba_mask_coverage(&rgba, mode, invert);
        Ok(Some(transitions::MaskCoverage { pixels, width: layer.width, height: layer.height }))
    }).collect()
}

fn rgba_mask_coverage(rgba: &[u8], mode: &str, invert: bool) -> Vec<u8> {
    rgba.chunks_exact(4).map(|pixel| {
        let alpha = pixel[3] as f32 / 255.0;
        let coverage = match mode {
            "alpha" => alpha,
            "luminance" => alpha * (0.2126 * pixel[0] as f32 + 0.7152 * pixel[1] as f32 + 0.0722 * pixel[2] as f32) / 255.0,
            _ => 0.0,
        };
        let coverage = (coverage * 255.0).round() as u8;
        if invert { 255 - coverage } else { coverage }
    }).collect()
}

fn prepare(
    l: &Layer,
    ffmpeg: &str,
    decoder: Decoder,
    reverse_budget: usize,
    reorder_budget: usize,
    prefetch: bool,
    retained_bytes: usize,
    crop_extra_bytes: &mut usize,
    vt_crop_inflight_bytes: &mut usize,
) -> Result<Pixels> {
    match &l.content {
        Content::Rect {
            color,
            radius,
            stroke,
            gradient,
        } => {
            if *radius == 0.0 && stroke.is_none() && gradient.is_none() {
                Ok(Pixels::Solid(*color))
            } else {
                Ok(Pixels::Rgba(rasterize_panel(
                    l.width,
                    l.height,
                    *color,
                    *radius,
                    stroke.as_ref(),
                    gradient.as_ref(),
                )))
            }
        }
        Content::Image { path, fit } => {
            if !std::path::Path::new(path).is_absolute() || !std::path::Path::new(path).is_file() {
                return Err(format!("Image must be a local absolute file: {}", l.id));
            }
            let metadata = std::fs::metadata(path).map_err(|e| e.to_string())?;
            if metadata.len() > 500 * 1024 * 1024 {
                return Err(format!("Image exceeds 500 MiB: {}", l.id));
            }
            let (w, h) = (l.width, l.height);
            let filter = rgba_fit_filter(fit, w, h)?;
            let mut child = Command::new(ffmpeg)
                .args([
                    "-v",
                    "error",
                    "-nostdin",
                    // A scene can hold eight decoders. Keep their aggregate
                    // CPU use bounded instead of letting FFmpeg choose a full
                    // thread pool per source.
                    "-threads",
                    "1",
                    "-filter_threads",
                    "1",
                    "-protocol_whitelist",
                    "file,pipe",
                    "-max_pixels",
                    "8294400",
                    "-max_alloc",
                    "268435456",
                    "-i",
                    path,
                    "-vf",
                    &filter,
                    "-frames:v",
                    "1",
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "rgba",
                    "pipe:1",
                ])
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?;
            let expected = w * h * 4;
            let mut data = Vec::with_capacity(expected);
            let read = child
                .stdout
                .take()
                .ok_or("Missing decoder stdout")?
                .take((expected + 1) as u64)
                .read_to_end(&mut data);
            if read.is_err() || data.len() != expected {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "Image decode failed or exceeded its budget: {}",
                    l.id
                ));
            }
            if !child.wait().map_err(|e| e.to_string())?.success() {
                return Err(format!("Image decode failed: {}", l.id));
            }
            Ok(Pixels::Rgba(data))
        }
        Content::Video {
            path,
            fit,
            fps,
            reverse_frames,
            looped,
            crop,
            ..
        } => {
            let (w, h) = (l.width, l.height);
            let dynamic_crop = animated_crop(crop.as_ref());
            if decoder == Decoder::VideoToolbox {
                if crop.is_some() && fit != "cover" {
                    return Err("VideoToolbox subject crop requires cover fitting".into());
                }
                // Standalone VideoToolbox only receives source-sized output.
                // Keep the layer-sized fast path when it already matches, but
                // otherwise retain one bounded source frame and reframe it on
                // the CPU after deterministic source-time selection.
                let (source_width, source_height) = probe_input_dimensions(path)?;
                if reverse_frames.is_some() || *looped {
                    if source_width > 3840 || source_height > 3840 {
                        return Err("VideoToolbox reverse source exceeds 3840 pixels per edge".into());
                    }
                    if source_width
                        .checked_mul(source_height)
                        .is_none_or(|pixels| pixels > MAX_PIXELS)
                    {
                        return Err("VideoToolbox reverse source exceeds 8,294,400 pixels".into());
                    }
                    let asynchronous = std::env::var("KAVIO_VT_ASYNC").as_deref() == Ok("1");
                    *vt_crop_inflight_bytes = vt_crop_inflight_bytes
                        .checked_add(videotoolbox_crop_queue_bytes(
                            source_width,
                            source_height,
                            asynchronous,
                            reorder_budget,
                        )?)
                        .ok_or("VideoToolbox reverse queue surface overflow")?;
                    if *vt_crop_inflight_bytes > MAX_VT_CROP_INFLIGHT_BYTES {
                        return Err("VideoToolbox reverse decoder queues exceed the 256 MiB in-flight limit".into());
                    }
                    let name = if asynchronous { "kavio-vt-async" } else { "kavio-vt-decode" };
                    let helper = std::env::current_exe()
                        .map_err(|e| e.to_string())?
                        .with_file_name(name);
                    if !helper.is_file() {
                        return Err(format!(
                            "VideoToolbox decoder helper is missing beside kavio-native: {name}"
                        ));
                    }
                    return Ok(Pixels::Reverse(reverse::Window::new_videotoolbox(
                        helper.to_string_lossy().into_owned(),
                        asynchronous,
                        reorder_budget,
                        path,
                        fit.clone(),
                        *fps,
                        l,
                        reverse_budget,
                        source_width,
                        source_height,
                        crop.clone(),
                    )?));
                }
                let needs_reframe = crop.is_some() || source_width != w || source_height != h;
                let (decode_width, decode_height, source) = if needs_reframe {
                    if source_width > 3840 || source_height > 3840 {
                        return Err("VideoToolbox source exceeds 3840 pixels per edge".into());
                    }
                    let bytes = source_width
                        .checked_mul(source_height)
                        .and_then(|pixels| pixels.checked_mul(4))
                        .ok_or("VideoToolbox source surface overflow")?;
                    if source_width
                        .checked_mul(source_height)
                        .is_none_or(|pixels| pixels > MAX_PIXELS)
                    {
                        return Err("VideoToolbox source exceeds 8,294,400 pixels".into());
                    }
                    *crop_extra_bytes = crop_extra_bytes
                        .checked_add(bytes)
                        .ok_or("VideoToolbox source surface overflow")?;
                    if retained_bytes
                        .checked_add(*crop_extra_bytes)
                        .is_none_or(|total| total > MAX_SURFACE_BYTES)
                    {
                        return Err("VideoToolbox reframing exceeds the 256 MiB retained-surface limit".into());
                    }
                    (source_width, source_height, Some(VideoSource {
                        pixels: vec![0; bytes],
                        width: source_width,
                        height: source_height,
                    }))
                } else {
                    (w, h, None)
                };
                let asynchronous = std::env::var("KAVIO_VT_ASYNC").as_deref() == Ok("1");
                // Every standalone helper retains decoded pictures for bounded
                // presentation reordering, even when no CPU reframing is needed.
                *vt_crop_inflight_bytes = vt_crop_inflight_bytes
                    .checked_add(videotoolbox_crop_queue_bytes(
                        decode_width,
                        decode_height,
                        asynchronous,
                        reorder_budget,
                    )?)
                    .ok_or("VideoToolbox source queue surface overflow")?;
                if *vt_crop_inflight_bytes > MAX_VT_CROP_INFLIGHT_BYTES {
                    return Err("VideoToolbox decoder queues exceed the 256 MiB in-flight limit".into());
                }
                let name = if asynchronous {
                    "kavio-vt-async"
                } else {
                    "kavio-vt-decode"
                };
                let helper = std::env::current_exe()
                    .map_err(|e| e.to_string())?
                    .with_file_name(name);
                if !helper.is_file() {
                    return Err(format!(
                        "VideoToolbox decoder helper is missing beside kavio-native: {name}"
                    ));
                }
                let mut command = Command::new(helper);
                command.env("KAVIO_VT_REORDER_BYTES", reorder_budget.to_string());
                command.args([
                    "--input",
                    path,
                    "--width",
                    &decode_width.to_string(),
                    "--height",
                    &decode_height.to_string(),
                    "--fps",
                    &fps.to_string(),
                ]);
                if asynchronous {
                    command.args(["--async", "--rgba"]);
                }
                let mut child = command
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .spawn()
                    .map_err(|error| {
                        format!("Cannot start required VideoToolbox decoder: {error}")
                    })?;
                let stdout = child
                    .stdout
                    .take()
                    .ok_or("Missing VideoToolbox decoder stdout")?;
                return Ok(Pixels::Video(VideoPixels {
                    reader: VideoReader::Sync(stdout),
                    stderr: child.stderr.take(),
                    child,
                    current: vec![0; w * h * 4],
                    decoded: None,
                    width: decode_width,
                    height: decode_height,
                    source,
                }));
            }
            let (decode_width, decode_height) = if dynamic_crop {
                let dimensions = probe_cover_dimensions(path, w, h)?;
                let bytes = dimensions
                    .0
                    .checked_mul(dimensions.1)
                    .and_then(|pixels| pixels.checked_mul(4))
                    .ok_or("Animated crop surface overflow")?;
                let buffers = if prefetch { 2 } else { 1 };
                *crop_extra_bytes = crop_extra_bytes
                    .checked_add(
                        bytes
                            .checked_mul(buffers)
                            .ok_or("Animated crop surface overflow")?,
                    )
                    .ok_or("Animated crop surface overflow")?;
                if retained_bytes
                    .checked_add(*crop_extra_bytes)
                    .is_none_or(|total| total > MAX_SURFACE_BYTES)
                {
                    return Err(
                        "Animated native crop exceeds the 256 MiB retained-surface limit".into(),
                    );
                }
                dimensions
            } else {
                (w, h)
            };
            if fit == "none" && crop.is_some() {
                return Err("Native fit none does not support subject crop; select cover fitting".into());
            }
            let fit_filter = match fit.as_str() {
                "cover" if dynamic_crop => format!("scale={decode_width}:{decode_height}"),
                "cover" => {
                    let crop_filter = crop.as_ref().map_or_else(
                        || format!("crop={w}:{h}"),
                        |crop| subject_cover_filter(w, h, crop),
                    );
                    format!("scale={w}:{h}:force_original_aspect_ratio=increase,{crop_filter}")
                }
                _ => rgba_fit_filter(fit, w, h)?,
            };
            if reverse_frames.is_some() || *looped {
                return Ok(Pixels::Reverse(reverse::Window::new(
                    ffmpeg,
                    path,
                    fit_filter,
                    *fps,
                    l,
                    reverse_budget,
                    decode_width,
                    decode_height,
                    dynamic_crop.then(|| crop.as_ref().unwrap().clone()),
                )?));
            }
            // Match Kavio's FFmpeg timeline contract. Reset source timestamps
            // before sampling so a local offset does not inherit container
            // start time, and retain the terminal sample deterministically.
            let filter = format!(
                "setpts=PTS-STARTPTS,fps={fps}:start_time=0:round=up:eof_action=pass,{fit_filter},format=rgba"
            );
            let mut child = Command::new(ffmpeg)
                .args([
                    "-v",
                    "error",
                    "-nostdin",
                    "-protocol_whitelist",
                    "file,pipe",
                    "-max_pixels",
                    "8294400",
                    "-max_alloc",
                    "268435456",
                    "-i",
                    path,
                    "-an",
                    "-vf",
                    &filter,
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "rgba",
                    "pipe:1",
                ])
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?;
            let stdout = child.stdout.take().ok_or("Missing video decoder stdout")?;
            Ok(Pixels::Video(VideoPixels {
                child,
                reader: if prefetch {
                    VideoReader::Prefetch(Prefetch::start(stdout, decode_width * decode_height * 4))
                } else {
                    VideoReader::Sync(stdout)
                },
                stderr: None,
                current: vec![0; w * h * 4],
                decoded: None,
                width: decode_width,
                height: decode_height,
                source: dynamic_crop.then(|| VideoSource {
                    pixels: vec![0; decode_width * decode_height * 4],
                    width: decode_width,
                    height: decode_height,
                }),
            }))
        }
        Content::Text {
            text,
            family,
            style,
            font_fallbacks,
            size,
            color,
            align,
            line_height,
            letter_spacing,
            background,
            padding,
            stroke,
            shadow,
            gradient,
            wrap,
            rtl,
            max_lines,
            max_chars_per_line,
            captions,
            ..
        } => {
            if !captions.is_empty() {
                return Ok(Pixels::Caption(CaptionPixels {
                    samples: captions.clone(),
                    rendered: None,
                    current: background_pixels(l.width, l.height, *background),
                    layouts: CaptionLayoutCache::default(),
                }));
            }
            if !size.is_finite()
                || *size < 1.0
                || *size > 512.0
                || text.len() > 16_384
                || !letter_spacing.is_finite()
                || letter_spacing.abs() > 512.0
                || line_height.is_some_and(|v| !v.is_finite() || !(0.5..=10.0).contains(&v))
            {
                return Err(format!("Text exceeds native limits: {}", l.id));
            }
            let st = TextStyle {
                family: family.clone(),
                style: style.clone(),
                size: *size,
                tracking: *letter_spacing * 1000.0 / size,
                ..Default::default()
            };
            let face = filmcraft_text::fonts::resolve(family, style);
            let font = filmcraft_text::fonts::face(face.face);
            let metrics = font.metrics(*size);
            let natural = metrics.ascent + metrics.descent + metrics.line_gap;
            let line_pixels = line_height.map_or(natural, |v| v * size);
            // CSS splits the line box's extra leading above/below the font.
            let baseline_offset = line_height.map_or(metrics.line_gap * 0.5, |_| {
                css_baseline_offset(metrics.ascent, metrics.descent, line_pixels)
            });
            let wrap = wrap.unwrap_or(true);
            let text_width = effective_text_width(
                l.width as f32 - 2.0 * *padding,
                *max_chars_per_line,
                &st,
            )?;
            let ps = ParagraphStyle {
                width: wrap.then_some(text_width),
                height: wrap.then_some(l.height as f32 - 2.0 * *padding),
                rtl: *rtl,
                leading: line_height.map_or(0.0, |v| v * size - natural),
                align: match align.as_str() {
                    "left" => Align::Left,
                    "center" => Align::Center,
                    "right" => Align::Right,
                    _ => return Err("Unsupported text alignment".into()),
                },
                ..Default::default()
            };
            let mut layout = layout_with_line_limit(text, &ps, *max_lines, |source, paragraph| {
                let runs = font_fallback_runs(
                    &l.id,
                    family,
                    style,
                    font_fallbacks,
                    source,
                    None,
                    &st,
                )?;
                Ok(filmcraft_text::layout_rich(source, &st, &runs, paragraph))
            })?;
            if layout.overflow
                || (max_lines.is_some() && !layout_fits_paragraph_height(&layout, &ps))
                || (wrap
                    && layout
                        .lines
                        .iter()
                        .any(|line| line.width > text_width + 0.5))
            {
                return Err(format!(
                    "Text does not fit its explicit native box: {}",
                    l.id
                ));
            }
            let text_origin = if wrap {
                filmcraft_text::render::at(*padding, *padding + baseline_offset)
            } else {
                no_wrap_text_origin(
                    *padding,
                    text_width,
                    align,
                    metrics.ascent,
                    baseline_offset,
                )?
            };
            if !wrap {
                validate_no_wrap_text_layout(
                    &layout,
                    text_width,
                    l.height,
                    *padding,
                    &text_origin,
                    line_pixels,
                    baseline_offset,
                    "Text",
                )
                .map_err(|error| format!("{error}: {}", l.id))?;
            }
            if layout.glyphs.iter().any(|g| snap_glyph_x(g.x, text_origin[4]) != g.x) {
                for glyph in &mut Arc::make_mut(&mut layout).glyphs {
                    glyph.x = snap_glyph_x(glyph.x, text_origin[4]);
                }
            }
            let bounds = filmcraft_text::render::device_bounds(&layout, &text_origin);
            let mask_bytes = (bounds[2] - bounds[0] + 4.0).max(1.0) as f64
                * (bounds[3] - bounds[1] + 4.0).max(1.0) as f64
                * 4.0;
            if !mask_bytes.is_finite() || mask_bytes > MAX_SURFACE_BYTES as f64 {
                return Err(format!("Text mask exceeds native memory budget: {}", l.id));
            }
            let (mask, ox, oy) = filmcraft_text::render::rasterize(&layout, &text_origin);
            let mut pixels = vec![0; l.width * l.height * 4];
            let sampler = gradient.as_ref().map(|paint| paint.sampler(l.width, l.height));
            for y in 0..mask.h {
                for x in 0..mask.w {
                    let (dx, dy) = (x as i32 + ox, y as i32 + oy);
                    if dx >= 0 && dy >= 0 && (dx as usize) < l.width && (dy as usize) < l.height {
                        let i = (dy as usize * l.width + dx as usize) * 4;
                        let paint = sampler.as_ref().map_or(*color, |sample| sample(dx as usize, dy as usize));
                        pixels[i..i + 3].copy_from_slice(&paint[..3]);
                        pixels[i + 3] = (mask.a[y * mask.w + x] * paint[3] as f32).round() as u8;
                    }
                }
            }
            decorate_text_pixels(
                &mut pixels,
                l.width,
                l.height,
                stroke.as_ref(),
                shadow.as_ref(),
            );
            underlay_background(&mut pixels, *background);
            Ok(Pixels::Rgba(pixels))
        }
    }
}

/// Match the canonical FFmpeg subject-crop geometry. Escaped commas are
/// required inside an FFmpeg filter argument; no shell ever expands this.
fn subject_cover_filter(width: usize, height: usize, crop: &VideoCrop) -> String {
    let axis =
        |overflow: &str, focus: f32| format!("min(max(({overflow})*{focus:.8}\\,0)\\,{overflow})");
    format!(
        "crop={width}:{height}:{}:{}",
        axis("iw-ow", crop.x),
        axis("ih-oh", crop.y)
    )
}

/// Native `none` fit preserves source pixels. Crop each oversized axis first,
/// then pad each undersized axis in RGBA so the unfilled area stays transparent.
fn rgba_fit_filter(fit: &str, width: usize, height: usize) -> Result<String> {
    match fit {
        "fill" => Ok(format!("scale={width}:{height}")),
        "cover" => Ok(format!(
            "scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height}"
        )),
        "contain" => Ok(format!(
            "scale={width}:{height}:force_original_aspect_ratio=decrease,format=rgba,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black@0"
        )),
        "none" => Ok(format!(
            "format=rgba,crop='min(iw,{width})':'min(ih,{height})':floor((iw-ow)/2):floor((ih-oh)/2),pad={width}:{height}:floor((ow-iw)/2):floor((oh-ih)/2):color=black@0"
        )),
        _ => Err("Unsupported native media fit".into()),
    }
}

/// Resolve one source sample for software, VideoToolbox and device surfaces.
/// Finite loops are bounded by their explicit exclusive asset end; legacy
/// non-looping clips retain their terminal-frame hold behavior.
fn video_sample_index(layer: &Layer, frame: usize) -> Result<usize> {
    let Content::Video {
        offset_frames,
        playback_rate,
        reverse_frames,
        trim_end_frames,
        looped,
        ..
    } = &layer.content
    else {
        return Err("Expected video content".into());
    };
    let local = frame
        .checked_sub(layer.start)
        .ok_or("Video frame precedes layer start")?;
    if *looped {
        let end = trim_end_frames.ok_or("Finite video loop requires trim_end_frames")?;
        let span = end
            .checked_sub(*offset_frames)
            .filter(|span| *span > 0)
            .ok_or("Finite video loop has an empty source range")?;
        let index = match reverse_frames {
            Some(length) => length
                .checked_sub(1)
                .and_then(|last| last.checked_sub(local))
                .ok_or("Video reverse frame exceeds its declared duration")?,
            None => local,
        };
        let stepped = (index as f64 * *playback_rate).floor() as usize;
        return offset_frames
            .checked_add(stepped % span)
            .ok_or("Video source frame overflow".into());
    }
    let sample_frame = match reverse_frames {
        Some(length) => layer.start + (length - 1 - local),
        None => frame,
    };
    let target = source_frame_index(layer.start, sample_frame, *offset_frames, *playback_rate)?;
    if let Some(end) = *trim_end_frames {
        if target >= end {
            // Hold the final sample selected by the rate conversion, matching
            // the shared evaluator and FFmpeg padding after its fps filter.
            let last_tick =
                (((end - offset_frames) as f64 / playback_rate).ceil() as usize).saturating_sub(1);
            let held = source_frame_index(0, last_tick, *offset_frames, *playback_rate)?;
            return Ok(held.min(end - 1));
        }
    }
    Ok(target)
}

fn advance_video(layer: &Layer, surface: &mut Pixels, frame: usize) -> Result<()> {
    let Content::Video {
        offset_frames,
        playback_rate,
        trim_end_frames,
        looped,
        reverse_frames,
        ..
    } = &layer.content else {
        return Ok(());
    };
    let target = video_sample_index(layer, frame)?;
    if target > 216_000 {
        return Err(format!("Video decode budget exceeded: {}", layer.id));
    }
    if let Pixels::Reverse(window) = surface {
        let source_end = if *looped {
            (*trim_end_frames).ok_or("Finite video loop requires trim_end_frames")?
        } else {
            target.checked_add(1).ok_or("Reverse video source frame overflow")?
        };
        // A short clip can end before the declared loop boundary. Reverse
        // samples use the original duration even for a clipped scene.
        let window_end = if *looped {
            let last_local = reverse_frames
                .unwrap_or(layer.end - layer.start)
                .checked_sub(1)
                .ok_or("Video layer has no frames")?;
            let last_source = offset_frames
                .checked_add((last_local as f64 * *playback_rate).floor() as usize)
                .and_then(|source| source.checked_add(1))
                .ok_or("Video source frame overflow")?;
            source_end.min(last_source)
        } else {
            source_end
        };
        return window.select(
            target,
            *offset_frames,
            window_end,
            *looped && reverse_frames.is_none(),
            &layer.id,
            frame - layer.start,
        );
    }
    let Pixels::Video(video) = surface else {
        return Err("Native video surface is invalid".into());
    };
    if video.decoded.is_some_and(|decoded| decoded > target) {
        return Err(format!(
            "Native video requests must be monotonic: {}",
            layer.id
        ));
    }
    // A held source with fixed framing already owns its fitted pixels. Only
    // animated subject focus can move independently of the source clock.
    if video.decoded == Some(target)
        && !matches!(&layer.content, Content::Video { crop: Some(crop), .. } if !crop.samples.is_empty())
    {
        return Ok(());
    }
    let bytes = video.width * video.height * 4;
    while video.decoded.map_or(0, |decoded| decoded + 1) <= target {
        match &mut video.reader {
            VideoReader::Sync(stdout) => {
                let destination = video
                    .source
                    .as_mut()
                    .map_or(&mut video.current, |source| &mut source.pixels);
                if let Err(error) = stdout.read_exact(destination) {
                    let diagnostic = video
                        .stderr
                        .as_mut()
                        .map(|stderr| {
                            let mut text = String::new();
                            let _ = stderr.read_to_string(&mut text);
                            text
                        })
                        .unwrap_or_default();
                    return Err(format!(
                        "Video ended before source frame {target} for {}: {error} {diagnostic}",
                        layer.id
                    ));
                }
            }
            VideoReader::Prefetch(prefetch) => {
                let destination = if let Some(source) = &mut video.source {
                    &mut source.pixels
                } else {
                    &mut video.current
                };
                let current = std::mem::take(destination);
                *destination = prefetch.swap(current).map_err(|error| {
                    format!(
                        "Video ended before source frame {target} for {}: {error}",
                        layer.id
                    )
                })?;
            }
        }
        video.decoded = Some(video.decoded.map_or(0, |decoded| decoded + 1));
    }
    debug_assert_eq!(
        video
            .source
            .as_ref()
            .map_or(video.current.len(), |source| source.pixels.len()),
        bytes
    );
    if let Some(source) = &video.source {
        let Content::Video { fit, crop, .. } = &layer.content else {
            return Err("Video source surface is missing video settings".into());
        };
        if let Some(crop) = crop {
            let local = frame
                .checked_sub(layer.start)
                .ok_or("Video frame precedes layer start")?;
            reframe_subject_crop(
                &source.pixels,
                source.width,
                source.height,
                &mut video.current,
                layer.width,
                layer.height,
                crop_focus(crop, local),
            );
        } else {
            reframe_video_fit(
                &source.pixels,
                source.width,
                source.height,
                &mut video.current,
                layer.width,
                layer.height,
                fit,
            )?;
        }
    }
    Ok(())
}

pub(crate) fn crop_focus(crop: &VideoCrop, frame: usize) -> (f32, f32) {
    if crop.samples.is_empty() {
        return (crop.x, crop.y);
    }
    let index = crop.samples.partition_point(|sample| sample.frame <= frame);
    if index == 0 {
        let sample = &crop.samples[0];
        return (sample.x, sample.y);
    }
    if index == crop.samples.len() {
        let sample = crop.samples.last().unwrap();
        return (sample.x, sample.y);
    }
    let before = &crop.samples[index - 1];
    let after = &crop.samples[index];
    let span = (after.frame - before.frame) as f32;
    let t = (frame - before.frame) as f32 / span;
    (
        before.x + (after.x - before.x) * t,
        before.y + (after.y - before.y) * t,
    )
}

pub(crate) fn reframe_subject_crop(
    source: &[u8],
    source_width: usize,
    source_height: usize,
    output: &mut [u8],
    width: usize,
    height: usize,
    focus: (f32, f32),
) {
    // One source-space unit per output pixel is the existing software/reverse
    // path. Standalone VideoToolbox keeps source dimensions, so cover-scale
    // its crop rectangle here without changing that exact scale-one path.
    let scale = (source_width as f32 / width as f32).min(source_height as f32 / height as f32);
    let crop_width = width as f32 * scale;
    let crop_height = height as f32 * scale;
    let left = ((source_width as f32 - crop_width) * focus.0)
        .clamp(0.0, (source_width as f32 - crop_width).max(0.0));
    let top = ((source_height as f32 - crop_height) * focus.1)
        .clamp(0.0, (source_height as f32 - crop_height).max(0.0));
    for y in 0..height {
        for x in 0..width {
            let pixel = sample_rgba(
                source,
                source_width,
                source_height,
                (left + (x as f32 + 0.5) * scale).clamp(0.5, source_width as f32 - 0.5),
                (top + (y as f32 + 0.5) * scale).clamp(0.5, source_height as f32 - 0.5),
            );
            let index = (y * width + x) * 4;
            for channel in 0..4 {
                output[index + channel] = pixel[channel].round().clamp(0.0, 255.0) as u8;
            }
        }
    }
}

/// Reframe a source-sized standalone VideoToolbox picture into a layer-sized
/// CPU surface. This follows the Metal pixel-center mapping: the source
/// coordinate is `origin + (destination + 0.5) * inv_scale`. Contain and none
/// deliberately leave coordinates outside the source transparent before the
/// bilinear sampler clamps valid edge samples.
fn reframe_video_fit(
    source: &[u8],
    source_width: usize,
    source_height: usize,
    output: &mut [u8],
    width: usize,
    height: usize,
    fit: &str,
) -> Result<()> {
    if source.len() != source_width.saturating_mul(source_height).saturating_mul(4)
        || output.len() != width.saturating_mul(height).saturating_mul(4)
        || source_width == 0
        || source_height == 0
        || width == 0
        || height == 0
    {
        return Err("Invalid VideoToolbox reframing surface".into());
    }
    let source_size = (source_width as f32, source_height as f32);
    let destination_size = (width as f32, height as f32);
    let inv_scale = match fit {
        "fill" => (source_size.0 / destination_size.0, source_size.1 / destination_size.1),
        "cover" => {
            reframe_subject_crop(source, source_width, source_height, output, width, height, (0.5, 0.5));
            return Ok(());
        }
        "contain" => {
            let scale = (source_size.0 / destination_size.0)
                .max(source_size.1 / destination_size.1);
            (scale, scale)
        }
        "none" => (1.0, 1.0),
        _ => return Err("Unsupported VideoToolbox media fit".into()),
    };
    let mut origin = (
        (source_size.0 - inv_scale.0 * destination_size.0) * 0.5,
        (source_size.1 - inv_scale.1 * destination_size.1) * 0.5,
    );
    // Native software's none filter floors crop/pad offsets. Truncation
    // toward zero preserves that whole-pixel placement for odd differences.
    if fit == "none" {
        origin = (origin.0.trunc(), origin.1.trunc());
    }
    output.fill(0);
    for y in 0..height {
        for x in 0..width {
            let source_x = origin.0 + (x as f32 + 0.5) * inv_scale.0;
            let source_y = origin.1 + (y as f32 + 0.5) * inv_scale.1;
            if source_x < 0.0
                || source_y < 0.0
                || source_x >= source_size.0
                || source_y >= source_size.1
            {
                continue;
            }
            let pixel = sample_rgba(source, source_width, source_height, source_x, source_y);
            let index = (y * width + x) * 4;
            for channel in 0..4 {
                output[index + channel] = pixel[channel].round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    Ok(())
}

fn source_frame_index(
    layer_start: usize,
    frame: usize,
    offset_frames: usize,
    playback_rate: f64,
) -> Result<usize> {
    // Keep decode sequential even for a non-zero offset. Input `-ss` seeking
    // is keyframe-relative and the fps filter's result can differ for VFR
    // media. A future indexed decoder may prove an exact seek equivalent.
    let local = frame
        .checked_sub(layer_start)
        .ok_or("Video frame precedes layer start")?;
    offset_frames
        .checked_add((local as f64 * playback_rate).floor() as usize)
        .ok_or("Video source frame overflow".into())
}

// The raster cache quantizes to four horizontal phases. When the nearest
// phase is 4/4, advance the integer origin too. Otherwise the cache wraps
// to phase 0 at the previous pixel and the glyph jumps left during motion.
fn snap_glyph_x(x: f32, origin: f32) -> f32 {
    let device = x + origin;
    if device - device.floor() >= 0.875 {
        device.ceil() - origin
    } else {
        x
    }
}

// Chromium uses integer ascent/descent for the first baseline and puts
// the odd pixel of line spacing below the text. Match that baseline while
// leaving the shaped glyph advances and line spacing in subpixel units.
fn css_baseline_offset(ascent: f32, descent: f32, line_pixels: f32) -> f32 {
    let extra = line_pixels - ascent.round() - descent.round();
    ascent.round() + (extra * 0.5).floor() - ascent
}

/// A finite CSS `ch` cap is based on the primary face's zero advance. It is
/// deliberately measured through the same reviewed layout engine as paint so
/// shaping, tracking and fallback policy cannot diverge.
fn effective_text_width(available: f32, max_chars_per_line: Option<usize>, style: &TextStyle) -> Result<f32> {
    if !available.is_finite() || available <= 0.0 {
        return Err("Invalid native text width".into());
    }
    let Some(max_chars) = max_chars_per_line else {
        return Ok(available);
    };
    let zero = filmcraft_text::layout_rich("0", style, &[], &ParagraphStyle::default());
    let advance = zero.lines.first().map_or(0.0, |line| line.width);
    let capped = advance * max_chars as f32;
    if !advance.is_finite() || advance <= 0.0 || !capped.is_finite() || capped <= 0.0 {
        return Err("Cannot measure native text ch width".into());
    }
    Ok(available.min(capped))
}

/// Lay out all lines first, then replace the invisible suffix with one shaped
/// ellipsis. Re-shaping the candidate keeps caret order, bidi and ligatures
/// valid instead of editing glyph vectors from a different source string.
fn layout_with_line_limit<F>(
    text: &str,
    paragraph: &ParagraphStyle,
    max_lines: Option<usize>,
    mut build: F,
) -> Result<Arc<filmcraft_text::Layout>>
where
    F: FnMut(&str, &ParagraphStyle) -> Result<Arc<filmcraft_text::Layout>>,
{
    let Some(max_lines) = max_lines else {
        return build(text, paragraph);
    };
    let unlimited = ParagraphStyle {
        height: None,
        ..paragraph.clone()
    };
    let full = build(text, &unlimited)?;
    if full.lines.len() <= max_lines {
        // Keep the normal height check and bounds exactly unchanged when no
        // truncation was necessary.
        return build(text, paragraph);
    }
    let mut end = trim_ellipsis_trailing_whitespace(text, full.lines[max_lines - 1].range.end);
    // Each candidate is independently shaped so complex bidi/ligature text
    // remains correct. Keep that work bounded even for a 16 KiB cue.
    for _ in 0..64 {
        let mut candidate = String::with_capacity(end + '\u{2026}'.len_utf8());
        candidate.push_str(&text[..end]);
        candidate.push('\u{2026}');
        let layout = build(&candidate, &unlimited)?;
        if layout.lines.len() <= max_lines && layout_fits_paragraph_width(&layout, &unlimited) {
            return Ok(layout);
        }
        let Some(next) = previous_ellipsis_boundary(text, end) else {
            break;
        };
        end = trim_ellipsis_trailing_whitespace(text, next);
    }
    Err("Native text ellipsis does not fit its explicit box".into())
}

fn trim_ellipsis_trailing_whitespace(source: &str, mut end: usize) -> usize {
    while let Some(character) = source.get(..end).and_then(|prefix| prefix.chars().next_back()) {
        if !character.is_whitespace() || matches!(character, '\n' | '\r') {
            break;
        }
        end -= character.len_utf8();
    }
    end
}

/// Return the start byte of the final extended grapheme cluster. This is the
/// same UAX #29 boundary used for fallback and caption paint ranges, so an
/// ellipsis cannot detach a mark, virama conjunct, flag, or emoji sequence.
fn previous_ellipsis_boundary(source: &str, end: usize) -> Option<usize> {
    UnicodeSegmentation::grapheme_indices(source.get(..end)?, true)
        .next_back()
        .map(|(start, _)| start)
}

/// Preserve legacy UTF-8 range acceptance while making caption paint ranges
/// whole extended graphemes. A range that lands inside a cluster expands to
/// its enclosing cluster instead of dropping a mark or painting half a
/// ligated emoji/Indic sequence.
fn expand_to_grapheme_range(range: [usize; 2], boundaries: &[usize]) -> [usize; 2] {
    if range[0] >= range[1] || boundaries.len() < 2 {
        return range;
    }
    let start = boundaries[boundaries.partition_point(|offset| *offset <= range[0]) - 1];
    let end = boundaries[boundaries.partition_point(|offset| *offset < range[1])];
    [start, end]
}

fn normalize_caption_ranges(sample: &CaptionSample) -> Cow<'_, CaptionSample> {
    if sample.text.is_ascii()
        || (sample.highlights.is_empty() && sample.visible.is_none() && sample.sweep.is_empty())
    {
        return Cow::Borrowed(sample);
    }
    let mut boundaries: Vec<_> = sample.text.as_str().grapheme_indices(true)
        .map(|(offset, _)| offset)
        .collect();
    boundaries.push(sample.text.len());
    let mut ranges = sample.highlights.iter()
        .chain(sample.visible.iter().flatten())
        .chain(&sample.sweep);
    if ranges.all(|range| expand_to_grapheme_range(*range, &boundaries) == *range) {
        return Cow::Borrowed(sample);
    }
    let mut normalized = sample.clone();
    for range in &mut normalized.highlights {
        *range = expand_to_grapheme_range(*range, &boundaries);
    }
    if let Some(visible) = &mut normalized.visible {
        for range in visible {
            *range = expand_to_grapheme_range(*range, &boundaries);
        }
    }
    for range in &mut normalized.sweep {
        *range = expand_to_grapheme_range(*range, &boundaries);
    }
    Cow::Owned(normalized)
}

fn layout_fits_paragraph_height(layout: &filmcraft_text::Layout, paragraph: &ParagraphStyle) -> bool {
    paragraph.height.is_none_or(|height| {
        layout
            .lines
            .last()
            .is_none_or(|line| line.baseline + line.descent <= height + 0.01)
    })
}

fn layout_fits_paragraph_width(layout: &filmcraft_text::Layout, paragraph: &ParagraphStyle) -> bool {
    paragraph.width.is_none_or(|width| {
        layout
            .lines
            .iter()
            .all(|line| line.width.is_finite() && line.width <= width + 0.5)
    })
}

/// Point layout is the reviewed text engine's no-wrap mode. It preserves
/// explicit CRLF/LF paragraph breaks while its alignment point lets us place
/// each shaped line inside Kavio's padded area box without reflowing it.
fn no_wrap_text_origin(
    padding: f32,
    text_width: f32,
    align: &str,
    ascent: f32,
    baseline_offset: f32,
) -> Result<filmcraft_text::raster::Xform> {
    let x = match align {
        "left" => padding,
        "center" => padding + text_width * 0.5,
        "right" => padding + text_width,
        _ => return Err("Unsupported text alignment".into()),
    };
    Ok(filmcraft_text::render::at(
        x,
        padding + ascent + baseline_offset,
    ))
}

/// `ParagraphStyle::width = None` deliberately permits an unbounded line.
/// Kavio still uses finite layer boxes, so reject it before allocating a mask
/// or clipping ink. The tolerance matches the area-text line-width check.
fn validate_no_wrap_text_layout(
    layout: &filmcraft_text::Layout,
    inner_width: f32,
    height: usize,
    padding: f32,
    origin: &filmcraft_text::raster::Xform,
    line_pixels: f32,
    baseline_offset: f32,
    label: &str,
) -> Result<()> {
    if !inner_width.is_finite()
        || layout
            .lines
            .iter()
            .any(|line| !line.width.is_finite() || line.width > inner_width + 0.5)
    {
        return Err(format!(
            "{label} does not fit its explicit native box horizontally"
        ));
    }
    let Some(top) = layout
        .lines
        .iter()
        // CSS permits glyph ink to extend beyond a short line box. Match the
        // wrapped path by fitting the boxes, rather than spuriously rejecting
        // `lineHeight: 1` because its ascenders cross a box boundary.
        .map(|line| origin[5] + line.baseline - line.ascent - baseline_offset)
        .reduce(f32::min)
    else {
        return Ok(());
    };
    let bottom = layout
        .lines
        .iter()
        .map(|line| origin[5] + line.baseline - line.ascent - baseline_offset + line_pixels)
        .fold(f32::NEG_INFINITY, f32::max);
    if !top.is_finite()
        || !bottom.is_finite()
        || top < padding - 0.5
        || bottom > height as f32 - padding + 0.5
    {
        return Err(format!(
            "{label} does not fit its explicit native box vertically"
        ));
    }
    Ok(())
}

fn advance_caption(layer: &Layer, surface: &mut Pixels, frame: usize) -> Result<()> {
    let (
        family,
        text,
        style,
        font_fallbacks,
        size,
        color,
        align,
        line_height,
        letter_spacing,
        background,
        padding,
        stroke,
        shadow,
        gradient,
        wrap,
        rtl,
        max_lines,
        max_chars_per_line,
    ) = match &layer.content {
        Content::Text {
            text,
            family,
            style,
            font_fallbacks,
            size,
            color,
            align,
            line_height,
            letter_spacing,
            background,
            padding,
            stroke,
            shadow,
            gradient,
            wrap,
            rtl,
            max_lines,
            max_chars_per_line,
            ..
        } => (
            family,
            text,
            style,
            font_fallbacks,
            *size,
            *color,
            align,
            *line_height,
            *letter_spacing,
            *background,
            *padding,
            stroke.as_ref(),
            shadow.as_ref(),
            gradient.as_ref(),
            wrap.unwrap_or(true),
            *rtl,
            *max_lines,
            *max_chars_per_line,
        ),
        _ => return Ok(()),
    };
    let Pixels::Caption(caption) = surface else {
        return Ok(());
    };
    let sample_index = caption
        .samples
        .partition_point(|sample| sample.frame <= frame)
        .checked_sub(1);
    if caption.rendered == sample_index {
        return Ok(());
    }
    if let Some(index) = sample_index {
        let sample = &caption.samples[index];
        let expanded;
        let sample = if sample.text.is_empty() && sample.visible.is_some() {
            expanded = CaptionSample {
                text: text.clone(),
                ..sample.clone()
            };
            &expanded
        } else {
            sample
        };
        caption.current = rasterize_caption_cached(
            layer.width,
            layer.height,
            sample,
            family,
            style,
            font_fallbacks,
            size,
            color,
            align,
            line_height,
            letter_spacing,
            background,
            padding,
            stroke,
            shadow,
            gradient,
            wrap,
            rtl,
            max_lines,
            max_chars_per_line,
            &mut caption.layouts,
        )?;
    } else {
        for pixel in caption.current.chunks_exact_mut(4) {
            pixel.copy_from_slice(&background.unwrap_or([0; 4]));
        }
    }
    caption.rendered = sample_index;
    Ok(())
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
fn rasterize_caption(
    width: usize,
    height: usize,
    sample: &CaptionSample,
    family: &str,
    style: &str,
    font_fallbacks: &[FontFallback],
    size: f32,
    base_color: [u8; 4],
    align: &str,
    line_height: Option<f32>,
    letter_spacing: f32,
    background: Option<[u8; 4]>,
    padding: f32,
    stroke: Option<&TextStroke>,
    shadow: Option<&TextShadow>,
) -> Result<Vec<u8>> {
    let mut layouts = CaptionLayoutCache::default();
    rasterize_caption_cached(
        width,
        height,
        sample,
        family,
        style,
        font_fallbacks,
        size,
        base_color,
        align,
        line_height,
        letter_spacing,
        background,
        padding,
        stroke,
        shadow,
        None,
        true,
        None,
        None,
        None,
        &mut layouts,
    )
}

#[allow(clippy::too_many_arguments)]
fn rasterize_caption_cached(
    width: usize,
    height: usize,
    sample: &CaptionSample,
    family: &str,
    style: &str,
    font_fallbacks: &[FontFallback],
    size: f32,
    base_color: [u8; 4],
    align: &str,
    line_height: Option<f32>,
    letter_spacing: f32,
    background: Option<[u8; 4]>,
    padding: f32,
    stroke: Option<&TextStroke>,
    shadow: Option<&TextShadow>,
    gradient: Option<&gradient::Gradient>,
    wrap: bool,
    rtl: Option<bool>,
    max_lines: Option<usize>,
    max_chars_per_line: Option<usize>,
    layouts: &mut CaptionLayoutCache,
) -> Result<Vec<u8>> {
    let normalized = normalize_caption_ranges(sample);
    let sample = normalized.as_ref();
    let full_height = height;
    let height = sample.box_height.unwrap_or(full_height);
    if height > full_height {
        return Err("Caption box height exceeds retained layer height".into());
    }
    if height == 0 && !sample.text.trim().is_empty() {
        return Err("Caption box height cannot be zero for glyph content".into());
    }
    if sample.text.trim().is_empty() {
        return Ok(extend_caption_box(
            background_pixels(width, height, background),
            width,
            height,
            full_height,
        ));
    }
    if !size.is_finite()
        || !(1.0..=512.0).contains(&size)
        || !letter_spacing.is_finite()
        || letter_spacing.abs() > 512.0
        || line_height.is_some_and(|v| !v.is_finite() || !(0.5..=10.0).contains(&v))
    {
        return Err("Caption typography exceeds native limits".into());
    }
    let text_style = TextStyle {
        family: family.into(),
        style: style.into(),
        size,
        tracking: letter_spacing * 1000.0 / size,
        ..Default::default()
    };
    let face = filmcraft_text::fonts::resolve(family, style);
    let font = filmcraft_text::fonts::face(face.face);
    let natural =
        font.metrics(size).ascent + font.metrics(size).descent + font.metrics(size).line_gap;
    let text_width = effective_text_width(
        width as f32 - 2.0 * padding,
        max_chars_per_line,
        &text_style,
    )?;
    let paragraph = ParagraphStyle {
        width: wrap.then_some(text_width),
        height: wrap.then_some(height as f32 - 2.0 * padding),
        rtl,
        leading: line_height.map_or(0.0, |v| v * size - natural),
        align: match align {
            "left" => Align::Left,
            "center" => Align::Center,
            "right" => Align::Right,
            _ => return Err("Unsupported text alignment".into()),
        },
        ..Default::default()
    };
    // Highlight color and scale do not affect shaping. Keep one cached base
    // layout, then tag its existing glyphs by UTF-8 cluster for paint-only
    // runs. This preserves wrapping, kerning and all original positions.
    let layout = layouts.get_or_insert(&sample.text, height, || {
        layout_with_line_limit(&sample.text, &paragraph, max_lines, |source, paragraph| {
            let runs = font_fallback_runs(
                "caption",
                family,
                style,
                font_fallbacks,
                source,
                None,
                &text_style,
            )?;
            Ok(filmcraft_text::layout_rich(source, &text_style, &runs, paragraph))
        })
    })?;
    if layout.overflow
        || (max_lines.is_some() && !layout_fits_paragraph_height(&layout, &paragraph))
        || (wrap
            && layout
                .lines
                .iter()
                .any(|line| line.width > text_width + 0.5))
    {
        return Err("Caption does not fit its explicit native box".into());
    }
    let metrics = font.metrics(size);
    let leading = line_height.map_or(metrics.line_gap * 0.5, |multiple| {
        css_baseline_offset(metrics.ascent, metrics.descent, multiple * size)
    });
    let origin = if wrap {
        filmcraft_text::render::at(padding, padding + leading)
    } else {
        no_wrap_text_origin(padding, text_width, align, font.metrics(size).ascent, leading)?
    };
    if !wrap {
        validate_no_wrap_text_layout(
            &layout,
            text_width,
            height,
            padding,
            &origin,
            line_height.map_or(natural, |value| value * size),
            leading,
            "Caption",
        )?;
    }
    // Keep the shared layout immutable. Apply run tags and visibility to
    // the same paint copy, including when both are present.
    let mut styled = (*layout).clone();
    for glyph in &mut styled.glyphs {
        glyph.run = if sample.motion.is_empty() {
            sample
                .highlights
                .iter()
                .position(|range| glyph.cluster >= range[0] && glyph.cluster < range[1])
                .map_or(0, |index| index as u16 + 1)
        } else {
            sample
                .motion
                .iter()
                .position(|motion| glyph.cluster >= motion.range[0] && glyph.cluster < motion.range[1])
                .map_or(0, |index| index as u16 + 1)
        };
    }
    if let Some(visible) = &sample.visible {
        styled.glyphs.retain(|glyph| {
            visible
                .iter()
                .any(|range| glyph.cluster >= range[0] && glyph.cluster < range[1])
        });
    }
    for glyph in &mut styled.glyphs {
        if glyph.run == 0 || !sample.motion.is_empty() || sample.scale == 1.0 {
            let tx = if glyph.run != 0 && !sample.motion.is_empty() {
                origin[4] + sample.motion[glyph.run as usize - 1].x
            } else {
                origin[4]
            };
            glyph.x = snap_glyph_x(glyph.x, tx);
        }
    }
    let visible_layout = &styled;
    let mut pixels = vec![0; width * height * 4];
    let sampler = gradient.map(|paint| paint.sampler(width, height));
    // Clip each mask to its transformed device bounds. Motion runs use their
    // exact glyph-path bounds, so a cascade cannot allocate a full caption
    // surface per fragment.
    let motion = !sample.motion.is_empty();
    let run_count = if motion { sample.motion.len() } else { sample.highlights.len() };
    for run in 0..=run_count {
        // A clamped line can remove an active source range entirely. Do not
        // ask caret-based scale logic to paint a range with no retained glyph.
        if run > 0 && !visible_layout.glyphs.iter().any(|glyph| glyph.run == run as u16) {
            continue;
        }
        if !motion && run > 0 && sample.scale == 0.0 {
            continue;
        }
        let (transform, bounds, color, opacity) = if motion && run > 0 {
            let motion = &sample.motion[run - 1];
            if motion.opacity == 0.0 {
                continue;
            }
            let transform = [1.0, 0.0, 0.0, 1.0, origin[4] + motion.x, origin[5] + motion.y];
            let Some(bounds) = caption_motion_bounds(visible_layout, &transform, run as u16) else {
                continue;
            };
            (transform, bounds, base_color, motion.opacity)
        } else {
            let transform = if run == 0 || sample.scale == 1.0 {
                origin
            } else {
                let (left, right, top, bottom) = caption_run_box(
                    visible_layout,
                    sample.highlights[run - 1],
                    line_height.map_or(natural, |value| value * size),
                )?;
                let shift = (1.0 - sample.scale) * 0.5;
                [
                    sample.scale,
                    0.0,
                    0.0,
                    sample.scale,
                    origin[4] + shift * (left + right),
                    origin[5] + shift * (top + bottom),
                ]
            };
            let bounds = filmcraft_text::render::device_bounds(visible_layout, &transform);
            let color = if run == 0 { base_color } else { sample.color };
            (transform, bounds, color, 1.0)
        };
        if !bounds.iter().all(|n| n.is_finite()) {
            return Err("Invalid caption mask bounds".into());
        }
        let x0 = (bounds[0].floor() - 1.0).clamp(0.0, width as f32) as usize;
        let y0 = (bounds[1].floor() - 1.0).clamp(0.0, height as f32) as usize;
        let x1 = (bounds[2].ceil() + 1.0).clamp(0.0, width as f32) as usize;
        let y1 = (bounds[3].ceil() + 1.0).clamp(0.0, height as f32) as usize;
        if x1 <= x0 || y1 <= y0 {
            continue;
        }
        let (mask_w, mask_h) = (x1 - x0, y1 - y0);
        if mask_w * mask_h * 4 > MAX_SURFACE_BYTES {
            return Err("Caption mask exceeds native memory budget".into());
        }
        let mut mask = filmcraft_text::Mask::new(mask_w, mask_h);
        filmcraft_text::render::draw_run(
            visible_layout,
            &transform,
            &mut mask,
            (x0 as i32, y0 as i32),
            Some(run as u16),
        );
        for y in 0..mask_h {
            for x in 0..mask_w {
                // Highlights deliberately remain solid. Base and motion runs
                // sample the fixed layer-border-box gradient at their final
                // pixels, so translating a glyph does not translate paint.
                let paint = if run == 0 || motion {
                    sampler.as_ref().map_or(color, |sample| sample(x + x0, y + y0))
                } else {
                    color
                };
                let alpha = (mask.a[y * mask_w + x] * paint[3] as f32 * opacity).round() as u8;
                if alpha == 0 {
                    continue;
                }
                let at = ((y + y0) * width + x + x0) * 4;
                let dst = &mut pixels[at..at + 4];
                if dst[3] == 0 || alpha == 255 {
                    dst[..3].copy_from_slice(&paint[..3]);
                    dst[3] = alpha;
                } else {
                    composite_straight(dst, paint[0], paint[1], paint[2], alpha as f32 / 255.0);
                }
            }
        }
    }
    decorate_text_pixels(&mut pixels, width, height, stroke, shadow);
    if !sample.sweep.is_empty() {
        let mut backdrop = background_pixels(width, height, background);
        paint_caption_sweeps(
            &mut backdrop,
            width,
            height,
            visible_layout,
            &sample.sweep,
            sample.color,
            line_height.map_or(natural, |value| value * size),
            &origin,
        )?;
        for (destination, source) in backdrop.chunks_exact_mut(4).zip(pixels.chunks_exact(4)) {
            if source[3] != 0 {
                composite_straight(
                    destination,
                    source[0],
                    source[1],
                    source[2],
                    source[3] as f32 / 255.0,
                );
            }
        }
        return Ok(extend_caption_box(backdrop, width, height, full_height));
    }
    underlay_background(&mut pixels, background);
    Ok(extend_caption_box(pixels, width, height, full_height))
}

/// Return an exact device-space glyph bound for one paint run. The path is
/// used only to size the fragment mask; `draw_run` remains the raster path.
fn caption_motion_bounds(
    layout: &filmcraft_text::Layout,
    transform: &filmcraft_text::raster::Xform,
    run: u16,
) -> Option<[f32; 4]> {
    filmcraft_text::render::layout_path_run(layout, transform, Some(run))
        .bounds()
        .map(|(x0, y0, x1, y1)| [x0, y0, x1, y1])
}

/// Paint word/line/character backdrops from the same shaped caret stops used
/// by text selection. Adjacent ranges on one line are merged before painting
/// so translucent sweep colors never accumulate on their shared edge.
fn paint_caption_sweeps(
    pixels: &mut [u8],
    width: usize,
    height: usize,
    layout: &filmcraft_text::Layout,
    ranges: &[[usize; 2]],
    color: [u8; 4],
    line_height: f32,
    origin: &filmcraft_text::raster::Xform,
) -> Result<()> {
    let mut rectangles = Vec::with_capacity(ranges.len());
    for range in ranges {
        for (line_index, line) in layout.lines.iter().enumerate() {
            let start = range[0].max(line.range.start);
            let end = range[1].min(line.range.end);
            if start >= end {
                continue;
            }
            let caret = |byte| line.carets.iter().find(|(offset, _)| *offset == byte).map(|(_, x)| *x);
            let left = caret(start).ok_or("Caption sweep start lacks a shaped caret")?;
            let right = caret(end).ok_or("Caption sweep end lacks a shaped caret")?;
            let extra_leading = line_height - line.ascent - line.descent;
            rectangles.push((
                line_index,
                left.min(right) + origin[4],
                right.max(left) + origin[4],
                line.baseline - line.ascent - extra_leading * 0.5 + origin[5],
                line.baseline + line.descent + extra_leading * 0.5 + origin[5],
            ));
        }
    }
    rectangles.sort_by(|left, right| left.0.cmp(&right.0).then(left.1.total_cmp(&right.1)));
    let mut merged: Vec<(usize, f32, f32, f32, f32)> = Vec::with_capacity(rectangles.len());
    for rectangle in rectangles {
        if let Some(previous) = merged.last_mut()
            && previous.0 == rectangle.0
            && rectangle.1 <= previous.2 + 0.001
        {
            previous.2 = previous.2.max(rectangle.2);
            continue;
        }
        merged.push(rectangle);
    }
    for (_, left, right, top, bottom) in merged {
        if !left.is_finite() || !right.is_finite() || !top.is_finite() || !bottom.is_finite() {
            return Err("Invalid caption sweep bounds".into());
        }
        let x0 = left.floor().max(0.0) as usize;
        let y0 = top.floor().max(0.0) as usize;
        let x1 = right.ceil().min(width as f32) as usize;
        let y1 = bottom.ceil().min(height as f32) as usize;
        for y in y0..y1 {
            let coverage_y = (bottom.min(y as f32 + 1.0) - top.max(y as f32)).clamp(0.0, 1.0);
            for x in x0..x1 {
                let coverage_x = (right.min(x as f32 + 1.0) - left.max(x as f32)).clamp(0.0, 1.0);
                let alpha = color[3] as f32 / 255.0 * coverage_x * coverage_y;
                if alpha > 0.0 {
                    composite_straight(&mut pixels[(y * width + x) * 4..][..4], color[0], color[1], color[2], alpha);
                }
            }
        }
    }
    Ok(())
}

/// CSS transforms an active inline-block around the center of its line box,
/// without contributing scaled dimensions to surrounding layout. Filmcraft's
/// line carets give the same shaped byte-range endpoints, so we retain the
/// full cached layout and only transform paint for the active run.
fn caption_run_box(
    layout: &filmcraft_text::Layout,
    range: [usize; 2],
    line_height: f32,
) -> Result<(f32, f32, f32, f32)> {
    // A line-style highlight can contain manual breaks or wrap to several
    // shaped lines. Transform the complete inline block about one center.
    if range == [0, layout.text_len] && layout.lines.len() > 1 {
        let first = &layout.lines[0];
        let last = layout.lines.last().unwrap();
        let left = layout
            .lines
            .iter()
            .map(|l| l.x)
            .fold(f32::INFINITY, f32::min);
        let right = layout
            .lines
            .iter()
            .map(|l| l.x + l.width)
            .fold(f32::NEG_INFINITY, f32::max);
        let top =
            first.baseline - first.ascent - (line_height - first.ascent - first.descent) * 0.5;
        let bottom =
            last.baseline + last.descent + (line_height - last.ascent - last.descent) * 0.5;
        return Ok((left, right, top, bottom));
    }
    let line = layout
        .lines
        .iter()
        .find(|line| range[0] >= line.range.start && range[1] <= line.range.end)
        .ok_or("Caption highlight range does not fit a shaped line")?;
    let left = line
        .carets
        .iter()
        .find(|(byte, _)| *byte == range[0])
        .map(|(_, x)| *x)
        .ok_or("Caption highlight start lacks a shaped caret")?;
    let right = line
        .carets
        .iter()
        .find(|(byte, _)| *byte == range[1])
        .map(|(_, x)| *x)
        .ok_or("Caption highlight end lacks a shaped caret")?;
    let extra_leading = line_height - line.ascent - line.descent;
    Ok((
        left.min(right),
        left.max(right),
        line.baseline - line.ascent - extra_leading * 0.5,
        line.baseline + line.descent + extra_leading * 0.5,
    ))
}

fn decorate_text_pixels(
    pixels: &mut [u8],
    width: usize,
    height: usize,
    stroke: Option<&TextStroke>,
    shadow: Option<&TextShadow>,
) {
    if stroke.is_none() && shadow.is_none() {
        return;
    }
    let mut mask = filmcraft_text::Mask::new(width, height);
    for (index, alpha) in mask.a.iter_mut().enumerate() {
        *alpha = pixels[index * 4 + 3] as f32 / 255.0;
    }
    let fill = pixels.to_vec();
    pixels.fill(0);
    if let Some(shadow) = shadow {
        let blurred = filmcraft_text::mask::blur(&mask, shadow.blur);
        let shifted = filmcraft_text::mask::offset(
            &blurred,
            shadow.x.round() as i32,
            shadow.y.round() as i32,
        );
        paint_mask(pixels, &shifted, shadow.color);
    }
    if let Some(stroke) = stroke {
        let outline =
            filmcraft_text::mask::stroke(&mask, stroke.width, filmcraft_text::StrokeKind::Outer);
        paint_mask(pixels, &outline, stroke.color);
    }
    for (destination, source) in pixels.chunks_exact_mut(4).zip(fill.chunks_exact(4)) {
        composite_straight(
            destination,
            source[0],
            source[1],
            source[2],
            source[3] as f32 / 255.0,
        );
    }
}
// Decorate glyph coverage alone. Including the background in the mask
// would stroke the entire layer and erase antialiasing inside glyph bounds.
fn underlay_background(pixels: &mut [u8], background: Option<[u8; 4]>) {
    let Some(bg) = background else { return };
    for pixel in pixels.chunks_exact_mut(4) {
        if pixel[3] == 255 {
            continue;
        }
        let mut result = bg;
        if pixel[3] != 0 {
            composite_straight(
                &mut result,
                pixel[0],
                pixel[1],
                pixel[2],
                pixel[3] as f32 / 255.0,
            );
        }
        pixel.copy_from_slice(&result);
    }
}

fn background_pixels(width: usize, height: usize, background: Option<[u8; 4]>) -> Vec<u8> {
    let mut pixels = vec![0; width * height * 4];
    if let Some(background) = background {
        for pixel in pixels.chunks_exact_mut(4) {
            pixel.copy_from_slice(&background);
        }
    }
    pixels
}

/// A caption owns a full-size retained layer surface. A variable-height cue
/// paints only its top-aligned box and leaves all trailing rows transparent.
fn extend_caption_box(
    mut pixels: Vec<u8>,
    width: usize,
    box_height: usize,
    full_height: usize,
) -> Vec<u8> {
    debug_assert_eq!(pixels.len(), width * box_height * 4);
    if box_height == full_height {
        return pixels;
    }
    pixels.resize(width * full_height * 4, 0);
    pixels
}
fn paint_mask(pixels: &mut [u8], mask: &filmcraft_text::Mask, color: [u8; 4]) {
    for (index, coverage) in mask.a.iter().enumerate() {
        let a = coverage * color[3] as f32 / 255.0;
        if a <= 0.0 {
            continue;
        }
        let destination = &mut pixels[index * 4..index * 4 + 4];
        composite_straight(destination, color[0], color[1], color[2], a);
    }
}
fn composite_straight(destination: &mut [u8], red: u8, green: u8, blue: u8, alpha: f32) {
    let destination_alpha = destination[3] as f32 / 255.0;
    let output_alpha = alpha + destination_alpha * (1.0 - alpha);
    if output_alpha > 0.0 {
        for (index, source) in [red, green, blue].into_iter().enumerate() {
            destination[index] = ((source as f32 * alpha
                + destination[index] as f32 * destination_alpha * (1.0 - alpha))
                / output_alpha)
                .round() as u8;
        }
    }
    destination[3] = (output_alpha * 255.0).round() as u8;
}

fn sample(surface: &Pixels, w: usize, h: usize, x: f32, y: f32) -> [f32; 4] {
    match surface {
        Pixels::Solid(c) => c.map(|v| v as f32),
        Pixels::Rgba(data) => {
            // Bilinear interpolation in premultiplied alpha avoids dark edges.
            let x = (x - 0.5).clamp(0.0, (w - 1) as f32);
            let y = (y - 0.5).clamp(0.0, (h - 1) as f32);
            let (x0, y0) = (x.floor() as usize, y.floor() as usize);
            let (fx, fy) = (x.fract(), y.fract());
            let mut out = [0.0; 4];
            for (sx, sy, weight) in [
                (x0, y0, (1.0 - fx) * (1.0 - fy)),
                ((x0 + 1).min(w - 1), y0, fx * (1.0 - fy)),
                (x0, (y0 + 1).min(h - 1), (1.0 - fx) * fy),
                ((x0 + 1).min(w - 1), (y0 + 1).min(h - 1), fx * fy),
            ] {
                let i = (sy * w + sx) * 4;
                let a = data[i + 3] as f32 / 255.0;
                for c in 0..3 {
                    out[c] += data[i + c] as f32 * a * weight;
                }
                out[3] += data[i + 3] as f32 * weight;
            }
            if out[3] > 0.0 {
                let inverse = 255.0 / out[3];
                for c in &mut out[..3] {
                    *c *= inverse;
                }
            }
            out
        }
        Pixels::DeviceVideo(_) => unreachable!("device video is only sampled by Metal"),
        Pixels::Reverse(window) => sample_rgba(window.pixels(), w, h, x, y),
        Pixels::Video(video) => sample_rgba(&video.current, w, h, x, y),
        Pixels::Caption(caption) => sample_rgba(&caption.current, w, h, x, y),
    }
}

fn sample_rgba(data: &[u8], w: usize, h: usize, x: f32, y: f32) -> [f32; 4] {
    let x = (x - 0.5).clamp(0.0, (w - 1) as f32);
    let y = (y - 0.5).clamp(0.0, (h - 1) as f32);
    let (x0, y0) = (x.floor() as usize, y.floor() as usize);
    let (fx, fy) = (x.fract(), y.fract());
    let mut out = [0.0; 4];
    for (sx, sy, weight) in [
        (x0, y0, (1.0 - fx) * (1.0 - fy)),
        ((x0 + 1).min(w - 1), y0, fx * (1.0 - fy)),
        (x0, (y0 + 1).min(h - 1), (1.0 - fx) * fy),
        ((x0 + 1).min(w - 1), (y0 + 1).min(h - 1), fx * fy),
    ] {
        let i = (sy * w + sx) * 4;
        let a = data[i + 3] as f32 / 255.0;
        for c in 0..3 {
            out[c] += data[i + c] as f32 * a * weight;
        }
        out[3] += data[i + 3] as f32 * weight;
    }
    if out[3] > 0.0 {
        let inverse = 255.0 / out[3];
        for c in &mut out[..3] {
            *c *= inverse;
        }
    }
    out
}

fn draw(
    output: &mut [u8],
    width: usize,
    height: usize,
    l: &Layer,
    surface: &Pixels,
    s: &State,
    retained_mask: Option<&transitions::MaskCoverage>,
) {
    if let Some(effects) = &s.effects {
        transitions::draw(output, width, height, l, surface, s, effects, retained_mask);
        return;
    }
    if s.opacity == 0.0 || s.scale.abs() < 0.00001 {
        return;
    }
    let (ax, ay) = (l.anchor[0] * l.width as f32, l.anchor[1] * l.height as f32);
    let (left, top) = (s.x - ax, s.y - ay);
    if s.scale == 1.0
        && s.rotation.rem_euclid(360.0) == 0.0
        && left.fract() == 0.0
        && top.fract() == 0.0
    {
        blit(
            output,
            width,
            height,
            l,
            surface,
            left as i32,
            top as i32,
            s.opacity,
        );
        return;
    }
    transitions::draw(
        output,
        width,
        height,
        l,
        surface,
        s,
        &transitions::Effects::default(),
        None,
    );
}

/// A common title/slideshow has no resampling. Avoid four bilinear reads and
/// inverse-transform math per pixel; transparent surfaces still blend correctly.
fn blit(
    output: &mut [u8],
    width: usize,
    height: usize,
    l: &Layer,
    surface: &Pixels,
    left: i32,
    top: i32,
    opacity: f32,
) {
    let x0 = left.max(0) as usize;
    let y0 = top.max(0) as usize;
    let x1 = (left + l.width as i32).clamp(0, width as i32) as usize;
    let y1 = (top + l.height as i32).clamp(0, height as i32) as usize;
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let row_bytes = width * 3;
    let rows = y1 - y0;
    let region = &mut output[y0 * row_bytes..y1 * row_bytes];
    let workers = worker_count(rows, x1 - x0, PARALLEL_DIRECT_PIXELS);
    if workers == 1 {
        blit_rows(region, y0, width, x0, x1, l, surface, left, top, opacity);
        return;
    }
    let rows_per_worker = rows.div_ceil(workers);
    thread::scope(|scope| {
        for (index, chunk) in region.chunks_mut(rows_per_worker * row_bytes).enumerate() {
            let first_y = y0 + index * rows_per_worker;
            scope.spawn(move || {
                blit_rows(
                    chunk, first_y, width, x0, x1, l, surface, left, top, opacity,
                )
            });
        }
    });
}

fn blit_rows(
    region: &mut [u8],
    first_y: usize,
    width: usize,
    x0: usize,
    x1: usize,
    l: &Layer,
    surface: &Pixels,
    left: i32,
    top: i32,
    opacity: f32,
) {
    for (row_index, full_row) in region.chunks_exact_mut(width * 3).enumerate() {
        let y = first_y + row_index;
        let row = &mut full_row[x0 * 3..x1 * 3];
        let first = ((y as i32 - top) as usize * l.width + (x0 as i32 - left) as usize) * 4;
        for (x, destination) in row.chunks_exact_mut(3).enumerate() {
            let p = match surface {
                Pixels::Solid(color) => &color[..],
                Pixels::Rgba(data) => &data[first + x * 4..first + x * 4 + 4],
                Pixels::DeviceVideo(_) => unreachable!("device video is only sampled by Metal"),
                Pixels::Reverse(window) => &window.pixels()[first + x * 4..first + x * 4 + 4],
                Pixels::Video(video) => &video.current[first + x * 4..first + x * 4 + 4],
                Pixels::Caption(caption) => &caption.current[first + x * 4..first + x * 4 + 4],
            };
            if p[3] == 0 {
                continue;
            }
            if p[3] == 255 && opacity == 1.0 {
                destination.copy_from_slice(&p[..3]);
            } else {
                let a = p[3] as f32 / 255.0 * opacity;
                for c in 0..3 {
                    destination[c] =
                        (p[c] as f32 * a + destination[c] as f32 * (1.0 - a)).round() as u8;
                }
            }
        }
    }
}

fn reset_frame(frame: &mut [u8], background: [u8; 4]) {
    fill_rows(frame, background);
}

fn fill_rows(rows: &mut [u8], background: [u8; 4]) {
    if rows.is_empty() {
        return;
    }
    rows[..3].copy_from_slice(&background[..3]);
    let mut filled = 3;
    while filled < rows.len() {
        let copied = (rows.len() - filled).min(filled);
        rows.copy_within(0..copied, filled);
        filled += copied;
    }
}

pub fn worker_count(rows: usize, columns: usize, pixels_per_worker: usize) -> usize {
    let pixels = rows.saturating_mul(columns);
    if pixels < pixels_per_worker {
        return 1;
    }
    thread::available_parallelism()
        .map_or(1, |count| {
            count
                .get()
                .min(8)
                .min(rows)
                .min(pixels.div_ceil(pixels_per_worker))
        })
        .max(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    #[test]
    fn straight_alpha_compositing_preserves_unpremultiplied_color() {
        let mut clear = [0, 0, 0, 0];
        composite_straight(&mut clear, 255, 0, 0, 0.5);
        assert_eq!(clear, [255, 0, 0, 128]);
        composite_straight(&mut clear, 0, 0, 255, 0.5);
        assert_eq!(clear[3], 192);
        assert!(clear[0] > 80 && clear[0] < 90 && clear[2] > 165 && clear[2] < 175);
    }
    #[test]
    fn asset_mask_luminance_multiplies_source_alpha_once() {
        assert_eq!(rgba_mask_coverage(&[1, 2, 3, 127], "alpha", false), vec![127]);
        // Half-alpha red is 21.26% luminance, not an opaque red luma mask.
        assert_eq!(rgba_mask_coverage(&[255, 0, 0, 128], "luminance", false), vec![27]);
        assert_eq!(rgba_mask_coverage(&[255, 255, 255, 128], "luminance", false), vec![128]);
        assert_eq!(rgba_mask_coverage(&[1, 2, 3, 127], "alpha", true), vec![128]);
    }
    #[test]
    fn subject_crop_reframes_source_sized_and_held_pictures() {
        let mut wide = vec![0u8; 4 * 2 * 4];
        for y in 0..2 {
            for x in 0..4 {
                let pixel = &mut wide[(y * 4 + x) * 4..][..4];
                pixel.copy_from_slice(if x < 2 { &[255, 0, 0, 255] } else { &[0, 0, 255, 255] });
            }
        }
        let mut output = vec![0; 2 * 2 * 4];
        reframe_subject_crop(&wide, 4, 2, &mut output, 2, 2, (0.0, 0.5));
        assert!(output.chunks_exact(4).all(|pixel| pixel[0] == 255));
        reframe_subject_crop(&wide, 4, 2, &mut output, 2, 2, (1.0, 0.5));
        assert!(output.chunks_exact(4).all(|pixel| pixel[2] == 255));

        let mut tall = vec![0u8; 2 * 4 * 4];
        for y in 0..4 {
            for x in 0..2 {
                let pixel = &mut tall[(y * 2 + x) * 4..][..4];
                pixel.copy_from_slice(if y < 2 { &[255, 0, 0, 255] } else { &[0, 0, 255, 255] });
            }
        }
        let mut scaled = vec![0; 4 * 2 * 4];
        reframe_subject_crop(&tall, 2, 4, &mut scaled, 4, 2, (0.5, 0.0));
        assert!(scaled.chunks_exact(4).all(|pixel| pixel[0] == 255));
        reframe_subject_crop(&tall, 2, 4, &mut scaled, 4, 2, (0.5, 1.0));
        assert!(scaled.chunks_exact(4).all(|pixel| pixel[2] == 255));

        let crop = VideoCrop { x: 0.0, y: 0.5, samples: vec![
            VideoCropSample { frame: 0, x: 0.0, y: 0.5 },
            VideoCropSample { frame: 2, x: 1.0, y: 0.5 },
        ] };
        assert_eq!(crop_focus(&crop, 4), (1.0, 0.5));
    }
    #[test]
    fn videotoolbox_reframing_matches_all_native_fit_geometries() {
        // Four source columns make the cover crop and none-fit placement
        // observable without depending on a decoder or platform helper.
        let mut source = vec![0u8; 4 * 2 * 4];
        let colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 255, 255]];
        for y in 0..2 {
            for x in 0..4 {
                source[(y * 4 + x) * 4..][..4].copy_from_slice(&colors[x]);
            }
        }

        let mut cover = vec![0; 2 * 2 * 4];
        reframe_video_fit(&source, 4, 2, &mut cover, 2, 2, "cover").unwrap();
        assert_eq!(&cover[..4], &colors[1]);
        assert_eq!(&cover[4..8], &colors[2]);

        let mut fill = vec![0; 2 * 2 * 4];
        reframe_video_fit(&source, 4, 2, &mut fill, 2, 2, "fill").unwrap();
        assert!(fill.chunks_exact(4).all(|pixel| pixel[3] == 255));
        assert_ne!(&fill[..3], &cover[..3], "fill must use anisotropic scaling");

        let mut contain = vec![0; 2 * 2 * 4];
        reframe_video_fit(&source, 4, 2, &mut contain, 2, 2, "contain").unwrap();
        assert_eq!(contain[3], 255);
        assert_eq!(contain[2 * 4 + 3], 0, "outside contain coordinates stay transparent");

        let mut none = vec![0; 6 * 4 * 4];
        reframe_video_fit(&source, 4, 2, &mut none, 6, 4, "none").unwrap();
        // Odd centered offsets truncate toward zero: natural pixels begin at
        // x=1/y=1, without a fractional bilinear edge.
        assert_eq!(&none[(1 * 6 + 1) * 4..][..4], &colors[0]);
        assert_eq!(&none[(2 * 6 + 4) * 4..][..4], &colors[3]);
        assert_eq!(none[(1 * 6) * 4 + 3], 0);
        assert_eq!(none[(3 * 6 + 1) * 4 + 3], 0);
        assert!(reframe_video_fit(&source, 4, 2, &mut none, 6, 4, "invalid").is_err());
    }
    fn scene() -> Scene {
        serde_json::from_value(serde_json::json!({"protocol":2,"width":2,"height":2,"frames":3,"background":[0,0,0,255],"layers":[{"id":"rect","width":2,"height":2,"anchor":[0,0],"start":0,"end":3,"content":{"kind":"rect","color":[255,0,0,255]},"states":[{"frame":0,"x":0,"y":0,"scale":1,"rotation":0,"opacity":0.5}]}]})).unwrap()
    }
    #[test]
    fn alpha_and_static_reuse() {
        let mut r = Renderer::new(scene(), "unused").unwrap();
        assert_eq!(r.render(0).unwrap(), [128, 0, 0].repeat(4));
        r.render(1).unwrap();
        r.render(2).unwrap();
        assert_eq!(r.composites, 1);
        assert_eq!(r.rasterizations, 1);
    }
    #[test]
    fn invisible_and_translated_content() {
        let mut s = scene();
        s.layers[0].states[0].x = 1.0;
        s.layers[0].states[0].opacity = 1.0;
        let mut r = Renderer::new(s, "unused").unwrap();
        assert_eq!(
            r.render(0).unwrap(),
            [0, 0, 0, 255, 0, 0, 0, 0, 0, 255, 0, 0]
        );
    }
    #[test]
    fn bad_states_and_resource_limits_are_refused() {
        let mut s = scene();
        s.width = usize::MAX;
        assert!(s.validate().is_err());
        let mut s = scene();
        s.layers[0].states[0].scale = f32::NAN;
        assert!(s.validate().is_err());
        let mut s = scene();
        s.layers[0].states.clear();
        assert!(s.validate().is_err());
    }
    #[test]
    fn direct_blit_preserves_alpha_and_negative_clipping() {
        let mut s = scene();
        s.layers[0].states[0].x = -1.0;
        s.layers[0].states[0].opacity = 1.0;
        let mut r = Renderer::new(s, "unused").unwrap();
        r.surfaces[0] = Pixels::Rgba(vec![
            255, 0, 0, 255, 0, 255, 0, 128, 255, 0, 0, 255, 0, 0, 255, 0,
        ]);
        assert_eq!(r.render(0).unwrap(), [0, 128, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    }
    #[test]
    fn parallel_full_frame_blit_matches_the_serial_rows() {
        let mut s = scene();
        s.width = 1024;
        s.height = 768;
        s.layers[0].width = 1024;
        s.layers[0].height = 768;
        s.layers[0].states[0].opacity = 0.5;
        let mut r = Renderer::new(s, "unused").unwrap();
        let mut serial = vec![0; 1024 * 768 * 3];
        fill_rows(&mut serial, r.scene.background);
        blit_rows(
            &mut serial,
            0,
            1024,
            0,
            1024,
            &r.scene.layers[0],
            &r.surfaces[0],
            0,
            0,
            0.5,
        );
        assert_eq!(
            worker_count(768, 1024, PARALLEL_DIRECT_PIXELS) > 1,
            thread::available_parallelism().is_ok_and(|n| n.get() > 1)
        );
        assert_eq!(r.render(0).unwrap(), serial);
    }
    #[test]
    fn worker_budget_scales_with_transform_area() {
        assert_eq!(worker_count(100, 100, PARALLEL_TRANSFORM_PIXELS), 1);
        let panel = worker_count(210, 2_000, PARALLEL_TRANSFORM_PIXELS);
        assert!(
            panel <= 5,
            "a 420k pixel panel must not create more than five workers"
        );
        assert!(panel <= thread::available_parallelism().map_or(1, |n| n.get()));
    }
    #[test]
    fn software_prefetch_requires_opt_in_and_reserves_a_second_video_surface() {
        let mut s = scene();
        s.layers[0].content = Content::Video {
            path: "/tmp/video.mp4".into(),
            fit: "fill".into(),
            fps: 30.0,
            offset_frames: 0,
            playback_rate: 1.0,
            reverse_frames: None,
            trim_end_frames: None,
            looped: false,
            crop: None,
        };
        assert!(!software_prefetch_admission_for(&s, Decoder::Software, false, false).unwrap());
        assert!(software_prefetch_admission_for(&s, Decoder::Software, false, true).unwrap());
        assert!(software_prefetch_admission_for(&s, Decoder::VideoToolbox, false, true).is_err());
        s.layers[0].width = 7_000;
        s.layers[0].height = 7_000;
        assert!(
            software_prefetch_admission_for(&s, Decoder::Software, false, true)
                .unwrap_err()
                .contains("256 MiB")
        );
    }
    #[test]
    fn videotoolbox_crop_queue_budget_tracks_sync_and_async_resources() {
        let frame = 1920 * 1080 * 4;
        let reorder = 96 * 1024 * 1024;
        // Sync retains its one normal decode slot plus three bounded reorder slots.
        assert_eq!(videotoolbox_crop_queue_bytes(1920, 1080, false, reorder).unwrap(), frame * 4);
        // Async retains seven decoded slots, four targets, and one readback.
        assert_eq!(videotoolbox_crop_queue_bytes(1920, 1080, true, reorder).unwrap(), frame * 12);
        let large_frame = 1921 * 1080 * 4;
        // Above the helper's exact 2,073,600-pixel cutoff it has two targets,
        // five decoded slots, and one readback.
        assert_eq!(videotoolbox_crop_queue_bytes(1921, 1080, true, reorder).unwrap(), large_frame * 8);
        assert_eq!(videotoolbox_pending_limit(frame, 4, frame * 2).unwrap(), 6);
        assert!(videotoolbox_crop_queue_bytes(usize::MAX, 2, true, reorder).is_err());
    }
    #[test]
    fn subject_crop_ir_requires_cover_fit() {
        let path = std::env::temp_dir().join(format!("kavio-crop-fit-{}.mp4", std::process::id()));
        std::fs::write(&path, []).unwrap();
        let mut invalid = scene();
        invalid.layers[0].content = Content::Video {
            path: path.to_string_lossy().into_owned(), fit: "contain".into(), fps: 30.0,
            offset_frames: 0, playback_rate: 1.0, reverse_frames: None, trim_end_frames: None,
            looped: false,
            crop: Some(VideoCrop { x: 0.5, y: 0.5, samples: Vec::new() }),
        };
        let result = invalid.validate();
        let _ = std::fs::remove_file(path);
        assert!(matches!(result, Err(message) if message.contains("Invalid native video settings")));
    }
    #[test]
    fn none_fit_filter_centers_natural_pixels_on_each_axis() {
        assert_eq!(
            rgba_fit_filter("none", 1919, 1081).unwrap(),
            "format=rgba,crop='min(iw,1919)':'min(ih,1081)':floor((iw-ow)/2):floor((ih-oh)/2),pad=1919:1081:floor((ow-iw)/2):floor((oh-ih)/2):color=black@0"
        );
        assert!(rgba_fit_filter("invalid", 1, 1).is_err());

        // Device-video setup bypasses `prepare`; fit none is represented in
        // its native source geometry rather than being rejected up front.
        let path = std::env::temp_dir().join(format!("kavio-none-fit-{}.mp4", std::process::id()));
        std::fs::write(&path, []).unwrap();
        let mut s = scene();
        s.layers[0].content = Content::Video {
            path: path.to_string_lossy().into_owned(), fit: "none".into(), fps: 30.0,
            offset_frames: 0, playback_rate: 1.0, reverse_frames: None, trim_end_frames: None,
            looped: false, crop: None,
        };
        let result = Renderer::prepare_scene(s, "unused", Decoder::Software, true);
        let _ = std::fs::remove_file(path);
        assert!(result.is_ok());
    }
    #[test]
    fn prefetch_handoff_stops_at_one_ahead_and_cancels_both_waits() {
        struct CountingReader {
            data: Vec<u8>,
            reads: Arc<AtomicUsize>,
        }
        impl Read for CountingReader {
            fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
                self.reads.fetch_add(1, Ordering::AcqRel);
                let count = output.len().min(self.data.len());
                output[..count].copy_from_slice(&self.data[..count]);
                self.data.drain(..count);
                Ok(count)
            }
        }
        let reads = Arc::new(AtomicUsize::new(0));
        let mut reader = CountingReader {
            data: vec![1, 2, 3],
            reads: Arc::clone(&reads),
        };
        let (ready_sender, ready_receiver) = sync_channel(0);
        let (free_sender, free_receiver) = sync_channel(0);
        let worker =
            thread::spawn(move || prefetch_worker(&mut reader, 1, ready_sender, free_receiver));
        assert_eq!(ready_receiver.recv().unwrap().unwrap(), vec![1]);
        thread::sleep(std::time::Duration::from_millis(5));
        assert_eq!(
            reads.load(Ordering::Acquire),
            1,
            "producer must wait for the returned buffer"
        );
        drop(free_sender);
        drop(ready_receiver);
        worker.join().unwrap();

        let mut reader = CountingReader {
            data: vec![1],
            reads: Arc::new(AtomicUsize::new(0)),
        };
        let (ready_sender, ready_receiver) = sync_channel(0);
        let (_free_sender, free_receiver) = sync_channel(0);
        let worker =
            thread::spawn(move || prefetch_worker(&mut reader, 1, ready_sender, free_receiver));
        drop(ready_receiver);
        worker.join().unwrap();
    }
    #[test]
    fn rounded_rectangles_and_inside_strokes_preserve_css_box_edges() {
        let circle = rasterize_rect(8, 8, [0, 0, 255, 255], 4.0, None);
        assert_eq!(circle[3], 0);
        let ring = rasterize_rect(
            8,
            8,
            [0, 0, 255, 255],
            4.0,
            Some(&ShapeStroke {
                color: [255, 0, 0, 255],
                width: 2.0,
            }),
        );
        for (plain, bordered) in circle.chunks_exact(4).zip(ring.chunks_exact(4)) {
            assert_eq!(plain[3], bordered[3], "inside stroke changed silhouette");
            if plain[3] > 0 && plain[3] < 255 {
                assert_eq!(&bordered[..3], &[255, 0, 0]);
            }
        }
        assert_eq!(circle[(4 * 8 + 4) * 4 + 3], 255);
        let stroked = rasterize_rect(
            10,
            10,
            [0, 0, 255, 255],
            0.0,
            Some(&ShapeStroke {
                color: [255, 0, 0, 128],
                width: 2.0,
            }),
        );
        assert_eq!(
            &stroked[(5 * 10) * 4..(5 * 10) * 4 + 4],
            &[128, 0, 127, 255]
        );
        assert_eq!(
            &stroked[(5 * 10 + 5) * 4..(5 * 10 + 5) * 4 + 4],
            &[0, 0, 255, 255]
        );
    }
    #[test]
    fn bundled_text_is_not_blank() {
        let mut s = scene();
        s.width = 160;
        s.height = 60;
        s.layers[0].width = 160;
        s.layers[0].height = 60;
        s.layers[0].content = Content::Text {
            text: "Kavio".into(),
            family: "Inter".into(),
            style: "Regular".into(),
            size: 32.0,
            color: [255, 255, 255, 255],
            align: "left".into(),
            line_height: None,
            letter_spacing: 0.0,
            font_path: None,
            font_weight: None,
            font_italic: None,
            font_fallbacks: Vec::new(),
            background: None,
            padding: 0.0,
            stroke: None,
            shadow: None,
            gradient: None,
            wrap: None,
            rtl: None,
            max_lines: None,
            max_chars_per_line: None,
            captions: Vec::new(),
        };
        let mut r = Renderer::new(s, "unused").unwrap();
        assert!(r.render(0).unwrap().iter().filter(|&&v| v > 0).count() > 100);
    }
    fn text_scene(
        width: usize,
        height: usize,
        text: &str,
        wrap: Option<bool>,
        captions: serde_json::Value,
    ) -> Scene {
        serde_json::from_value(serde_json::json!({
            "protocol": 2, "width": width, "height": height, "frames": 2, "background": [0, 0, 0, 255],
            "layers": [{
                "id": "text", "width": width, "height": height, "anchor": [0, 0], "start": 0, "end": 2,
                "content": {
                    "kind": "text", "text": text, "family": "Inter", "style": "Regular", "size": 20.0,
                    "color": [255, 255, 255, 255], "align": "center", "line_height": 1.0, "letter_spacing": 0.0,
                    "padding": 2.0, "wrap": wrap, "captions": captions
                },
                "states": [{"frame": 0, "x": 0, "y": 0, "scale": 1, "rotation": 0, "opacity": 1}]
            }]
        })).unwrap()
    }
    #[test]
    fn text_baselines_match_measured_chromium_inter_line_boxes() {
        // Bundled Inter has ascender 1984, descender 494 and 2048 units/em.
        // These reference baselines come from a zero-height inline-block at
        // the end of a Chromium line with CSS line-height 1.3.
        for (size, baseline) in [(16.,16.),(24.,24.),(32.,32.),(42.,42.),(45.,45.),(60.,61.),(72.,73.)] {
            let ascent = size * 1984.0 / 2048.0;
            let descent = size * 494.0 / 2048.0;
            assert_eq!(ascent + css_baseline_offset(ascent, descent, size * 1.3), baseline);
        }
    }

    #[test]
    fn text_and_caption_line_limits_shape_a_trimmed_utf8_ellipsis() {
        let style = TextStyle {
            family: "Inter".into(),
            style: "Regular".into(),
            size: 20.0,
            ..Default::default()
        };
        let paragraph = ParagraphStyle {
            width: Some(72.0),
            height: Some(80.0),
            ..Default::default()
        };
        let text = "one two three four five";
        let mut shaped = Vec::new();
        let layout = layout_with_line_limit(text, &paragraph, Some(1), |source, paragraph| {
            shaped.push(source.to_owned());
            Ok(filmcraft_text::layout_rich(source, &style, &[], paragraph))
        })
        .unwrap();
        let truncated = shaped.last().unwrap();
        assert!(truncated.ends_with('\u{2026}'), "{truncated}");
        assert!(!truncated.ends_with(" \u{2026}"), "{truncated}");
        assert!(truncated.is_char_boundary(truncated.len() - '\u{2026}'.len_utf8()));
        assert_eq!(layout.lines.len(), 1);
        assert!(layout_fits_paragraph_height(&layout, &paragraph));

        let rtl_text = "\u{05d0}\u{05d1}\u{05d2} \u{05d3}\u{05d4}\u{05d5} \u{05d6}";
        let rtl = ParagraphStyle { rtl: Some(true), ..paragraph.clone() };
        let rtl_layout = layout_with_line_limit(rtl_text, &rtl, Some(1), |source, paragraph| {
            Ok(filmcraft_text::layout_rich(source, &style, &[], paragraph))
        })
        .unwrap();
        assert_eq!(rtl_layout.lines.len(), 1);

        let ch_width = effective_text_width(200.0, Some(4), &style).unwrap();
        let zero = filmcraft_text::layout_rich("0", &style, &[], &ParagraphStyle::default());
        assert_eq!(ch_width, zero.lines[0].width * 4.0);

        let sample = CaptionSample {
            frame: 0,
            text: text.into(),
            highlights: Vec::new(),
            color: [255, 0, 0, 255],
            scale: 1.0,
            visible: None,
            motion: Vec::new(),
            sweep: Vec::new(),
            box_height: None,
        };
        let mut cache = CaptionLayoutCache::default();
        let caption = rasterize_caption_cached(
            80, 80, &sample, "Inter", "Regular", &[], 20.0,
            [255, 255, 255, 255], "left", None, 0.0, None, 0.0, None, None,
            None, true, None, Some(1), Some(4), &mut cache,
        )
        .unwrap();
        assert!(caption.chunks_exact(4).any(|pixel| pixel[3] > 0));
    }

    fn text_gradient() -> gradient::Gradient {
        serde_json::from_value(serde_json::json!({
            "radial": false, "angle": 90.0,
            "stops": [{"offset": 0.0, "color": [255, 0, 0, 255]}, {"offset": 1.0, "color": [0, 0, 255, 255]}]
        })).unwrap()
    }

    #[test]
    fn text_and_caption_gradients_use_layer_coordinates_but_highlights_stay_solid() {
        let paint = text_gradient();
        let mut scene = text_scene(160, 60, "Kavio", None, serde_json::json!([]));
        let Content::Text { gradient, .. } = &mut scene.layers[0].content else { unreachable!() };
        *gradient = Some(text_gradient());
        let renderer = Renderer::new(scene, "unused").unwrap();
        let Pixels::Rgba(surface) = &renderer.surfaces[0] else { panic!("expected static text surface") };
        assert!(surface.chunks_exact(4).any(|pixel| i16::from(pixel[0]) > i16::from(pixel[2]) + 30));
        assert!(surface.chunks_exact(4).any(|pixel| i16::from(pixel[2]) > i16::from(pixel[0]) + 30));

        let sample = CaptionSample {
            frame: 0, text: "AB".into(), highlights: vec![[0, 1]], color: [0, 255, 0, 255],
            scale: 1.0, visible: None, motion: Vec::new(), sweep: Vec::new(), box_height: None,
        };
        let mut layouts = CaptionLayoutCache::default();
        let caption = rasterize_caption_cached(160, 60, &sample, "Inter", "Regular", &[], 32.0,
            [255, 255, 255, 255], "center", None, 0.0, None, 0.0, None, None, Some(&paint), true, None, None, None, &mut layouts).unwrap();
        assert!(caption.chunks_exact(4).any(|pixel| pixel[1] > 200 && pixel[0] < 40 && pixel[2] < 40),
            "active caption highlight must remain its solid sample color");
        assert!(caption.chunks_exact(4).any(|pixel| i16::from(pixel[0]) > i16::from(pixel[2]) + 30 || i16::from(pixel[2]) > i16::from(pixel[0]) + 30),
            "untagged caption glyphs must sample the layer gradient");
    }

    #[test]
    fn explicit_rtl_repositions_mixed_text_punctuation() {
        let text = "A:\u{05d0}\u{05d1}";
        let style = TextStyle { family: "Inter".into(), style: "Regular".into(), size: 32.0, ..Default::default() };
        let paragraph = |rtl| ParagraphStyle { width: Some(240.0), rtl: Some(rtl), ..Default::default() };
        let ltr = filmcraft_text::layout_rich(text, &style, &[], &paragraph(false));
        let rtl = filmcraft_text::layout_rich(text, &style, &[], &paragraph(true));
        let punctuation = text.find(':').unwrap();
        let x = |layout: &filmcraft_text::Layout| layout.glyphs.iter()
            .find(|glyph| glyph.cluster == punctuation).map(|glyph| glyph.x).unwrap();
        assert_ne!(x(&ltr), x(&rtl), "paragraph direction must affect neutral punctuation placement");
    }

    #[test]
    fn quarter_pixel_phase_carries_to_next_origin() {
        assert_eq!(snap_glyph_x(4.874, 0.0), 4.874);
        assert_eq!(snap_glyph_x(4.875, 0.0), 5.0);
        assert_eq!(snap_glyph_x(-0.125, 0.0), 0.0);
        assert_eq!(snap_glyph_x(4.5, 0.375), 4.625);
        assert_eq!(snap_glyph_x(4.0, 0.0), 4.0);
    }

    #[test]
    fn no_wrap_text_honors_only_manual_breaks_and_reports_box_overflow() {
        // Omitting the additive property keeps the existing area-text wrap.
        assert!(Renderer::new(
            text_scene(80, 72, "Kavio Kavio", None, serde_json::json!([])),
            "unused"
        )
        .is_ok());

        // Point text keeps explicit breaks and a CSS-short line box. Its glyph
        // ink may cross the line box, but two 20 px line boxes fit 64 px.
        let manual = text_scene(80, 64, "K\nK", Some(false), serde_json::json!([]));
        assert!(Renderer::new(manual, "unused")
            .and_then(|mut renderer| renderer.render(0).map(|_| ()))
            .is_ok());

        let horizontal = match Renderer::new(
            text_scene(80, 64, "Kavio Kavio", Some(false), serde_json::json!([])),
            "unused",
        ) {
            Ok(_) => panic!("unwrapped text must not silently clip horizontally"),
            Err(error) => error,
        };
        assert!(horizontal.contains("horizontally"), "{horizontal}");
        let vertical = match Renderer::new(
            text_scene(80, 40, "A\nA\nA", Some(false), serde_json::json!([])),
            "unused",
        ) {
            Ok(_) => panic!("unwrapped text must not silently clip vertically"),
            Err(error) => error,
        };
        assert!(vertical.contains("vertically"), "{vertical}");
    }
    #[test]
    fn no_wrap_caption_and_type_on_samples_reject_unreflowed_overflow() {
        let ordinary = text_scene(
            80,
            64,
            "",
            Some(false),
            serde_json::json!([
                {"frame": 0, "text": "Kavio Kavio", "highlights": [], "color": [255, 255, 255, 255]}
            ]),
        );
        let ordinary_error = Renderer::new(ordinary, "unused")
            .unwrap()
            .render(0)
            .unwrap_err();
        assert!(ordinary_error.contains("horizontally"), "{ordinary_error}");

        // Type-on supplies the source in the layer and a sparse visibility
        // range in the sample. It must use that same full, no-wrap layout.
        let type_on = text_scene(
            80,
            64,
            "Kavio Kavio",
            Some(false),
            serde_json::json!([
                {"frame": 0, "text": "", "visible": [[0, 1]], "highlights": [], "color": [255, 255, 255, 255]}
            ]),
        );
        let type_on_error = Renderer::new(type_on, "unused")
            .unwrap()
            .render(0)
            .unwrap_err();
        assert!(type_on_error.contains("horizontally"), "{type_on_error}");
    }
    #[test]
    fn glyph_coverage_reports_layer_and_unicode_scalar_before_rendering() {
        require_glyph_coverage(
            "title",
            "Inter",
            "Regular",
            &[],
            "\u{2067}ok\u{2069}\u{200f}",
            &[],
        )
        .unwrap();
        let error = require_glyph_coverage("title", "Inter", "Regular", &[], "ok\u{10ffff}", &[])
            .unwrap_err();
        assert!(error.contains("layer title"), "{error}");
        assert!(error.contains("U+10FFFF"), "{error}");

        let mut s = scene();
        s.layers[0].content = Content::Text {
            text: String::new(),
            family: "Inter".into(),
            style: "Regular".into(),
            size: 16.0,
            color: [255, 255, 255, 255],
            align: "left".into(),
            line_height: None,
            letter_spacing: 0.0,
            font_path: None,
            font_weight: None,
            font_italic: None,
            font_fallbacks: Vec::new(),
            background: None,
            padding: 0.0,
            stroke: None,
            shadow: None,
            gradient: None,
            wrap: None,
            rtl: None,
            max_lines: None,
            max_chars_per_line: None,
            captions: vec![CaptionSample {
                frame: 0,
                text: "cue \u{10ffff}".into(),
                highlights: vec![],
                color: [255, 255, 255, 255],
                scale: 1.0,
                visible: None,
                motion: Vec::new(),
                sweep: Vec::new(),
                box_height: None,
            }],
        };
        let error = match Renderer::new(s, "unused") {
            Ok(_) => panic!("caption coverage must fail before rendering"),
            Err(error) => error,
        };
        assert!(error.contains("layer rect caption sample 0"), "{error}");
        assert!(error.contains("U+10FFFF"), "{error}");
    }
    #[test]
    fn declared_font_stack_uses_only_the_first_covering_face() {
        assert_eq!(UnicodeSegmentation::graphemes("A\u{0301}", true).count(), 1);
        assert_eq!(UnicodeSegmentation::graphemes("\u{1f469}\u{200d}\u{1f4bb}", true).count(), 1);
        let pairs = [
            ("Inter", "Noto Serif"),
            ("Noto Serif", "Inter"),
            ("JetBrains Mono", "Inter"),
        ];
        let (primary_family, fallback_family, character) = pairs
            .into_iter()
            .find_map(|(primary_family, fallback_family)| {
                let primary = filmcraft_text::fonts::face(
                    filmcraft_text::fonts::resolve(primary_family, "Regular").face,
                );
                let fallback = filmcraft_text::fonts::face(
                    filmcraft_text::fonts::resolve(fallback_family, "Regular").face,
                );
                (0x20..=0x10ffff)
                    .filter_map(char::from_u32)
                    .find(|character| {
                        !character.is_control()
                            && !primary.has_char(*character)
                            && fallback.has_char(*character)
                    })
                    .map(|character| (primary_family, fallback_family, character))
            })
            .expect("bundled faces must provide one deterministic fallback scalar");
        let text = format!("A{character}B");
        let fallbacks = vec![FontFallback {
            family: fallback_family.into(),
            style: "Regular".into(),
            font_path: None,
            font_weight: None,
            font_italic: None,
        }];
        let style = TextStyle {
            family: primary_family.into(),
            style: "Regular".into(),
            size: 32.0,
            ..Default::default()
        };
        let runs = font_fallback_runs(
            "title",
            primary_family,
            "Regular",
            &fallbacks,
            &text,
            None,
            &style,
        )
        .unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].range, 1..1 + character.len_utf8());
        assert_eq!(runs[0].style.family, fallback_family);
        let layout = filmcraft_text::layout_rich(&text, &style, &runs, &ParagraphStyle::default());
        assert!(layout
            .glyphs
            .iter()
            .any(|glyph| glyph.run == 1 && glyph.cluster == 1));
        let caption = CaptionSample {
            frame: 0,
            text: text.clone(),
            highlights: Vec::new(),
            color: [255, 255, 255, 255],
            scale: 1.0,
            visible: None,
            motion: Vec::new(),
            sweep: Vec::new(),
            box_height: None,
        };
        let caption_pixels = rasterize_caption(
            160,
            80,
            &caption,
            primary_family,
            "Regular",
            &fallbacks,
            32.0,
            [255, 255, 255, 255],
            "left",
            None,
            0.0,
            None,
            0.0,
            None,
            None,
        )
        .unwrap();
        assert!(caption_pixels.chunks_exact(4).any(|pixel| pixel[3] > 0));
        let mut scene = scene();
        scene.width = 160;
        scene.height = 80;
        scene.layers[0].width = 160;
        scene.layers[0].height = 80;
        scene.layers[0].content = Content::Text {
            text,
            family: primary_family.into(),
            style: "Regular".into(),
            size: 32.0,
            color: [255, 255, 255, 255],
            align: "left".into(),
            line_height: None,
            letter_spacing: 0.0,
            font_path: None,
            font_weight: None,
            font_italic: None,
            font_fallbacks: fallbacks,
            background: None,
            padding: 0.0,
            stroke: None,
            shadow: None,
            gradient: None,
            wrap: None,
            rtl: None,
            max_lines: None,
            max_chars_per_line: None,
            captions: Vec::new(),
        };
        assert!(Renderer::new(scene, "unused")
            .unwrap()
            .render(0)
            .unwrap()
            .iter()
            .any(|pixel| *pixel > 0));
    }

    #[test]
    fn protected_font_clusters_select_one_common_fallback_face() {
        assert_eq!(
            UnicodeSegmentation::graphemes("A\u{0305}\u{0915}\u{094d}\u{0937}", true).collect::<Vec<_>>(),
            vec!["A\u{0305}", "\u{0915}\u{094d}\u{0937}"]
        );

        let faces = [[true, false], [true, true]];
        let cluster: Vec<_> = "A\u{0305}".char_indices().collect();
        let selected = first_common_face(&cluster, &faces, |face, character| {
            if character == 'A' { face[0] } else { face[1] }
        });
        assert_eq!(selected, Ok(Some(1)));

        let split = [[true, false], [false, true]];
        assert_eq!(first_common_face(&cluster, &split, |face, character| {
            if character == 'A' { face[0] } else { face[1] }
        }), Err(FaceSelectionError::NoCommon));
        assert_eq!(first_common_face(&cluster, &[[true, false]], |face, character| {
            if character == 'A' { face[0] } else { face[1] }
        }), Err(FaceSelectionError::Missing('\u{0305}')));
    }

    #[test]
    fn multilingual_caption_ranges_and_ellipsis_share_extended_graphemes() {
        let cases = [
            ("\u{0915}\u{093e}", 2),             // Devanagari spacing vowel sign
            ("\u{05d0}\u{0591}", 2),             // Hebrew letter + cantillation mark
            ("\u{0628}\u{0651}", 2),             // Arabic letter + shadda
            ("\u{0915}\u{094d}\u{0937}", 3),    // Devanagari virama conjunct
            ("\u{1f1ee}\u{1f1ea}", 2),           // regional-indicator flag
            ("\u{1f469}\u{200d}\u{1f4bb}", 3),  // emoji ZWJ sequence
        ];
        for (text, scalar_count) in cases {
            let cluster = UnicodeSegmentation::graphemes(text, true).collect::<Vec<_>>();
            let mut boundaries = UnicodeSegmentation::grapheme_indices(text, true)
                .map(|(offset, _)| offset)
                .collect::<Vec<_>>();
            boundaries.push(text.len());
            assert_eq!(cluster, vec![text], "{text:?}");
            assert_eq!(text.chars().count(), scalar_count);
            let first_end = text.chars().next().unwrap().len_utf8();
            assert_eq!(expand_to_grapheme_range([0, first_end], &boundaries), [0, text.len()]);
            assert_eq!(previous_ellipsis_boundary(text, text.len()), Some(0));
        }

        let text = "\u{0915}\u{094d}\u{0937}x";
        let split = text.chars().next().unwrap().len_utf8();
        let sample = CaptionSample {
            frame: 0,
            text: text.into(),
            highlights: vec![[0, split]],
            color: [255; 4],
            scale: 1.0,
            visible: Some(vec![[0, split]]),
            motion: Vec::new(),
            sweep: vec![[0, split]],
            box_height: None,
        };
        let normalized = normalize_caption_ranges(&sample);
        let conjunct_end = text.len() - 1;
        assert_eq!(normalized.highlights, vec![[0, conjunct_end]]);
        assert_eq!(normalized.visible, Some(vec![[0, conjunct_end]]));
        assert_eq!(normalized.sweep, vec![[0, conjunct_end]]);
        assert!(matches!(normalize_caption_ranges(&normalized), Cow::Borrowed(_)));
    }
    #[test]
    fn explicit_local_font_uses_exact_declared_bytes() {
        let path = std::env::temp_dir().join(format!(
            "kavio-font-{}-{}.ttf",
            std::process::id(),
            std::thread::current().name().unwrap_or("test")
        ));
        std::fs::write(
            &path,
            include_bytes!("../vendor/filmcraft/assets/fonts/Inter-Regular.ttf"),
        )
        .unwrap();
        let mut s = scene();
        s.width = 160;
        s.height = 60;
        s.layers[0].width = 160;
        s.layers[0].height = 60;
        s.layers[0].content = Content::Text {
            text: "Kavio".into(),
            family: "Inter".into(),
            style: "Regular".into(),
            size: 32.0,
            color: [255, 255, 255, 255],
            align: "left".into(),
            line_height: None,
            letter_spacing: 0.0,
            font_path: Some(path.to_string_lossy().into_owned()),
            font_weight: Some(400),
            font_italic: Some(false),
            font_fallbacks: Vec::new(),
            background: None,
            padding: 0.0,
            stroke: None,
            shadow: None,
            gradient: None,
            wrap: None,
            rtl: None,
            max_lines: None,
            max_chars_per_line: None,
            captions: Vec::new(),
        };
        let result = Renderer::new(s, "unused")
            .and_then(|mut renderer| renderer.render(0).map(|pixels| pixels.to_vec()));
        let _ = std::fs::remove_file(path);
        assert!(result.unwrap().iter().any(|&pixel| pixel > 0));
    }
    #[test]
    fn explicit_weights_are_css_steps_and_bundled_faces_stay_exact() {
        for weight in (100..=900).step_by(100) {
            assert!(supported_explicit_font_weight(weight));
        }
        for weight in [0, 99, 150, 950] {
            assert!(!supported_explicit_font_weight(weight));
        }
        let text = |style: &str, weight, italic| Content::Text {
            text: "Kavio".into(), family: "Inter".into(), style: style.into(), size: 16.0,
            color: [255, 255, 255, 255], align: "left".into(), line_height: None, letter_spacing: 0.0,
            font_path: None, font_weight: weight, font_italic: italic, font_fallbacks: Vec::new(),
            background: None, padding: 0.0, stroke: None, shadow: None, gradient: None, wrap: None,
            rtl: None, max_lines: None, max_chars_per_line: None, captions: Vec::new(),
        };
        for style in ["Regular", "Italic", "Regular Italic"] {
            let mut exact = scene();
            exact.layers[0].width = 128;
            exact.layers[0].height = 48;
            exact.layers[0].content = text(style, None, None);
            Renderer::new(exact, "unused").unwrap();
        }
        let mut nearby = scene();
        nearby.layers[0].content = text("Light", None, None);
        assert!(matches!(Renderer::new(nearby, "unused"), Err(message)
            if message.contains("bundled font weight is unsupported")));
        let mut partial = scene();
        partial.layers[0].content = text("Regular", Some(400), None);
        assert!(matches!(Renderer::new(partial, "unused"), Err(message)
            if message.contains("Incomplete explicit native font selection")));
    }
    #[test]
    fn explicit_local_font_rejects_incomplete_descriptor() {
        let mut s = scene();
        s.layers[0].content = Content::Text {
            text: "Kavio".into(),
            family: "Inter".into(),
            style: "Regular".into(),
            size: 16.0,
            color: [255, 255, 255, 255],
            align: "left".into(),
            line_height: None,
            letter_spacing: 0.0,
            font_path: Some("/tmp/kavio-font.ttf".into()),
            font_weight: None,
            font_italic: None,
            font_fallbacks: Vec::new(),
            background: None,
            padding: 0.0,
            stroke: None,
            shadow: None,
            gradient: None,
            wrap: None,
            rtl: None,
            max_lines: None,
            max_chars_per_line: None,
            captions: Vec::new(),
        };
        assert!(
            matches!(Renderer::new(s, "unused"), Err(message) if message.contains("Incomplete explicit native font selection"))
        );
    }
    #[test]
    fn text_stroke_and_shadow_change_the_decoded_surface() {
        let mut s = scene();
        s.width = 160;
        s.height = 80;
        s.background = [40, 40, 40, 255];
        s.layers[0].width = 160;
        s.layers[0].height = 80;
        s.layers[0].content = Content::Text {
            text: "Hi".into(),
            family: "Inter".into(),
            style: "Regular".into(),
            size: 48.0,
            color: [255, 255, 255, 255],
            align: "left".into(),
            line_height: None,
            letter_spacing: 0.0,
            font_path: None,
            font_weight: None,
            font_italic: None,
            font_fallbacks: Vec::new(),
            background: None,
            padding: 0.0,
            stroke: Some(TextStroke {
                color: [255, 0, 0, 255],
                width: 3.0,
            }),
            shadow: Some(TextShadow {
                color: [0, 0, 0, 255],
                x: 4.0,
                y: 4.0,
                blur: 2.0,
            }),
            gradient: None,
            wrap: None,
            rtl: None,
            max_lines: None,
            max_chars_per_line: None,
            captions: Vec::new(),
        };
        let frame = Renderer::new(s, "unused")
            .unwrap()
            .render(0)
            .unwrap()
            .to_vec();
        assert!(frame
            .chunks_exact(3)
            .any(|p| p[0] != 40 || p[1] != 40 || p[2] != 40));
        assert!(frame
            .chunks_exact(3)
            .any(|p| p[0] < 35 && p[1] < 35 && p[2] < 35));
    }
    #[test]
    fn captions_update_on_sample_boundaries_and_color_highlight_runs() {
        let mut s = scene();
        s.width = 160;
        s.height = 60;
        s.layers[0].width = 160;
        s.layers[0].height = 60;
        s.layers[0].content = Content::Text {
            text: String::new(),
            family: "Inter".into(),
            style: "Regular".into(),
            size: 32.0,
            color: [255, 255, 255, 255],
            align: "left".into(),
            line_height: None,
            letter_spacing: 0.0,
            font_path: None,
            font_weight: None,
            font_italic: None,
            font_fallbacks: Vec::new(),
            background: None,
            padding: 0.0,
            stroke: None,
            shadow: None,
            gradient: None,
            wrap: None,
            rtl: None,
            max_lines: None,
            max_chars_per_line: None,
            captions: vec![
                CaptionSample {
                    frame: 0,
                    text: "Hi".into(),
                    highlights: vec![[0, 1]],
                    color: [255, 0, 0, 255],
                    scale: 1.0,
                    visible: None,
                    motion: Vec::new(),
                    sweep: Vec::new(),
                    box_height: None,
                },
                CaptionSample {
                    frame: 2,
                    text: String::new(),
                    highlights: vec![],
                    color: [255, 0, 0, 255],
                    scale: 1.0,
                    visible: None,
                    motion: Vec::new(),
                    sweep: Vec::new(),
                    box_height: None,
                },
            ],
        };
        let mut r = Renderer::new(s, "unused").unwrap();
        let first = r.render(0).unwrap().to_vec();
        assert!(first
            .chunks_exact(3)
            .any(|p| p[0] > 100 && p[1] < 30 && p[2] < 30));
        assert!(first
            .chunks_exact(3)
            .any(|p| p[0] > 100 && p[1] > 100 && p[2] > 100));
        assert_eq!(r.render(1).unwrap(), first);
        assert!(r.render(2).unwrap().iter().all(|&pixel| pixel == 0));
    }
    #[test]
    fn whitespace_caption_is_a_transparent_surface() {
        let sample = CaptionSample {
            frame: 0,
            text: " \t ".into(),
            highlights: vec![],
            color: [255, 0, 0, 255],
            scale: 1.0,
            visible: None,
            motion: Vec::new(),
            sweep: Vec::new(),
            box_height: None,
        };
        assert!(rasterize_caption(
            20,
            20,
            &sample,
            "Inter",
            "Regular",
            &[],
            16.0,
            [255, 255, 255, 255],
            "left",
            None,
            0.0,
            None,
            0.0,
            None,
            None,
        )
        .unwrap()
        .iter()
        .all(|&pixel| pixel == 0));
    }

    #[test]
    fn caption_box_height_paints_top_box_and_keeps_retained_rows_transparent() {
        let empty = CaptionSample {
            frame: 0,
            text: String::new(),
            highlights: Vec::new(),
            color: [255, 255, 255, 255],
            scale: 1.0,
            visible: None,
            motion: Vec::new(),
            sweep: Vec::new(),
            box_height: Some(0),
        };
        let zero = rasterize_caption(
            32, 48, &empty, "Inter", "Regular", &[], 20.0, [255, 255, 255, 255],
            "left", None, 0.0, Some([20, 30, 40, 255]), 0.0, None, None,
        )
        .unwrap();
        assert!(zero.iter().all(|pixel| *pixel == 0));

        let padded = CaptionSample { box_height: Some(12), ..empty.clone() };
        let padded_pixels = rasterize_caption(
            32, 48, &padded, "Inter", "Regular", &[], 20.0, [255, 255, 255, 255],
            "left", None, 0.0, Some([20, 30, 40, 255]), 0.0, None, None,
        )
        .unwrap();
        assert!(padded_pixels[..32 * 12 * 4]
            .chunks_exact(4)
            .all(|pixel| pixel == [20, 30, 40, 255]));
        assert!(padded_pixels[32 * 12 * 4..].iter().all(|pixel| *pixel == 0));

        let glyphs = CaptionSample {
            text: "Hi".into(),
            box_height: Some(32),
            ..empty.clone()
        };
        let glyph_pixels = rasterize_caption(
            96, 60, &glyphs, "Inter", "Regular", &[], 20.0, [255, 255, 255, 255],
            "left", None, 0.0, Some([20, 30, 40, 255]), 2.0, None, None,
        )
        .unwrap();
        assert!(glyph_pixels[..96 * 32 * 4]
            .chunks_exact(4)
            .any(|pixel| pixel != [20, 30, 40, 255]));
        assert!(glyph_pixels[96 * 32 * 4..].iter().all(|pixel| *pixel == 0));

        let mut cache = CaptionLayoutCache::default();
        rasterize_caption_cached(
            96, 60, &glyphs, "Inter", "Regular", &[], 20.0, [255, 255, 255, 255],
            "left", None, 0.0, Some([20, 30, 40, 255]), 2.0, None, None, None,
            true, None, None, None, &mut cache,
        )
        .unwrap();
        let taller = CaptionSample { box_height: Some(40), ..glyphs.clone() };
        rasterize_caption_cached(
            96, 60, &taller, "Inter", "Regular", &[], 20.0, [255, 255, 255, 255],
            "left", None, 0.0, Some([20, 30, 40, 255]), 2.0, None, None, None,
            true, None, None, None, &mut cache,
        )
        .unwrap();
        assert_eq!(cache.entries.len(), 2, "caption layouts retain their box height");

        let too_tall = text_scene(32, 48, "", Some(true), serde_json::json!([
            {"frame": 0, "text": "", "highlights": [], "color": [255, 255, 255, 255], "boxHeight": 49}
        ]));
        assert!(Renderer::new(too_tall, "unused").is_err());
        let zero_with_glyphs = text_scene(32, 48, "", Some(true), serde_json::json!([
            {"frame": 0, "text": "Hi", "highlights": [], "color": [255, 255, 255, 255], "boxHeight": 0}
        ]));
        assert!(Renderer::new(zero_with_glyphs, "unused").is_err());
    }
    #[test]
    fn caption_visibility_filters_glyphs_without_changing_layout() {
        let full = CaptionSample {
            frame: 0,
            text: "AB".into(),
            highlights: vec![],
            color: [255, 255, 255, 255],
            scale: 1.0,
            visible: None,
            motion: Vec::new(),
            sweep: Vec::new(),
            box_height: None,
        };
        let first = CaptionSample {
            visible: Some(vec![[0, 1]]),
            ..full.clone()
        };
        let full_pixels = rasterize_caption(
            160,
            80,
            &full,
            "Inter",
            "Regular",
            &[],
            44.0,
            [255, 255, 255, 255],
            "center",
            None,
            0.0,
            None,
            0.0,
            None,
            None,
        )
        .unwrap();
        let first_pixels = rasterize_caption(
            160,
            80,
            &first,
            "Inter",
            "Regular",
            &[],
            44.0,
            [255, 255, 255, 255],
            "center",
            None,
            0.0,
            None,
            0.0,
            None,
            None,
        )
        .unwrap();
        let left_ink = |pixels: &[u8]| {
            pixels
                .chunks_exact(4)
                .enumerate()
                .filter(|(_, pixel)| pixel[0] > 180 && pixel[1] > 180 && pixel[2] > 180)
                .map(|(index, _)| index % 160)
                .min()
                .unwrap()
        };
        assert_eq!(left_ink(&first_pixels), left_ink(&full_pixels));
        assert!(
            first_pixels.iter().filter(|&&pixel| pixel > 180).count()
                < full_pixels.iter().filter(|&&pixel| pixel > 180).count()
        );
    }
    #[test]
    fn caption_sweep_paints_under_ink_and_does_not_leak_between_samples() {
        let swept = CaptionSample {
            frame: 0,
            text: "AB\nCD".into(),
            highlights: vec![],
            color: [0, 255, 0, 128],
            scale: 1.0,
            visible: Some(vec![[0, 5]]),
            motion: Vec::new(),
            sweep: vec![[0, 2], [3, 5]],
            box_height: None,
        };
        let plain = CaptionSample { sweep: Vec::new(), ..swept.clone() };
        let draw = |sample: &CaptionSample| rasterize_caption(
            160, 100, sample, "Inter", "Regular", &[], 32.0, [255, 255, 255, 255],
            "left", None, 0.0, None, 0.0, None, None,
        ).unwrap();
        let pixels = draw(&swept);
        assert!(pixels.chunks_exact(4).any(|pixel| pixel[1] > 200 && pixel[0] < 30 && pixel[3] >= 120),
            "sweep backdrop must remain visible beneath gaps around glyph ink");
        assert!(pixels.chunks_exact(4).any(|pixel| pixel[0] > 200 && pixel[1] > 200 && pixel[2] > 200),
            "glyph ink must remain above the sweep backdrop");

        let mut layouts = CaptionLayoutCache::default();
        let cached_swept = rasterize_caption_cached(160, 100, &swept, "Inter", "Regular", &[], 32.0,
            [255, 255, 255, 255], "left", None, 0.0, None, 0.0, None, None, None, true, None, None, None, &mut layouts).unwrap();
        let cached_plain = rasterize_caption_cached(160, 100, &plain, "Inter", "Regular", &[], 32.0,
            [255, 255, 255, 255], "left", None, 0.0, None, 0.0, None, None, None, true, None, None, None, &mut layouts).unwrap();
        assert_ne!(cached_swept, cached_plain);
        assert!(!cached_plain.chunks_exact(4).any(|pixel| pixel[1] > 200 && pixel[0] < 30),
            "a later unswept sample must not retain backdrop paint");
    }
    #[test]
    fn caption_sweep_validation_is_fail_closed() {
        let invalid = [
            serde_json::json!([[0, 1], [0, 1]]),
            serde_json::json!([[1, 1]]),
            serde_json::json!([[0, 3]]),
        ];
        for sweep in invalid {
            let scene = text_scene(120, 60, "AB", Some(true), serde_json::json!([
                {"frame": 0, "text": "", "visible": [[0, 2]], "highlights": [], "color": [0, 255, 0, 128], "sweep": sweep}
            ]));
            assert!(Renderer::new(scene, "unused").is_err());
        }
        let owned_text = text_scene(120, 60, "AB", Some(true), serde_json::json!([
            {"frame": 0, "text": "AB", "visible": [[0, 2]], "highlights": [], "color": [0, 255, 0, 128], "sweep": [[0, 1]]}
        ]));
        assert!(Renderer::new(owned_text, "unused").is_err());
    }
    #[test]
    fn caption_layout_cache_reuses_type_on_source_layouts() {
        let text = "Kavio caption ".repeat(4);
        let style = TextStyle {
            family: "Inter".into(),
            style: "Regular".into(),
            size: 32.0,
            ..Default::default()
        };
        let mut cache = CaptionLayoutCache::default();
        let prime = cache
            .get_or_insert(&text, 80, || {
                let runs =
                    font_fallback_runs("caption", "Inter", "Regular", &[], &text, None, &style)?;
                Ok(filmcraft_text::layout_rich(
                    &text,
                    &style,
                    &runs,
                    &ParagraphStyle::default(),
                ))
            })
            .unwrap();
        assert!(!prime.glyphs.is_empty());
        let cached = cache
            .get_or_insert(&text, 80, || unreachable!("warm caption layout must be cached"))
            .unwrap();
        assert!(Arc::ptr_eq(&cached, &prime));
        assert_eq!(cache.text_bytes, text.len());
        for i in 1..MAX_CAPTION_LAYOUTS {
            cache
                .get_or_insert(&i.to_string(), 80, || Ok(prime.clone()))
                .unwrap();
        }
        cache.get_or_insert(&text, 80, || unreachable!()).unwrap();
        cache.get_or_insert("new", 80, || Ok(prime.clone())).unwrap();
        assert_eq!(cache.entries.len(), MAX_CAPTION_LAYOUTS);
        assert!(cache.entries.iter().any(|entry| entry.text == text));
        assert!(!cache.entries.iter().any(|entry| entry.text == "1"));
        assert_eq!(
            cache.text_bytes,
            cache
                .entries
                .iter()
                .map(|entry| entry.text.len())
                .sum::<usize>()
        );
    }
    #[test]
    fn caption_layout_cache_preserves_visible_range_pixels() {
        let full = CaptionSample {
            frame: 0,
            text: "Kavio caption".into(),
            highlights: vec![[0, 5]],
            color: [0, 255, 0, 255],
            scale: 1.0,
            visible: None,
            motion: Vec::new(),
            sweep: Vec::new(),
            box_height: None,
        };
        let visible = CaptionSample {
            visible: Some(vec![[0, 5]]),
            ..full.clone()
        };
        let fresh = rasterize_caption(
            200,
            80,
            &visible,
            "Inter",
            "Regular",
            &[],
            32.0,
            [255, 255, 255, 255],
            "left",
            None,
            0.0,
            None,
            0.0,
            None,
            None,
        )
        .unwrap();
        let mut layouts = CaptionLayoutCache::default();
        let cached = rasterize_caption_cached(
            200,
            80,
            &full,
            "Inter",
            "Regular",
            &[],
            32.0,
            [255, 255, 255, 255],
            "left",
            None,
            0.0,
            None,
            0.0,
            None,
            None,
            None,
            true,
            None,
            None,
            None,
            &mut layouts,
        )
        .unwrap();
        let cached_visible = rasterize_caption_cached(
            200,
            80,
            &visible,
            "Inter",
            "Regular",
            &[],
            32.0,
            [255, 255, 255, 255],
            "left",
            None,
            0.0,
            None,
            0.0,
            None,
            None,
            None,
            true,
            None,
            None,
            None,
            &mut layouts,
        )
        .unwrap();
        assert_ne!(cached, cached_visible);
        assert_eq!(cached_visible, fresh);
        assert_eq!(layouts.entries.len(), 1);
    }
    #[test]
    fn caption_highlight_scale_expands_paint_without_relaying_out_text() {
        let plain = CaptionSample {
            frame: 0,
            text: "hello world".into(),
            highlights: vec![[0, 5]],
            color: [0, 255, 0, 255],
            scale: 1.0,
            visible: None,
            motion: Vec::new(),
            sweep: Vec::new(),
            box_height: None,
        };
        let scaled = CaptionSample {
            scale: 1.5,
            ..plain.clone()
        };
        let draw = |sample: &CaptionSample| {
            rasterize_caption(
                320,
                120,
                sample,
                "Inter",
                "Regular",
                &[],
                44.0,
                [255, 255, 255, 255],
                "center",
                None,
                0.0,
                None,
                0.0,
                None,
                None,
            )
            .unwrap()
        };
        let plain_pixels = draw(&plain);
        let scaled_pixels = draw(&scaled);
        let green = |pixels: &[u8]| {
            pixels
                .chunks_exact(4)
                .filter(|pixel| pixel[1] > 180 && pixel[0] < 80 && pixel[2] < 80)
                .count()
        };
        assert!(green(&scaled_pixels) > green(&plain_pixels));
        let hidden = draw(&CaptionSample {
            scale: 0.0,
            ..plain.clone()
        });
        assert_eq!(green(&hidden), 0);
        assert!(hidden.chunks_exact(4).any(|p| p[0] == 255 && p[3] > 0));
        let multi = CaptionSample {
            text: "hello\nworld".into(),
            highlights: vec![[0, 11]],
            scale: 0.8,
            ..plain
        };
        assert!(green(&draw(&multi)) > 0);
    }
    #[test]
    fn video_source_sampling_is_monotonic_and_rate_aware() {
        assert_eq!(source_frame_index(10, 10, 7, 0.5).unwrap(), 7);
        assert_eq!(source_frame_index(10, 11, 7, 0.5).unwrap(), 7);
        assert_eq!(source_frame_index(10, 12, 7, 0.5).unwrap(), 8);
        assert_eq!(source_frame_index(10, 13, 7, 2.0).unwrap(), 13);
        assert_eq!(source_frame_index(10, 99, 7, 0.0).unwrap(), 7);
        assert!(source_frame_index(10, 9, 0, 1.0).is_err());
    }
    #[test]
    fn finite_video_loops_wrap_forward_and_reverse_at_the_trim_range() {
        let forward: Layer = serde_json::from_value(serde_json::json!({
            "id":"loop", "width":1, "height":1, "anchor":[0,0],
            "start":10, "end":16, "states":[],
            "content":{"kind":"video", "path":"/tmp/loop.mp4", "fit":"cover",
                "fps":30.0, "offset_frames":4, "trim_end_frames":8,
                "playback_rate":1.5, "looped":true}
        })).unwrap();
        assert_eq!(video_sample_index(&forward, 10).unwrap(), 4);
        assert_eq!(video_sample_index(&forward, 11).unwrap(), 5);
        assert_eq!(video_sample_index(&forward, 12).unwrap(), 7);
        assert_eq!(video_sample_index(&forward, 13).unwrap(), 4);

        let reverse: Layer = serde_json::from_value(serde_json::json!({
            "id":"reverse-loop", "width":1, "height":1, "anchor":[0,0],
            "start":20, "end":24, "states":[],
            "content":{"kind":"video", "path":"/tmp/loop.mp4", "fit":"cover",
                "fps":30.0, "offset_frames":4, "trim_end_frames":8,
                "playback_rate":1.0, "reverse_frames":4, "looped":true}
        })).unwrap();
        assert_eq!(video_sample_index(&reverse, 20).unwrap(), 7);
        assert_eq!(video_sample_index(&reverse, 21).unwrap(), 6);
        assert_eq!(video_sample_index(&reverse, 23).unwrap(), 4);
    }
    #[test]
    fn offset_video_loop_requires_an_explicit_trim_end() {
        let path = std::env::temp_dir().join(format!("kavio-loop-{}.mp4", std::process::id()));
        std::fs::write(&path, []).unwrap();
        let mut scene: Scene = serde_json::from_value(serde_json::json!({
            "protocol":2, "width":1, "height":1, "frames":1, "background":[0,0,0,255],
            "layers":[{"id":"loop", "width":1, "height":1, "anchor":[0,0],
                "start":0, "end":1,
                "states":[{"frame":0,"x":0,"y":0,"scale":1,"rotation":0,"opacity":1}],
                "content":{"kind":"video",
                "path":path, "fit":"cover", "fps":30.0, "offset_frames":1,
                "playback_rate":1.0, "looped":true}}]
        })).unwrap();
        assert!(scene.validate().unwrap_err().contains("Invalid native video settings"));
        let Content::Video { looped, .. } = &mut scene.layers[0].content else { unreachable!() };
        *looped = false;
        assert!(scene.validate().is_ok());
        let legacy: Content = serde_json::from_value(serde_json::json!({
            "kind":"video", "path":"/tmp/legacy.mp4", "fit":"cover",
            "fps":30.0, "offset_frames":0, "playback_rate":1.0
        })).unwrap();
        assert!(matches!(legacy, Content::Video { looped: false, .. }));
        let _ = std::fs::remove_file(path);
    }
    #[test]
    fn subject_cover_filter_uses_clamped_overflow_geometry() {
        assert_eq!(
            subject_cover_filter(160, 90, &VideoCrop { x: 0.0, y: 1.0, samples: vec![] }),
            "crop=160:90:min(max((iw-ow)*0.00000000\\,0)\\,iw-ow):min(max((ih-oh)*1.00000000\\,0)\\,ih-oh)"
        );
    }
    #[test]
    fn video_validation_refuses_remote_reverse_and_invalid_rates() {
        let mut s = scene();
        s.layers[0].content = Content::Video {
            path: "https://example.test/video.mp4".into(),
            fit: "cover".into(),
            fps: 30.0,
            offset_frames: 0,
            reverse_frames: None,
            trim_end_frames: None,
            looped: false,
            crop: None,
            playback_rate: 1.0,
        };
        assert!(s.validate().is_err());
        s.layers[0].content = Content::Video {
            path: "/dev/null".into(),
            fit: "cover".into(),
            fps: 30.0,
            offset_frames: 0,
            reverse_frames: None,
            trim_end_frames: None,
            looped: false,
            crop: None,
            playback_rate: -1.0,
        };
        assert!(s.validate().is_err());
    }
}
