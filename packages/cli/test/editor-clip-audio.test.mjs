import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { composition, execute, validateProject } from "../../render/editor/project.mjs";
import { cacheKey, renderEdit } from "../../render/editor/incremental.mjs";
import { reviewHtml } from "../editor/project.mjs";

const project = {
  version: 1, width: 160, height: 90, fps: 30, duration: 1,
  source: "tone.mp4", audio: true, words: [], waveform: [],
  scenes: [{ id: "clip", start: 0, end: 1 }],
};

test("clip audio controls validate and compile static gain with local automation", () => {
  const quiet = structuredClone(project);
  quiet.scenes[0].audioGain = 0.25;
  quiet.scenes[0].audioPan = -0.5;
  quiet.scenes[0].audioEnvelope = [{ frame: 0, value: 0 }, { frame: 15, value: 1 }, { frame: 30, value: 0 }];
  const muted = structuredClone(quiet);
  muted.scenes[0].audioMuted = true;
  validateProject(quiet);
  const track = composition(quiet, "/tmp/tone.mp4").audio[0];
  assert.equal(track.volume, 0.25);
  assert.equal(track.pan, -0.5);
  assert.deepEqual(track.volumeEnvelope, quiet.scenes[0].audioEnvelope);
  assert.equal(composition(muted, "/tmp/tone.mp4").audio[0].volume, 0);
  assert.deepEqual(composition(muted, "/tmp/tone.mp4").audio[0].volumeEnvelope, quiet.scenes[0].audioEnvelope);
  assert.notEqual(
    cacheKey("source", composition(project, "/tmp/tone.mp4"), ["renderer"]),
    cacheKey("source", composition(quiet, "/tmp/tone.mp4"), ["renderer"]),
    "gain changes invalidate only the affected scene document"
  );
  for (const scene of [
    { audioGain: -0.01 }, { audioGain: 1.01 }, { audioGain: Infinity }, { audioMuted: "yes" },
    { audioPan: -1.01 }, { audioPan: 1.01 }, { audioPan: Infinity },
    { audioEnvelope: [] }, { audioEnvelope: [{ frame: 1, value: 0 }, { frame: 1, value: 1 }] },
    { audioEnvelope: [{ frame: 31, value: 1 }] }, { audioEnvelope: [{ frame: 0, value: 2 }] },
  ])
    assert.throws(() => validateProject({ ...project, scenes: [{ ...project.scenes[0], ...scene }] }), /scene audio/);
  const sixtyFour = Array.from({ length: 64 }, (_, frame) => ({ frame, value: 1 }));
  assert.throws(() => validateProject({
    ...project, duration: 64, fps: 1,
    scenes: Array.from({ length: 9 }, (_, index) => ({ id: "many-" + index, start: 0, end: 64, audioEnvelope: sixtyFour })),
  }), /Too many scene audio envelope keys/);
});

test("clip gain and mute are one-step reversible local editor decisions", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-clip-audio-ui-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(pathToFileURL(file).href);
  await page.locator("#clipGain").fill("0.25");
  await page.locator("#clipGain").blur();
  assert.equal(await page.locator("#clipGain").inputValue(), "0.25");
  assert.equal(await page.locator("#source").evaluate((node) => node.volume), 0.25);
  await page.locator("#clipPan").evaluate((node) => {
    node.value = "0.5";
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
  assert.equal(await page.locator("#clipPanValue").textContent(), "50% right");
  assert.equal(await page.locator("#source").evaluate((node) => node.dataset.audioPan), undefined);
  assert.match(await page.locator("#clipAudioStatus").textContent(), /saved for export/);
  await page.locator("#undo").click();
  assert.equal(await page.locator("#clipPanValue").textContent(), "Center", "undo removes a pan decision");
  await page.locator("#redo").click();
  assert.equal(await page.locator("#clipPanValue").textContent(), "50% right", "redo restores pan");
  await page.locator("#clipGainKey").fill("0.50");
  await page.locator("#setClipGainKey").click();
  assert.equal(await page.locator("#source").evaluate((node) => node.volume), 0.125);
  assert.equal(await page.locator("#deleteClipGainKey").isDisabled(), false);
  await page.locator("#undo").click();
  assert.equal(await page.locator("#deleteClipGainKey").isDisabled(), true, "undo removes the whole key edit");
  await page.locator("#redo").click();
  assert.equal(await page.locator("#deleteClipGainKey").isDisabled(), false, "redo restores the key");
  await page.locator("#clipGainKey").fill("0.40");
  await page.locator("#setClipGainKey").click();
  assert.equal(await page.locator("#source").evaluate((node) => node.volume), 0.1, "updating the same key stays one local-frame decision");
  await page.locator("#deleteClipGainKey").click();
  assert.equal(await page.locator("#deleteClipGainKey").isDisabled(), true, "delete removes the exact local-frame key");
  await page.locator("#undo").click();
  assert.equal(await page.locator("#deleteClipGainKey").isDisabled(), false, "undo restores a deleted key");
  await page.locator("#clipMute").click();
  assert.equal(await page.locator("#source").evaluate((node) => node.muted), true);
  await page.locator("#undo").click();
  assert.equal(await page.locator("#clipMute").getAttribute("aria-pressed"), "false");
  assert.equal(await page.locator("#source").evaluate((node) => node.muted), false);
  await page.locator("#redo").click();
  const download = page.waitForEvent("download");
  await page.locator("#download").click();
  const saved = JSON.parse(await readFile(await (await download).path(), "utf8"));
  assert.deepEqual(saved.scenes[0], {
    id: "clip", start: 0, end: 1, audioGain: 0.25, audioPan: 0.5, audioEnvelope: [{ frame: 0, value: 0.4 }], audioMuted: true
  });
});

test("Gain, mute and stereo pan exports replace scene PCM instead of reusing it", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-clip-audio-export-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "tone.mp4");
  await execute("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=1",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1",
    "-c:v", "libx264", "-c:a", "aac", source,
  ]);
  const render = (name, scene) => renderEdit({ ...project, source, scenes: [{ ...project.scenes[0], ...scene }] }, source, join(root, "cache"), join(root, name + ".mp4"));
  const normal = await render("normal", {});
  const quiet = await render("quiet", { audioGain: 0.5, audioEnvelope: [{ frame: 0, value: 0 }, { frame: 15, value: 1 }, { frame: 30, value: 0 }] });
  const silent = await render("silent", { audioMuted: true });
  const left = await render("left", {audioPan:-1, audioEnvelope:[{frame:0,value:0.5}]});
  assert.deepEqual(left.rendered, ["clip"]);
  const stereo = execFileSync("ffmpeg", ["-v","error","-i",left.output,"-map","0:a:0","-f","s16le","-"]);
  let l = 0, r = 0;
  for (let i=0; i<stereo.length; i+=4) {
    l = Math.max(l, Math.abs(stereo.readInt16LE(i)));
    r = Math.max(r, Math.abs(stereo.readInt16LE(i+2)));
  }
  assert.ok(l>3000 && r<8, "mono pan plus automation must keep the opposite channel silent, got "+l+"/"+r);
  assert.deepEqual(normal.rendered, ["clip"]);
  assert.deepEqual(quiet.rendered, ["clip"]);
  assert.deepEqual(silent.rendered, ["clip"]);
  const peaks = (file) => {
    const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-ac", "1", "-f", "s16le", "-"]);
    return Array.from({ length: 30 }, (_, frame) => {
      let value = 0;
      for (let sample = frame * 1600; sample < (frame + 1) * 1600; sample += 1)
        value = Math.max(value, Math.abs(pcm.readInt16LE(2 * sample)));
      return value;
    });
  };
  const normalPeak = Math.max(...peaks(normal.output));
  const quietPeaks = peaks(quiet.output), silentPeak = Math.max(...peaks(silent.output));
  assert.ok(quietPeaks[15] < normalPeak * 0.7 && quietPeaks[15] > normalPeak * 0.3, `expected half gain at automation crest, got ${quietPeaks[15]}/${normalPeak}`);
  assert.ok(quietPeaks[0] < normalPeak * 0.12 && quietPeaks[29] < normalPeak * 0.12, "automation fades the local clip ends");
  assert.ok(silentPeak < 8, `expected muted PCM, got peak ${silentPeak}`);
});
