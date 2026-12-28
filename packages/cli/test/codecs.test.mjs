import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { assembleDirectRenderCommand, assembleRenderCommand, getHardwareEncoderSupport } from "@kitsra/kavio-render";
import { validateComposition } from "@kitsra/kavio-schema";
import { runCli } from "./helpers/run-cli.mjs";

const clip = { name: "clip", format: "mp4", width: 320, height: 180 };
const view = {
  version: "0.1",
  composition: { width: 320, height: 180, fps: 30, durationFrames: 12, background: "#102030" },
  assets: {}, layers: [], audio: [], exports: [clip]
};

function option(args, name) {
  assert.ok(args.includes(name), `Missing ${name} in ${args.join(" ")}`);
  return args[args.indexOf(name) + 1];
}

for (const assemble of [assembleRenderCommand, assembleDirectRenderCommand]) {
  test(`${assemble.name} preserves defaults and supports AV1 and HEVC`, () => {
    const plan = (overrides, encoder) => assemble({ view, preset: { ...clip, ...overrides }, encoder });
    assert.equal(option(plan({}), "-c:v"), "libx264");
    assert.equal(option(plan({ format: "webm" }), "-c:v"), "libvpx-vp9");
    assert.equal(option(plan({ format: "mov" }), "-c:v"), "prores_ks");
    for (const format of ["mp4", "webm"]) {
      const args = plan({ format, codec: "av1", crf: 30 });
      assert.equal(option(args, "-c:v"), "libsvtav1");
      assert.equal(option(args, "-preset"), "8");
      assert.equal(option(args, "-pix_fmt"), "yuv420p");
      assert.equal(option(args, "-crf"), "30");
      assert.equal(option(args, "-c:a"), format === "mp4" ? "aac" : "libopus");
      assert.ok(!args.includes("-tag:v"));
    }
    const limited = plan({ codec: "av1", bitrate: "2M" });
    assert.equal(option(limited, "-b:v"), "2M");
    assert.ok(!limited.includes("-crf"));
    assert.throws(() => plan({ codec: "av1" }, "videotoolbox"), /VideoToolbox/);
    assert.equal(option(plan({ codec: "hevc" }), "-c:v"), "libx265");
    for (const format of ["mp4", "mov"]) {
      const args = plan({ format, codec: "hevc", bitrate: "4M" }, "videotoolbox");
      assert.equal(option(args, "-c:v"), "hevc_videotoolbox");
      assert.equal(option(args, "-allow_sw"), "0");
      assert.equal(option(args, "-tag:v"), "hvc1");
      assert.equal(option(args, "-b:v"), "4M");
      assert.ok(!args.includes("-crf"));
    }
  });
}

test("codec validation rejects incompatible containers, alpha and hardware", () => {
  const validate = (preset, background = "#102030") => validateComposition({
    ...view, composition: { ...view.composition, background }, exports: [{ ...clip, ...preset }]
  });
  for (const [codec, format] of [["av1", "webm"], ["hevc", "mov"]]) {
    assert.ok(validate({ codec, format }).ok);
    assert.ok(validate({ codec, format: "mp4" }).ok);
    assert.equal(validate({ codec, format, background: "transparent" }).errors[0].code, "SCHEMA_UNSUPPORTED_EXPORT_BACKGROUND");
    assert.equal(validate({ codec, format }, "transparent").errors[0].code, "SCHEMA_UNSUPPORTED_EXPORT_BACKGROUND");
    assert.ok(validate({ codec, format, background: "#ffffff" }, "transparent").ok);
    assert.equal(validate({ codec, format: format === "mov" ? "webm" : "mov" }).errors[0].code, "SCHEMA_UNSUPPORTED_EXPORT_CODEC");
  }
  assert.equal(getHardwareEncoderSupport("videotoolbox", "av1", "darwin").ok, false);
  assert.equal(getHardwareEncoderSupport("videotoolbox", "hevc", "linux").ok, false);
});

test("CLI rejects an unknown codec before loading the composition", async () => {
  const result = await runCli(["render", "missing.json", "--codec", "invalid"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--codec must be/);
});

test("CLI validates codec overrides against the selected container and normalizes h265", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kavio-codec-validation-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "input.json");
  const exports = ["webm", "mov"].map(format => ({ ...clip, name: format, format }));
  await writeFile(input, JSON.stringify({ ...view, exports }));
  for (const [format, flag, codec] of [["webm", "h265", "hevc"], ["mov", "av1", "av1"]]) {
    const result = await runCli(["--json", "render", input, "--export", format, "--codec", flag, "--out", dir]);
    assert.notEqual(result.status, 0);
    const { outputs } = JSON.parse(result.stdout);
    assert.equal(outputs.length, 1);
    const [error] = outputs[0].errors;
    assert.equal(error.code, "SCHEMA_UNSUPPORTED_EXPORT_CODEC");
    assert.ok(error.message.includes(`codec "${codec}" is not supported for ${format}`));
  }
});

for (const [format, codec, flags, tag] of [
  ["mp4", "h264", [], "avc1"],
  ["mp4", "av1", ["--codec", "av1"], "av01"],
  ["webm", "av1", []],
  ["mp4", "hevc", ["--codec", "h265", "--encoder", "videotoolbox"], "hvc1"],
  ["mov", "hevc", ["--codec", "hevc", "--encoder", "videotoolbox"], "hvc1"]
]) {
  test(`CLI exports 12 decodable ${codec} frames in ${format}`, {
    skip: process.env.KAVIO_CODEC_E2E !== "1" || (codec === "hevc" && process.platform !== "darwin")
  }, async t => {
    const dir = await mkdtemp(join(tmpdir(), "kavio-codecs-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const input = join(dir, "input.json");
    const out = join(dir, "out");
    const preset = format === "webm" ? { ...clip, format, codec } : { ...clip, format };
    await writeFile(input, JSON.stringify({ ...view, exports: [preset, { ...clip, format: "gif", name: "other" }] }));
    const result = await runCli(["--json", "render", input, "--export", "clip", "--render-mode", "ffmpeg-direct", "--out", out, ...flags]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const files = (await readdir(out)).filter(name => name.endsWith("." + format));
    assert.equal(files.length, 1);
    const { streams } = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-count_frames",
      "-show_entries", "stream=codec_type,codec_name,codec_tag_string,nb_read_frames",
      "-of", "json", join(out, files[0])]));
    const video = streams.find(s => s.codec_type === "video");
    assert.equal(video.codec_name, codec);
    assert.equal(Number(video.nb_read_frames), 12);
    if (tag) assert.equal(video.codec_tag_string, tag);
    assert.equal(streams.find(s => s.codec_type === "audio").codec_name, format === "webm" ? "opus" : "aac");
  });
}
