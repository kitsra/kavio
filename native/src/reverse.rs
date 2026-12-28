//! Reverse display order with a fixed memory ceiling. Decode from the same
//! normalized PTS origin on every miss, so keyframe seeks cannot shift VFR cuts.
use super::{crop_focus, reframe_subject_crop, reframe_video_fit, Layer, Result, VideoCrop};
use std::io::Read;
use std::process::{Child, Command, Stdio};

const WINDOW_HEADER_BYTES: usize = 8;

enum Source {
    Software {
        binary: String,
    },
    VideoToolbox {
        helper: String,
        asynchronous: bool,
        reorder_budget: usize,
    },
}

pub(super) struct Window {
    source: Source,
    path: String,
    fit: String,
    fps: f64,
    bytes: usize,
    capacity: usize,
    data: Vec<u8>,
    start: usize,
    pub(super) decoded: Option<usize>,
    source_width: usize,
    source_height: usize,
    output_width: usize,
    output_height: usize,
    output: Option<Vec<u8>>,
    crop: Option<VideoCrop>,
}

impl Window {
    pub(super) fn new(
        binary: &str,
        path: &str,
        fit: String,
        fps: f64,
        layer: &Layer,
        budget: usize,
        source_width: usize,
        source_height: usize,
        crop: Option<VideoCrop>,
    ) -> Result<Self> {
        Self::new_with_source(
            Source::Software {
                binary: binary.to_owned(),
            },
            path,
            fit,
            fps,
            layer,
            budget,
            source_width,
            source_height,
            crop,
        )
    }

    pub(super) fn new_videotoolbox(
        helper: String,
        asynchronous: bool,
        reorder_budget: usize,
        path: &str,
        fit: String,
        fps: f64,
        layer: &Layer,
        budget: usize,
        source_width: usize,
        source_height: usize,
        crop: Option<VideoCrop>,
    ) -> Result<Self> {
        Self::new_with_source(
            Source::VideoToolbox {
                helper,
                asynchronous,
                reorder_budget,
            },
            path,
            fit,
            fps,
            layer,
            budget,
            source_width,
            source_height,
            crop,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn new_with_source(
        source: Source,
        path: &str,
        fit: String,
        fps: f64,
        layer: &Layer,
        budget: usize,
        source_width: usize,
        source_height: usize,
        crop: Option<VideoCrop>,
    ) -> Result<Self> {
        let bytes = source_width
            .checked_mul(source_height)
            .and_then(|pixels| pixels.checked_mul(4))
            .ok_or("Reverse video surface overflow")?;
        // Every reverse or finite-loop layer receives a share of the aggregate
        // cache budget. Refuse an oversize source before reserving even one
        // frame; otherwise several individually tolerated exceptions could
        // exceed the aggregate limit.
        if bytes > budget {
            return Err("Reverse or loop video frame exceeds its bounded cache share".into());
        }
        let capacity = (budget / bytes).clamp(1, 120);
        let window_bytes = capacity
            .checked_mul(bytes)
            .ok_or("Reverse video window overflow")?;
        let mut data = Vec::new();
        data.try_reserve_exact(window_bytes)
            .map_err(|_| "Reverse video window allocation failed")?;
        data.resize(bytes, 0);
        let output_bytes = layer
            .width
            .checked_mul(layer.height)
            .and_then(|pixels| pixels.checked_mul(4))
            .ok_or("Reverse video output surface overflow")?;
        let needs_reframe =
            crop.is_some() || source_width != layer.width || source_height != layer.height;
        Ok(Self {
            source,
            path: path.to_owned(),
            fit,
            fps,
            bytes,
            capacity,
            data,
            start: 0,
            decoded: None,
            source_width,
            source_height,
            output_width: layer.width,
            output_height: layer.height,
            output: needs_reframe.then(|| vec![0; output_bytes]),
            crop,
        })
    }

    pub(super) fn pixels(&self) -> &[u8] {
        if let Some(output) = &self.output {
            return output;
        }
        let i = self.decoded.map_or(0, |n| n - self.start) * self.bytes;
        &self.data[i..i + self.bytes]
    }

    pub(super) fn select(
        &mut self,
        frame: usize,
        first: usize,
        end: usize,
        forward: bool,
        id: &str,
        local_frame: usize,
    ) -> Result<()> {
        if end <= first || frame < first || frame >= end {
            return Err("Reverse video window requested outside its source range".into());
        }
        if self.decoded.is_none()
            || frame < self.start
            || frame >= self.start + self.data.len() / self.bytes
        {
            let (start, refill_end) = window_range(frame, first, end, self.capacity, forward)?;
            self.refill(start, refill_end, id)?;
            self.start = start;
        }
        self.decoded = Some(frame);
        if let Some(output) = &mut self.output {
            let index = (frame - self.start) * self.bytes;
            if let Some(crop) = &self.crop {
                reframe_subject_crop(
                    &self.data[index..index + self.bytes],
                    self.source_width,
                    self.source_height,
                    output,
                    self.output_width,
                    self.output_height,
                    crop_focus(crop, local_frame),
                );
            } else {
                reframe_video_fit(
                    &self.data[index..index + self.bytes],
                    self.source_width,
                    self.source_height,
                    output,
                    self.output_width,
                    self.output_height,
                    &self.fit,
                )?;
            }
        }
        Ok(())
    }

    fn refill(&mut self, start: usize, end: usize, id: &str) -> Result<()> {
        let byte_count = end
            .checked_sub(start)
            .and_then(|frames| frames.checked_mul(self.bytes))
            .ok_or("Reverse video window overflow")?;
        if byte_count > self.capacity * self.bytes {
            return Err("Reverse video window exceeds its bounded allocation".into());
        }
        // Capacity is reserved once at construction. This cannot grow the
        // retained reverse window on a miss.
        self.data.resize(byte_count, 0);
        match &self.source {
            Source::Software { binary } => {
                let filter = format!(
                "setpts=PTS-STARTPTS,fps={}:start_time=0:round=up:eof_action=pass,trim=start_frame={start}:end_frame={end},{},format=rgba",
                self.fps, self.fit
            );
                let mut child = Command::new(binary)
                    .args([
                        "-nostdin",
                        "-v",
                        "error",
                        "-protocol_whitelist",
                        "file,pipe",
                        "-max_pixels",
                        "8294400",
                        "-max_alloc",
                        "268435456",
                        "-i",
                        &self.path,
                        "-map",
                        "0:v:0",
                        "-an",
                        "-vf",
                        &filter,
                        "-fps_mode",
                        "passthrough",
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
                let read = child
                    .stdout
                    .take()
                    .expect("piped stdout")
                    .read_exact(&mut self.data);
                if read.is_err() {
                    let _ = child.kill();
                }
                let status = child.wait().map_err(|e| e.to_string())?;
                if read.is_err() || !status.success() {
                    return Err(format!(
                        "Reverse video {id} cannot decode source frames {start}..{end}"
                    ));
                }
            }
            Source::VideoToolbox {
                helper,
                asynchronous,
                reorder_budget,
            } => {
                let mut command = Command::new(helper);
                command.env("KAVIO_VT_REORDER_BYTES", reorder_budget.to_string());
                command
                    .args([
                        "--input",
                        &self.path,
                        "--width",
                        &self.source_width.to_string(),
                        "--height",
                        &self.source_height.to_string(),
                        "--fps",
                        &self.fps.to_string(),
                    ])
                    .args(if *asynchronous {
                        &["--async", "--rgba"][..]
                    } else {
                        &[][..]
                    })
                    .args(["--window-header", "--first-frame", &start.to_string()])
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                let mut child = command.spawn().map_err(|error| {
                    format!("Cannot start required VideoToolbox reverse decoder: {error}")
                })?;
                let mut stdout = child
                    .stdout
                    .take()
                    .ok_or("Missing VideoToolbox reverse decoder stdout")?;
                let read = read_window_header(&mut stdout, start)
                    .and_then(|_| stdout.read_exact(&mut self.data));
                if let Err(error) = read {
                    return Err(videotoolbox_failure(&mut child, id, start, end, error));
                }
                // The helper deliberately starts at normalized source origin.
                // Once this bounded window is full, terminating it avoids
                // buffering or reading the unrequested tail of a long asset.
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        Ok(())
    }
}

fn window_range(
    frame: usize,
    first: usize,
    end: usize,
    capacity: usize,
    forward: bool,
) -> Result<(usize, usize)> {
    if end <= first || frame < first || frame >= end || capacity == 0 {
        return Err("Reverse video window requested outside its source range".into());
    }
    // A complete short interval fits in the retained allocation. Loading it
    // once makes loop wraparound and reverse direction changes cache hits.
    if end - first <= capacity {
        return Ok((first, end));
    }
    if forward {
        let refill_end = frame
            .checked_add(capacity)
            .ok_or("Reverse video window overflow")?
            .min(end);
        Ok((frame, refill_end))
    } else {
        let refill_end = frame.checked_add(1).ok_or("Reverse video window overflow")?;
        Ok((refill_end.saturating_sub(capacity).max(first), refill_end))
    }
}

fn read_window_header(reader: &mut impl Read, expected_start: usize) -> std::io::Result<()> {
    let mut header = [0; WINDOW_HEADER_BYTES];
    reader.read_exact(&mut header)?;
    if &header[..4] != b"KVW1" {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "VideoToolbox reverse decoder returned an invalid window header",
        ));
    }
    let actual = u32::from_be_bytes(header[4..].try_into().expect("fixed window header"));
    if usize::try_from(actual).ok() != Some(expected_start) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "VideoToolbox reverse decoder returned a mismatched window header",
        ));
    }
    Ok(())
}

fn videotoolbox_failure(
    child: &mut Child,
    id: &str,
    start: usize,
    end: usize,
    error: std::io::Error,
) -> String {
    let _ = child.kill();
    let _ = child.wait();
    let mut diagnostic = String::new();
    if let Some(stderr) = child.stderr.take() {
        let _ = stderr.take(2048).read_to_string(&mut diagnostic);
    }
    format!(
        "VideoToolbox reverse video {id} cannot decode source frames {start}..{end}: {error} {diagnostic}"
    )
}

#[cfg(test)]
mod tests {
    use super::{window_range, Source, Window};
    use crate::{Content, Layer, VideoCrop, VideoCropSample};
    use std::io::Cursor;

    fn layer() -> Layer {
        Layer {
            id: "reverse".into(),
            width: 4,
            height: 4,
            anchor: [0.0, 0.0],
            start: 0,
            end: 1,
            content: Content::Video {
                path: "/tmp/reverse.mp4".into(),
                fit: "cover".into(),
                fps: 30.0,
                offset_frames: 0,
                playback_rate: 1.0,
                reverse_frames: Some(1),
                trim_end_frames: None,
                looped: false,
                crop: None,
            },
            states: Vec::new(),
        }
    }

    #[test]
    fn reverse_and_loop_refuse_a_frame_larger_than_their_cache_share() {
        // One 4×4 RGBA source frame is 64 bytes, intentionally above this
        // tiny share. Every buffered decoder fails before it reserves a frame.
        assert!(Window::new_with_source(
            Source::Software {
                binary: "ffmpeg".into(),
            },
            "/tmp/reverse.mp4",
            "cover".into(),
            30.0,
            &layer(),
            32,
            4,
            4,
            None,
        )
        .is_err());
        assert!(Window::new_videotoolbox(
            "kavio-vt-decode".into(),
            false,
            1024,
            "/tmp/reverse.mp4",
            "cover".into(),
            30.0,
            &layer(),
            32,
            4,
            4,
            None,
        )
        .is_err());

        let mut finite_loop = layer();
        let Content::Video { reverse_frames, trim_end_frames, looped, .. } = &mut finite_loop.content else {
            unreachable!()
        };
        *reverse_frames = None;
        *trim_end_frames = Some(1);
        *looped = true;
        assert!(Window::new(
            "ffmpeg",
            "/tmp/reverse.mp4",
            "cover".into(),
            30.0,
            &finite_loop,
            32,
            4,
            4,
            None,
        )
        .is_err());
    }

    #[test]
    fn videotoolbox_reverse_window_header_fails_closed() {
        let valid = [b'K', b'V', b'W', b'1', 0, 0, 0, 42];
        assert!(super::read_window_header(&mut Cursor::new(valid), 42).is_ok());

        let malformed = [b'K', b'V', b'W', b'0', 0, 0, 0, 42];
        assert!(super::read_window_header(&mut Cursor::new(malformed), 42).is_err());

        let short = [b'K', b'V', b'W', b'1', 0, 0, 0];
        assert!(super::read_window_header(&mut Cursor::new(short), 42).is_err());

        let wrong_offset = [b'K', b'V', b'W', b'1', 0, 0, 0, 41];
        assert!(super::read_window_header(&mut Cursor::new(wrong_offset), 42).is_err());
    }

    #[test]
    fn forward_loop_windows_fill_ahead_without_crossing_the_trim_end() {
        assert_eq!(window_range(12, 10, 20, 4, true).unwrap(), (12, 16));
        assert_eq!(window_range(18, 10, 20, 4, true).unwrap(), (18, 20));
        assert_eq!(window_range(12, 10, 20, 4, false).unwrap(), (10, 13));
        assert_eq!(window_range(12, 10, 20, 16, true).unwrap(), (10, 20));
        assert_eq!(window_range(12, 10, 20, 16, false).unwrap(), (10, 20));
        assert!(window_range(20, 10, 20, 4, true).is_err());
    }

    #[test]
    fn looped_window_keeps_animated_crop_on_the_output_clock() {
        let mut picture = vec![0; 4 * 2 * 4];
        for y in 0..2 {
            for (x, color) in [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 255, 255]]
                .iter()
                .enumerate()
            {
                picture[(y * 4 + x) * 4..][..4].copy_from_slice(color);
            }
        }
        let mut data = picture.clone();
        data.extend_from_slice(&picture);
        let mut window = Window {
            source: Source::Software { binary: "ffmpeg".into() },
            path: "/tmp/loop.mp4".into(),
            fit: "cover".into(),
            fps: 30.0,
            bytes: picture.len(),
            capacity: 2,
            data,
            start: 10,
            decoded: Some(10),
            source_width: 4,
            source_height: 2,
            output_width: 2,
            output_height: 2,
            output: Some(vec![0; 2 * 2 * 4]),
            crop: Some(VideoCrop {
                x: 0.0,
                y: 0.5,
                samples: vec![
                    VideoCropSample { frame: 0, x: 0.0, y: 0.5 },
                    VideoCropSample { frame: 1, x: 1.0, y: 0.5 },
                ],
            }),
        };
        window.select(10, 10, 12, true, "loop", 0).unwrap();
        assert_eq!(&window.pixels()[..3], &[255, 0, 0]);
        window.select(11, 10, 12, true, "loop", 1).unwrap();
        assert_eq!(&window.pixels()[..3], &[0, 0, 255]);
    }
}
