//! Resolve implicit repeat ends once, after local path and resource checks.
//! Use video stream ticks, not the movie duration (which can include audio).
use super::{Content, Result, Scene};
use std::collections::HashMap;
use std::io::Read;
use std::process::{Command, Stdio};

fn stream_end(metadata: &str, fps: f64) -> Option<usize> {
    let json: serde_json::Value = serde_json::from_str(metadata).ok()?;
    let stream = json.get("streams")?.get(0)?;
    let ticks = stream.get("duration_ts")?.as_u64()?;
    let (a, b) = stream.get("time_base")?.as_str()?.split_once('/')?;
    let numerator: u128 = a.parse().ok()?;
    let denominator: u128 = b.parse().ok()?;
    if denominator == 0 || !fps.is_finite() || !(1.0..=240.0).contains(&fps) {
        return None;
    }
    // Same micro-Hz grid as the native hardware clock. Ceil counts the
    // output sample at zero and excludes an exact final boundary.
    let rate = (fps * 1_000_000.0).round() as u128;
    let frames = u128::from(ticks)
        .checked_mul(numerator)?
        .checked_mul(rate)?
        .div_ceil(denominator.checked_mul(1_000_000)?);
    (1..=216_001).contains(&frames).then_some(frames as usize)
}

fn probe(path: &str, fps: f64) -> Option<usize> {
    let mut child =
        Command::new(std::env::var_os("KAVIO_FFPROBE_PATH").unwrap_or_else(|| "ffprobe".into()))
            .args([
                "-v",
                "error",
                "-protocol_whitelist",
                "file",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=duration_ts,time_base",
                "-of",
                "json",
                path,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
    let mut metadata = String::new();
    let read = child
        .stdout
        .take()?
        .take(1024)
        .read_to_string(&mut metadata);
    let status = child.wait().ok()?;
    if !status.success() || read.ok()? >= 1024 {
        return None;
    }
    stream_end(&metadata, fps)
}

pub(super) fn resolve(scene: &mut Scene) -> Result<()> {
    let mut ends = HashMap::new();
    for layer in &mut scene.layers {
        let Content::Video {
            looped: true,
            trim_end_frames,
            path,
            fps,
            ..
        } = &mut layer.content
        else {
            continue;
        };
        if trim_end_frames.is_some() {
            continue;
        }
        let end = ends
            .entry((path.as_str(), fps.to_bits()))
            .or_insert_with(|| probe(path, *fps));
        *trim_end_frames = Some(end.ok_or_else(|| format!(
            "Cannot determine loop duration for {}. Supply an explicit trimEndFrames up to 216001.",layer.id))?);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeat_boundary_uses_stream_ticks_and_rejects_bad_metadata() {
        let ticks =
            |n: u64| format!(r#"{{"streams":[{{"duration_ts":{n},"time_base":"1/30000"}}]}}"#);
        assert_eq!(stream_end(&ticks(11000), 30.0), Some(11));
        assert_eq!(stream_end(&ticks(11001), 30.0), Some(12));
        assert_eq!(stream_end(&ticks(0), 30.0), None);
        assert_eq!(stream_end(&ticks(u64::MAX), 30.0), None);
        assert_eq!(
            stream_end(r#"{"streams":[{"duration_ts":1,"time_base":"1/0"}]}"#, 30.0),
            None
        );
        assert_eq!(stream_end("{}", 30.0), None);
    }
}
