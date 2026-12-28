//! Optional Metal helper. Rust owns the scene, source clock and retained pixels.
//! No platform dependencies or unsafe FFI in the portable renderer.
use super::{advance_caption, advance_video, transitions, Pixels, Renderer, Result};
use super::{video_sample_index, Content, Decoder, Scene};
use std::io::{BufWriter, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};

#[derive(Clone, Copy)]
pub enum MetalCodec {
    H264,
    Hevc,
}

struct Metal {
    child: Child,
    input: BufWriter<ChildStdin>,
}

impl Drop for Metal {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn pixels(surface: &Pixels) -> &[u8] {
    match surface {
        Pixels::Solid(c) => c,
        Pixels::Rgba(data) => data,
        Pixels::Video(v) => &v.current,
        Pixels::Reverse(v) => v.pixels(),
        Pixels::DeviceVideo(_) => unreachable!("no host pixels for device video"),
        Pixels::Caption(c) => &c.current,
    }
}

// A retained source picture may be reframed independently of its decode clock.
fn focus_changed(layer: &super::Layer, frame: usize) -> bool {
    let Content::Video { crop: Some(crop), .. } = &layer.content else { return false };
    if frame <= layer.start || frame >= layer.end || crop.samples.is_empty() { return false; }
    let local = frame - layer.start;
    super::crop_focus(crop, local) != super::crop_focus(crop, local - 1)
}

impl Metal {
    fn start(
        renderer: &Renderer,
        output: Option<(&str, u32, MetalCodec)>,
        count: usize,
    ) -> Result<Self> {
        let scene = &renderer.scene;
        if scene.layers.len() > 32
            || scene.layers.iter().any(|l| {
                l.states
                    .iter()
                    .any(|s| !metal_effects_supported(s.effects.as_ref()))
            })
        {
            return Err("Metal supports up to 32 layers with shape, procedural, and retained asset masks, color controls, and inset/circle/diamond/diagonal reveals and clock/bars/grid/tile patterns. Other effects require CPU compositing.".into());
        }
        // Reserve for each layer's largest radius, including frames outside
        // the current window. Two RGBA16F surfaces per blurred layer.
        let mut blur_bytes = 0usize;
        let mut slots = 0;
        for layer in &scene.layers {
            let sigma = layer
                .states
                .iter()
                .filter_map(|s| s.effects.as_ref()?.blur)
                .fold(0.0f32, f32::max);
            if sigma <= 0.01 {
                continue;
            }
            let pad = (sigma * 3.0).ceil() as usize;
            blur_bytes += (layer.width + 2 * pad) * (layer.height + 2 * pad) * 16;
            slots += 1;
            if slots > 8 || blur_bytes > 256 * 1024 * 1024 {
                return Err("Metal blur exceeds 8 layers or 256 MiB of scratch textures".into());
            }
        }
        if !cfg!(target_os = "macos") {
            return Err("Metal requires macOS".into());
        }
        let path = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .with_file_name("kavio-metal");
        let version = Command::new(&path)
            .arg("--protocol-version")
            .output()
            .map_err(|e| format!("Cannot inspect kavio-metal helper: {e}"))?;
        if !version.status.success() || version.stdout != b"kavio-metal-protocol=12\n" {
            return Err("kavio-metal helper protocol mismatch; rebuild the sibling helper with native/metal/build.sh".into());
        }
        let (target, fps, codec) = output.unwrap_or(("-", 30, MetalCodec::H264));
        let mode = match (output.is_some(), codec) {
            (false, _) => "rgb",
            (true, MetalCodec::H264) => "shared",
            (true, MetalCodec::Hevc) => "shared-hevc",
        };
        let mut child = Command::new(path)
            .arg(mode)
            .arg(target)
            .arg(fps.to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Cannot start kavio-metal: {e}"))?;
        let input = BufWriter::new(child.stdin.take().expect("piped stdin"));
        let mut session = Self { child, input };
        session
            .header(renderer, count)
            .map_err(|e| format!("Metal initialization failed: {e}"))?;
        Ok(session)
    }

    fn header(&mut self, r: &Renderer, count: usize) -> std::io::Result<()> {
        let scene = &r.scene;
        let word = |n: usize| (n as u32).to_le_bytes();
        for n in [scene.width, scene.height, count, scene.layers.len()] {
            self.input.write_all(&word(n))?;
        }
        self.input.write_all(&scene.background)?;
        for (layer, surface) in scene.layers.iter().zip(&r.surfaces) {
            self.input.write_all(&word(layer.width))?;
            self.input.write_all(&word(layer.height))?;
            if let (Pixels::DeviceVideo(_), Content::Video { path, fps, fit, crop, looped, offset_frames, trim_end_frames, .. }) =
                (surface, &layer.content)
            {
                // The helper already has the compressed track metadata. Send the
                // requested fit and let it derive source dimensions without a probe.
                let mode: u32 = match (fit.as_str(), crop.is_some()) {
                    ("cover", false) => 0,
                    ("fill", false) => 1,
                    ("contain", false) => 2,
                    ("none", false) => 3,
                    ("cover", true) => 4,
                    _ => return Err(std::io::Error::other("Invalid device video fit")),
                };
                self.input.write_all(&u32::MAX.to_le_bytes())?;
                // The old reader rejects unknown fit modes before consuming
                // extra bytes. Ordinary device records are unchanged.
                let mode = if *looped { mode | 0x100 } else { mode };
                self.input.write_all(&mode.to_le_bytes())?;
                self.input.write_all(&word(path.len()))?;
                self.input.write_all(path.as_bytes())?;
                self.input.write_all(&fps.to_le_bytes())?;
                if *looped {
                    let end = trim_end_frames.ok_or_else(|| std::io::Error::other("Missing device loop end"))?;
                    self.input.write_all(&word(*offset_frames))?;
                    self.input.write_all(&word(end))?;
                }
                continue;
            }
            let data = pixels(surface);
            self.input
                .write_all(&word(if matches!(surface, Pixels::Solid(_)) {
                    0
                } else {
                    data.len()
                }))?;
            self.input.write_all(data)?;
        }
        let mut offsets = vec![u32::MAX; scene.layers.len()];
        let mut matte_bytes = 0usize;
        for (index, (layer, coverage)) in scene.layers.iter().zip(&r.masks).enumerate() {
            let Some(coverage) = coverage else { continue };
            if coverage.width != layer.width
                || coverage.height != layer.height
                || coverage.pixels.len() != layer.width.saturating_mul(layer.height)
            {
                return Err(std::io::Error::other("retained mask dimensions do not match its layer"));
            }
            let offset = u32::try_from(matte_bytes)
                .map_err(|_| std::io::Error::other("retained mask offset exceeds Metal range"))?;
            matte_bytes = matte_bytes
                .checked_add(coverage.pixels.len())
                .ok_or_else(|| std::io::Error::other("retained mask size overflow"))?;
            offsets[index] = offset;
        }
        if matte_bytes > super::MAX_MASK_BYTES {
            return Err(std::io::Error::other("retained masks exceed Metal's 64 MiB limit"));
        }
        self.input.write_all(&word(matte_bytes))?;
        for offset in &offsets {
            self.input.write_all(&offset.to_le_bytes())?;
        }
        for coverage in r.masks.iter().flatten() {
            self.input.write_all(&coverage.pixels)?;
        }
        Ok(())
    }

    fn submit(
        &mut self,
        r: &Renderer,
        frame: usize,
        changed: u32,
        redraw: bool,
    ) -> std::io::Result<()> {
        self.input.write_all(&[u8::from(redraw)])?;
        if !redraw {
            return self.input.flush();
        }
        self.input.write_all(&changed.to_le_bytes())?;
        for (i, layer) in r.scene.layers.iter().enumerate() {
            let mut record = [0f32; 7];
            let mut mask = 0u32;
            let mut mask_opacity = 1.0f32;
            let mut color = [0.0, 1.0, 1.0, 1.0, 255.0, 255.0, 255.0, 0.0];
            let mut wash = [0.0f32; 5];
            let mut blend = 0u32;
            let mut blur = 0.0f32;
            let mut reveal = (0u32, [0.0f32; 4]);
            if (layer.start..layer.end).contains(&frame) {
                let state = &layer.states[layer.states.partition_point(|s| s.frame <= frame) - 1];
                if state.scale.abs() >= 0.00001 {
                    let matrix =
                        transitions::matrix(layer, state, &transitions::Effects::default());
                    if let Some(inv) = transitions::inverse(matrix) {
                        record[..3].copy_from_slice(&inv[0]);
                        record[3..6].copy_from_slice(&inv[1]);
                        record[6] = state.opacity;
                    }
                }
                if let Some(mask_effect) = state
                    .effects
                    .as_ref()
                    .and_then(|effects| effects.mask.as_ref())
                {
                    (mask, mask_opacity) = mask_effect
                        .metal_descriptor()
                        .ok_or_else(|| std::io::Error::other("invalid Metal mask"))?;
                }
                if let Some(effects) = state.effects.as_ref() {
                    blur = effects.blur.unwrap_or(0.0);
                    reveal = effects.metal_reveal_descriptor().ok_or_else(|| {
                        std::io::Error::other("unsupported Metal geometric reveal")
                    })?;
                    blend = effects.blend as u32;
                    color[0] = effects.grayscale.unwrap_or(0.0);
                    color[1] = effects.brightness.unwrap_or(1.0);
                    color[2] = effects.contrast.unwrap_or(1.0);
                    color[3] = effects.saturate.unwrap_or(1.0);
                    if let Some(tint) = effects.tint {
                        color[4..].copy_from_slice(&tint.map(f32::from));
                    }
                    if let Some(effect_wash) = &effects.wash {
                        let (wash_color, wash_opacity) = effect_wash.metal_descriptor();
                        wash[..4].copy_from_slice(&wash_color.map(f32::from));
                        wash[4] = wash_opacity;
                    }
                }
            }
            for value in record {
                self.input.write_all(&value.to_le_bytes())?;
            }
            self.input.write_all(&mask.to_le_bytes())?;
            self.input.write_all(&mask_opacity.to_le_bytes())?;
            for value in color {
                self.input.write_all(&value.to_le_bytes())?;
            }
            for value in wash {
                self.input.write_all(&value.to_le_bytes())?;
            }
            self.input.write_all(&blend.to_le_bytes())?;
            self.input.write_all(&reveal.0.to_le_bytes())?;
            for value in reveal.1 {
                self.input.write_all(&value.to_le_bytes())?;
            }
            let pad = if blur > 0.01 {
                (blur * 3.0).ceil() as u32
            } else {
                0
            };
            self.input.write_all(&pad.to_le_bytes())?;
            if pad > 0 {
                for radius in transitions::blur_radii(blur) {
                    self.input.write_all(&(radius as u32).to_le_bytes())?;
                }
            }
            if let (Pixels::DeviceVideo(_), Content::Video { crop: Some(crop), .. }) =
                (&r.surfaces[i], &layer.content)
            {
                let (x,y) = super::crop_focus(crop, frame.saturating_sub(layer.start));
                self.input.write_all(&x.to_le_bytes())?;
                self.input.write_all(&y.to_le_bytes())?;
            }
            if changed & (1 << i) != 0 {
                match &r.surfaces[i] {
                    Pixels::DeviceVideo(Some(index)) => {
                        self.input.write_all(&(*index as u32).to_le_bytes())?
                    }
                    other => self.input.write_all(pixels(other))?,
                }
            }
        }
        self.input.flush()
    }
}

fn metal_effects_supported(effects: Option<&transitions::Effects>) -> bool {
    let Some(effects) = effects else { return true };
    effects.metal_reveal_descriptor().is_some()
        && effects.transform.is_none()
        && effects
            .mask
            .as_ref()
            .is_none_or(|mask| mask.metal_descriptor().is_some())
}

impl Renderer {
    /// Only expose device-only surfaces inside the shared export. A failure
    /// leaves no CPU renderer holding a half-decoded video timeline.
    pub fn export_device_video(
        scene: Scene,
        ffmpeg: &str,
        output: (&str, u32, MetalCodec),
    ) -> Result<(usize, usize)> {
        let mut r = Self::prepare_scene(scene, ffmpeg, Decoder::VideoToolbox, true)?;
        r.write_metal_with_policy(&mut std::io::sink(), Some(output), false)?;
        Ok((r.rasterizations, r.composites))
    }

    // Update retained surfaces only when source timing or a caption changes.
    // Decode failures are media errors and must never be treated as GPU failures.
    fn metal_updates(&mut self, frame: usize) -> Result<u32> {
        let mut mask = 0;
        for (i, (layer, surface)) in self.scene.layers.iter().zip(&mut self.surfaces).enumerate() {
            if !(layer.start..layer.end).contains(&frame) {
                continue;
            }
            if let Pixels::DeviceVideo(index) = &mut *surface {
                let target = video_sample_index(layer, frame)?;
                if target > 216_000 {
                    return Err(format!("Video decode budget exceeded: {}", layer.id));
                }
                if *index != Some(target) {
                    *index = Some(target);
                    mask |= 1 << i;
                }
                continue;
            }
            let previous = match surface {
                Pixels::Video(v) => v.decoded,
                Pixels::Reverse(v) => v.decoded,
                Pixels::Caption(c) => c.rendered,
                _ => continue,
            };
            advance_video(layer, surface, frame)?;
            advance_caption(layer, surface, frame)?;
            let current = match surface {
                Pixels::Video(v) => v.decoded,
                Pixels::Reverse(v) => v.decoded,
                Pixels::Caption(c) => c.rendered,
                _ => unreachable!(),
            };
            if previous != current || focus_changed(layer, frame) {
                mask |= 1 << i;
            }
        }
        Ok(mask)
    }

    /// Returns a reason when the RGB stream continued on the CPU. Shared
    /// exports fail atomically at the caller, which can restart with the CPU.
    pub fn write_metal_frames(
        &mut self,
        writer: &mut impl Write,
        output: Option<(&str, u32)>,
    ) -> Result<Option<String>> {
        self.write_metal_with_policy(
            writer,
            output.map(|(path, fps)| (path, fps, MetalCodec::H264)),
            true,
        )
    }

    pub fn write_metal_with_policy(
        &mut self,
        writer: &mut impl Write,
        output: Option<(&str, u32, MetalCodec)>,
        allow_cpu: bool,
    ) -> Result<Option<String>> {
        self.write_metal_window(writer, output, allow_cpu, 0..self.scene.frames)
    }

    /// The output clock begins at zero, while layer evaluation stays on the
    /// absolute scene clock. Each new helper receives a complete first frame.
    pub fn write_metal_window(
        &mut self,
        writer: &mut impl Write,
        output: Option<(&str, u32, MetalCodec)>,
        allow_cpu: bool,
        window: std::ops::Range<usize>,
    ) -> Result<Option<String>> {
        if window.is_empty()
            || window.end > self.scene.frames
            || (output.is_some() && window != (0..self.scene.frames))
        {
            return Err("Invalid Metal frame window".into());
        }
        let mut metal = match Metal::start(self, output, window.len()) {
            Ok(session) => session,
            Err(reason) if allow_cpu && output.is_none() => {
                self.write_rgb_window(writer, window)?;
                return Ok(Some(reason));
            }
            Err(reason) => return Err(reason),
        };
        for frame in window.clone() {
            let changed = self.metal_updates(frame)?;
            let redraw = frame == window.start
                || changed != 0
                || self.scene.layers.iter().any(|l| {
                    l.end == frame || l.states.binary_search_by_key(&frame, |s| s.frame).is_ok() || focus_changed(l, frame)
                });
            let result = metal.submit(self, frame, changed, redraw).and_then(|_| {
                if redraw && output.is_none() {
                    metal
                        .child
                        .stdout
                        .as_mut()
                        .expect("piped stdout")
                        .read_exact(&mut self.frame)?;
                }
                Ok(())
            });
            if let Err(e) = result {
                let reason = format!("Metal failed at frame {frame}: {e}");
                if !allow_cpu || output.is_some() {
                    return Err(reason);
                }
                drop(metal);
                // No partial frame has reached the consumer. Reuse the current
                // decoded sample and let Rust resume at exactly this frame.
                for remaining in frame..window.end {
                    writer
                        .write_all(self.render(remaining)?)
                        .map_err(|e| e.to_string())?;
                }
                writer.flush().map_err(|e| e.to_string())?;
                return Ok(Some(reason));
            }
            if output.is_none() {
                writer.write_all(&self.frame).map_err(|e| e.to_string())?;
            }
            self.composites += usize::from(redraw);
        }
        writer.flush().map_err(|e| e.to_string())?;
        let status = metal.child.wait().map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!("Metal helper exited {status}"));
        }
        if self
            .surfaces
            .iter()
            .any(|s| matches!(s, Pixels::DeviceVideo(_)))
        {
            let mut receipt = [0u8; 8];
            metal
                .child
                .stdout
                .as_mut()
                .expect("piped stdout")
                .read_exact(&mut receipt)
                .map_err(|_| "Metal did not confirm device video transfer")?;
            if &receipt[..4] != b"KZC1" || receipt[4..] != (self.scene.frames as u32).to_le_bytes()
            {
                return Err("Metal device transfer confirmation mismatch".into());
            }
        }
        Ok(None)
    }
}
