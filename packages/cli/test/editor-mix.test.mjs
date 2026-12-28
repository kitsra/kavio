import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "./helpers/run-cli.mjs";
import { mixSettings } from "@kitsra/kavio-render/editor/mix";

test("soundtrack options are bounded and disabled by default", () => {
  assert.equal(mixSettings(), undefined);
  assert.equal(mixSettings({ joinFadeMs: 0 }), undefined);
  for (const targetLufs of [-31, -10, Infinity, NaN, "bad"]) assert.throws(() => mixSettings({ targetLufs }));
  for (const joinFadeMs of [-1, 0.1, 51, Infinity]) assert.throws(() => mixSettings({ joinFadeMs }));
});

test("export softens only joins, verifies AAC loudness and reuses picture and mix independently", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "kavio-level-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const project = { version: 1, duration: 2, width: 320, height: 180, fps: 30, source: "talk.mov",
    audio: true, words: [], scenes: [{ id: "a", start: 0, end: 1 }, { id: "b", start: 1, end: 2 }] };
  const make = audio => execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "color=black:s=320x180:r=30:d=2",
    "-f", "lavfi", "-i", audio, "-c:v", "libx264", "-c:a", "pcm_s16le", join(cwd, "talk.mov")]);
  make("sine=frequency=1000:duration=2:sample_rate=48000");
  await writeFile(join(cwd, "edit.json"), JSON.stringify(project));
  async function render(name, ...args) {
    const result = await runCli(["edit-render", "edit.json", "--out", name + ".mp4", "--json", ...args], { cwd });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.frames, 60);
    return report;
  }
  const plain = await render("original");
  assert.equal(plain.mix, undefined);
  const flags = ["--target-lufs", "-16", "--join-fade-ms", "20"];
  const first = await render("master", ...flags);
  assert.deepEqual(first.reused, ["a", "b"]);
  assert.equal(first.soundtrackReused, false);
  assert.equal(first.mix.targetMet, true);
  assert.equal(first.mix.reviewRequired, false);
  assert.ok(Math.abs(first.mix.integratedLufs + 16) < 1);
  const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", join(cwd, "master.mp4"), "-map", "0:a", "-ac", "1",
    "-ar", "48000", "-f", "s16le", "-"]);
  const peak = (start, end) => {
    let n = 0;
    for (let i = 48 * start; i < 48 * end; i++) n = Math.max(n, Math.abs(pcm.readInt16LE(2*i)));
    return n;
  };
  assert.ok(peak(999,1001) < peak(950,960) * 0.2);
  assert.ok(peak(1040,1050) > peak(950,960) * 0.9);
  assert.equal((await render("retry", ...flags)).soundtrackReused, true);
  const changed = await render("quieter", "--target-lufs=-23", "--join-fade-ms", "20");
  assert.equal(changed.soundtrackReused, false);
  assert.ok(Math.abs(changed.mix.integratedLufs + 23) < 1);
  make("anullsrc=r=48000:cl=stereo:d=2");
  const silence = await render("silence", ...flags);
  assert.equal(silence.mix.silent, true);
  assert.equal(silence.mix.integratedLufs, null);
  assert.equal(silence.mix.reviewRequired, true);
});
