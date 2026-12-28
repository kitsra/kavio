use std::process::Command;

#[test]
fn rejects_invalid_shared_codecs_before_opening_the_scene() {
    for (codec, expected) in [
        ("av1", "Invalid native option: --metal-codec"),
        ("hevc", "Shared export requires Metal"),
    ] {
        let output = Command::new(env!("CARGO_BIN_EXE_kavio-native"))
            .args([
                "--scene",
                "missing.json",
                "--ffmpeg",
                "unused",
                "--compositor",
                "metal",
                "--metal-codec",
                codec,
            ])
            .output()
            .unwrap();
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        assert!(String::from_utf8_lossy(&output.stderr).contains(expected));
    }
}
