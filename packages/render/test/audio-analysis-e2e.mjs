import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { inspectAudioLoudness } from "../dist/audio-analysis.js";

const directory = await mkdtemp(join(tmpdir(), "kavio-audio-analysis-"));
const ffmpeg = process.env.FFMPEG ?? "ffmpeg";
test.after(async () => rm(directory, { recursive: true, force: true }));

function make(name, source, seconds = 1) {
  const path = join(directory, name);
  const run = spawnSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", source, "-t", String(seconds), "-y", path]);
  assert.equal(run.status, 0, run.stderr.toString());
  return path;
}

test("measures calibrated tone duration and silence", async () => {
  const tone = await inspectAudioLoudness(make("tone.wav", "sine=frequency=1000:sample_rate=48000"));
  assert.ok(Math.abs(tone.integratedLufs - -21.1) < 0.2, String(tone.integratedLufs));
  assert.ok(Math.abs(tone.durationSeconds - 1) < 0.02, String(tone.durationSeconds));
  assert.ok(tone.truePeakDbtp < -10); assert.equal(tone.silent, false);

  const silence = await inspectAudioLoudness(make("silence.wav", "anullsrc=r=48000:cl=mono"));
  assert.equal(silence.integratedLufs, null);
  assert.equal(silence.silent, true);
});

test("rejects missing audio and supports cancellation", async () => {
  const video = make("video.mp4", "testsrc=size=32x32:rate=30");
  await assert.rejects(inspectAudioLoudness(video), (error) => error?.code === "ASSET_UNSUPPORTED");
  const signal = AbortSignal.abort();
  await assert.rejects(inspectAudioLoudness(make("cancel.wav", "sine=frequency=440"), signal), (error) => error?.code === "RENDER_CANCELLED");
});

test("CLI and MCP report the same calibrated level as the renderer", async () => {
  const { createCatalog } = await import("../../mcp/dist/catalog.js");
  const source = make("interfaces.wav","sine=frequency=1000:sample_rate=48000");
  const expected = await inspectAudioLoudness(source);
  const tool = createCatalog().tools.find(t => t.name === "inspect_audio_loudness");
  const { diagnostics, ...levels } = expected;
  assert.ok(diagnostics.bytes > 0);
  assert.deepEqual((await tool.handler({source})).data, levels);
  const cli = spawnSync(process.execPath,[new URL("../../cli/dist/index.js",import.meta.url).pathname,"--json","loudness",source]);
  assert.equal(cli.status,0,cli.stderr.toString());
  assert.deepEqual(JSON.parse(cli.stdout),{command:"loudness",ok:true,...expected});
});

test("signals below the integrated loudness gate retain their peak and are not silent", async () => {
  const quiet = await inspectAudioLoudness(make("quiet.wav","sine=frequency=1000:sample_rate=48000,volume=0.001"));
  assert.equal(quiet.integratedLufs,null);
  assert.ok(Number.isFinite(quiet.truePeakDbtp));
  assert.equal(quiet.silent,false);
  const aac = await inspectAudioLoudness(make("audio.mp4","sine=frequency=440:sample_rate=48000"));
  assert.ok(Number.isFinite(aac.integratedLufs));
});
