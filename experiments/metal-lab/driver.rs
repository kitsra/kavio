use kavio_native::{Content, Renderer, Scene};
use std::io::{BufWriter, Read};
use std::process::{Command, Stdio};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().collect();
    if args.len() != 4 {
        return Err("usage: metal-lab SCENE draw|raw|copy|shared OUTPUT".into());
    }
    let mut bytes = Vec::new();
    std::fs::File::open(&args[1])?
        .take(64 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 64 * 1024 * 1024 {
        return Err("scene too large".into());
    }
    let scene: Scene = serde_json::from_slice(&bytes)?;
    scene.validate()?;
    if scene.width % 2 != 0
        || scene.height % 2 != 0
        || scene.layers.len() > 32
        || scene.layers.iter().any(|l| {
            l.states.iter().any(|s| s.effects.is_some())
                || !match &l.content {
                    Content::Rect { .. } | Content::Image { .. } => true,
                    Content::Text { captions, .. } => captions.is_empty(),
                    _ => false,
                }
        })
    {
        return Err("requires even dimensions and <=32 static surfaces without effects".into());
    }
    let renderer = Renderer::new(
        scene,
        &std::env::var("KAVIO_FFMPEG_PATH").unwrap_or("ffmpeg".into()),
    )?;
    let helper = std::env::current_exe()?.with_file_name("metal-sink");
    let mut child = Command::new(helper)
        .args(&args[2..])
        .stdin(Stdio::piped())
        .spawn()?;
    let result = renderer.write_metal(&mut BufWriter::new(child.stdin.take().unwrap()));
    let status = child.wait()?;
    result?;
    if !status.success() {
        return Err("Metal sink failed".into());
    }
    Ok(())
}
