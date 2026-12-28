use kavio_native::{Decoder, MetalCodec, Renderer, Scene};
use std::io::{Read, Write};

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().collect();
    if args.len() == 2 && args[1] == "--version" {
        println!(
            "kavio-native 0.1.0 protocol=2 filmcraft=f03e21556d8e3a7155b91892d958debd5255d7af"
        );
        return Ok(());
    }
    if args.len() < 5 || args[1] != "--scene" || args[3] != "--ffmpeg" || args.len() % 2 == 0 {
        return Err("Usage: kavio-native --scene FILE --ffmpeg PATH [--start-frame N --end-frame N] [--decoder software|videotoolbox] [--compositor cpu|metal|prefer-metal] [--metal-output FILE --fps INTEGER [--metal-codec h264|hevc]]".into());
    }
    let mut decoder = Decoder::Software;
    let mut compositor = "cpu";
    let mut output = None;
    let mut fps = None;
    let mut codec = None;
    let mut start = None;
    let mut end = None;
    for pair in args[5..].chunks_exact(2) {
        match (pair[0].as_str(), pair[1].as_str()) {
            ("--start-frame", value) if start.is_none() => start = Some(value.parse::<usize>().map_err(|_| "Invalid start frame")?),
            ("--end-frame", value) if end.is_none() => end = Some(value.parse::<usize>().map_err(|_| "Invalid end frame")?),
            ("--decoder", value) => decoder = Decoder::parse(value)?,
            ("--compositor", value @ ("cpu" | "metal" | "prefer-metal")) => compositor = value,
            ("--metal-output", path) => output = Some(path),
            ("--metal-codec", "hevc") => codec = Some(MetalCodec::Hevc),
            ("--metal-codec", "h264") => codec = Some(MetalCodec::H264),
            ("--fps", value) => fps = Some(value.parse::<u32>().map_err(|_| "Invalid fps")?),
            _ => return Err(format!("Invalid native option: {}", pair[0])),
        }
    }
    let metal = compositor != "cpu";
    let shared = match (output, fps) {
        (None, None) if codec.is_none() => None,
        (Some(path), Some(rate @ 1..=120)) if metal && !path.is_empty() => {
            Some((path, rate, codec.unwrap_or(MetalCodec::H264)))
        }
        _ => return Err("Shared export requires Metal, output path and integer fps 1..120".into()),
    };
    let mut input = Vec::new();
    std::fs::File::open(&args[2])
        .map_err(|e| e.to_string())?
        .take(64 * 1024 * 1024 + 1)
        .read_to_end(&mut input)
        .map_err(|e| e.to_string())?;
    if input.len() > 64 * 1024 * 1024 {
        return Err("Native scene exceeds 64 MiB".into());
    }
    let scene: Scene =
        serde_json::from_slice(&input).map_err(|e| format!("Invalid native scene: {e}"))?;
    let window = start.unwrap_or(0)..end.unwrap_or(scene.frames);
    if window.is_empty() || window.end > scene.frames {
        return Err("Expected a non-empty frame window inside the scene".into());
    }
    if shared.is_some() && (start.is_some() || end.is_some()) {
        return Err("Frame windows require RGB output".into());
    }
    // Forward loops retain IOSurfaces only when explicitly requested. Default
    // playback uses the refillable host cache, which accepts larger intervals.
    let policy = std::env::var("KAVIO_ZERO_COPY").ok();
    let forced = policy.as_deref() == Some("1");
    let mut device_eligible = false;
    if decoder == Decoder::VideoToolbox {
        for layer in &scene.layers {
            let kavio_native::Content::Video { reverse_frames, looped, .. } = &layer.content else { continue; };
            if reverse_frames.is_some() || (*looped && !forced) {
                if forced {
                    return Err("Reverse playback is unsupported for explicit zero-copy video".into());
                }
                device_eligible = false;
                break;
            }
            device_eligible = true;
        }
        if forced && device_eligible && shared.is_none() {
            return Err("Explicit zero-copy video requires shared Metal output".into());
        }
    }
    let device_output = shared.filter(|_| device_eligible && policy.as_deref() != Some("0"));
    let (rasterizations, composites, fallback) = if let Some(target) = device_output {
        let (rasterizations, composites) = Renderer::export_device_video(scene, &args[4], target)?;
        (rasterizations, composites, None)
    } else {
        let mut renderer = Renderer::new_with_decoder(scene, &args[4], decoder)?;
        let mut stdout = std::io::BufWriter::new(std::io::stdout().lock());
        let fallback = if metal {
            renderer.write_metal_window(&mut stdout, shared, compositor == "prefer-metal", window.clone())?
        } else {
            renderer.write_rgb_window(&mut stdout, window.clone())?;
            None
        };
        (renderer.rasterizations, renderer.composites, fallback)
    };
    let compositor = if metal && fallback.is_none() {
        "metal"
    } else {
        "cpu"
    };
    let mut stats = serde_json::json!({
        "protocol": 2,
        "filmcraftRevision": "f03e21556d8e3a7155b91892d958debd5255d7af",
        "compositor": compositor,
        "videoDecoder": decoder.as_str(),
        "rasterizations": rasterizations,
        "composites": composites
    });
    if start.is_some() || end.is_some() {
        stats["frameWindow"] = serde_json::json!([window.start, window.end]);
    }
    if decoder == Decoder::Software && std::env::var("KAVIO_SOFTWARE_PREFETCH").as_deref() == Ok("1") {
        stats["softwarePrefetch"] = true.into();
    }
    if device_output.is_some() {
        stats["zeroCopyVideo"] = true.into();
    }
    if shared.is_some() {
        stats["transfer"] = "shared-video".into();
    }
    if let Some(reason) = fallback {
        stats["fallbackReason"] = reason.into();
    }
    eprintln!("{stats}");
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        let _ = writeln!(std::io::stderr(), "{}", serde_json::json!({"error":error}));
        std::process::exit(1);
    }
}
