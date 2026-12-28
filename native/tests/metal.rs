use std::fs;
use std::process::Command;

fn run_fixture(name: &str, fake: Option<&str>, layers: usize) {
    let dir = std::env::temp_dir().join(format!("kavio-{name}-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let binary = dir.join(if cfg!(windows) {
        "renderer.exe"
    } else {
        "renderer"
    });
    fs::copy(env!("CARGO_BIN_EXE_kavio-native"), &binary).unwrap();
    #[cfg(unix)]
    if let Some(script) = fake {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join("kavio-metal");
        fs::write(&path, script).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let layer = serde_json::json!({"id":"box","width":1,"height":1,"anchor":[0,0],"start":0,"end":3,
        "content":{"kind":"rect","color":[255,0,0,255]},
        "states":[{"frame":0,"x":0,"y":0,"scale":1,"rotation":0,"opacity":1},
                  {"frame":1,"x":1,"y":1,"scale":1,"rotation":0,"opacity":1}]});
    let scene = serde_json::json!({"protocol":2,"width":2,"height":2,"frames":3,"background":[0,0,0,255],
        "layers":(0..layers).map(|i| {let mut l=layer.clone(); l["id"]=i.to_string().into(); l}).collect::<Vec<_>>()});
    fs::write(dir.join("scene.json"), scene.to_string()).unwrap();
    let render = |args: &[&str]| {
        Command::new(&binary)
            .current_dir(&dir)
            .args(["--scene", "scene.json", "--ffmpeg", "unused"])
            .args(args)
            .output()
            .unwrap()
    };
    let cpu = render(&[]);
    let strict = render(&["--compositor", "metal"]);
    assert!(!strict.status.success());
    assert!(strict.stdout.len() < cpu.stdout.len());
    let fallback = render(&["--compositor", "prefer-metal"]);
    let bad = render(&["--compositor", "invalid"]);
    fs::remove_dir_all(&dir).unwrap();
    assert!(cpu.status.success() && fallback.status.success());
    assert!(!bad.status.success());
    assert_eq!(cpu.stdout.len(), 36);
    assert_eq!(cpu.stdout, fallback.stdout);
    let diagnostics = String::from_utf8(fallback.stderr).unwrap();
    let stats: serde_json::Value =
        serde_json::from_str(diagnostics.lines().last().unwrap()).unwrap();
    assert_eq!(stats["compositor"], "cpu");
    assert!(stats["fallbackReason"].is_string());
    if fake.is_some() {
        assert!(
            stats["fallbackReason"]
                .as_str()
                .unwrap()
                .contains("frame 1")
        );
    }
}

#[test]
fn missing_helper_preserves_cpu_output() {
    run_fixture("no-helper", None, 1);
}

#[test]
fn out_of_range_layer_count_uses_cpu() {
    run_fixture("too-many", None, 33);
}

#[cfg(unix)]
#[test]
fn unavailable_metal_reports_platform_or_protocol_and_falls_back_to_cpu() {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!("kavio-metal-stale-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let binary = dir.join("renderer");
    fs::copy(env!("CARGO_BIN_EXE_kavio-native"), &binary).unwrap();
    let helper = dir.join("kavio-metal");
    fs::write(&helper, "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&helper, fs::Permissions::from_mode(0o700)).unwrap();
    let scene = serde_json::json!({"protocol":2,"width":1,"height":1,"frames":1,"background":[0,0,0,255],"layers":[{
        "id":"box","width":1,"height":1,"anchor":[0,0],"start":0,"end":1,
        "content":{"kind":"rect","color":[255,0,0,255]},
        "states":[{"frame":0,"x":0,"y":0,"scale":1,"rotation":0,"opacity":1}]
    }]});
    fs::write(dir.join("scene.json"), scene.to_string()).unwrap();
    let render = |compositor| Command::new(&binary).current_dir(&dir)
        .args(["--scene", "scene.json", "--ffmpeg", "unused", "--compositor", compositor]).output().unwrap();
    let strict = render("metal");
    assert!(!strict.status.success());
    // Unsupported platforms reject Metal before probing a sibling executable.
    let reason = if cfg!(target_os = "macos") {
        "helper protocol mismatch"
    } else {
        "Metal requires macOS"
    };
    assert!(String::from_utf8_lossy(&strict.stderr).contains(reason));
    let fallback = render("prefer-metal");
    fs::remove_dir_all(&dir).unwrap();
    assert!(fallback.status.success());
    assert_eq!(fallback.stdout, [255, 0, 0]);
    assert!(String::from_utf8_lossy(&fallback.stderr).contains(reason));
}

#[cfg(target_os = "macos")]
#[test]
fn partial_metal_frame_is_discarded_before_resuming_cpu() {
    // Emit one correct frame and two corrupt bytes of the second, then exit.
    run_fixture(
        "partial",
        Some(
            "#!/bin/sh\nif [ \"$1\" = \"--protocol-version\" ]; then printf 'kavio-metal-protocol=12\\n'; exit 0; fi\nprintf '\\377\\000\\000\\000\\000\\000\\000\\000\\000\\000\\000\\000\\123\\123'\n",
        ),
        1,
    );
}
