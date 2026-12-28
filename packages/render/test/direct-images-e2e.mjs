import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { renderComposition, resolveFfmpegPath } from "../dist/index.js";

const binary = await resolveFfmpegPath();
const ffmpeg = (...args) => execFileSync(binary, ["-nostdin", "-v", "error", ...args], { timeout: 15000 });
const size = { width: 160, height: 90 };
const frameBytes = size.width * size.height * 3;

async function fixture(t, source, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "kavio-image-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "source.png");
  ffmpeg("-f", "lavfi", "-i", source, "-frames:v", "1", "-update", "1", src);
  const doc = {
    version: "0.1",
    composition: { ...size, fps: 8, durationFrames: 8, background: "#0000ff" },
    assets: { still: { type: "image", src } },
    layers: [{
      id: "image", type: "image", asset: "still", startFrame: 0, durationFrames: 8,
      size, position: { x: 80, y: 45 }, anchor: "center", ...options
    }],
    exports: [{ name: "test", format: "mp4", ...size }]
  };
  return { dir, doc };
}

async function render({ dir, doc }) {
  const result = await renderComposition(doc, { preset: "test", renderMode: "ffmpeg-direct", outDir: dir });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const rgb = ffmpeg("-i", result.outputPath, "-pix_fmt", "rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "-");
  assert.equal(rgb.length, frameBytes * doc.composition.durationFrames);
  return (frame, expected, x = 80, y = 45) => {
    const start = frameBytes * frame + 3 * (y * size.width + x);
    const actual = [...rgb.subarray(start, start + 3)];
    assert.ok(actual.every((channel, i) => Math.abs(channel - expected[i]) < 12),
      "frame " + frame + " pixel " + [x, y] + " expected " + expected + ", got " + actual);
  };
}

test("transparent and translucent stills composite over the export background", async t => {
  for (const [opacity, expected] of [[0, [0, 255, 0]], [0.5, [128, 128, 0]]]) {
    const f = await fixture(t, "color=c=red@" + opacity + ":s=160x90,format=rgba");
    f.doc.exports[0].background = "#00ff00";
    const pixel = await render(f);
    pixel(0, expected);
    pixel(7, expected);
  }
});

test("scale holds the layer's center or custom anchor fixed", async t => {
  for (const x of [80, 40]) {
    const f = await fixture(t, "color=c=black:s=160x90,drawbox=x=" + (x - 8) + ":y=37:w=16:h=16:color=white:t=fill", {
      position: { x, y: 45 }, anchor: x === 80 ? "center" : { x: x / 160, y: 0.5 },
      keyframes: { scale: [{ frame: 0, value: 1 }, { frame: 7, value: 2 }] }
    });
    const pixel = await render(f);
    pixel(0, [255, 255, 255], x);
    pixel(7, [255, 255, 255], x);
    pixel(0, [0, 0, 0], x + 12);
    pixel(7, [255, 255, 255], x + 12);
  }
});

test("one-, two- and three-frame fades reach the evaluator endpoints", async t => {
  for (const durationFrames of [1, 2, 3]) {
    const fade = { type: "fade", durationFrames };
    const pixel = await render(await fixture(t, "color=c=white:s=160x90", { transitionIn: fade, transitionOut: fade }));
    pixel(0, durationFrames === 1 ? [255, 255, 255] : [0, 0, 255]);
    pixel(durationFrames - 1, [255, 255, 255]);
    pixel(7, [0, 0, 255]);
    pixel(6, durationFrames === 3 ? [128, 128, 255] : [255, 255, 255]);
  }
});

test("crossfades finish on the last overlapping frame", async t => {
  for (const durationFrames of [1, 2, 3]) {
    const f = await fixture(t, "color=c=red:s=160x90");
    const src = join(f.dir, "next.png");
    ffmpeg("-f", "lavfi", "-i", "color=c=blue:s=160x90", "-frames:v", "1", "-update", "1", src);
    f.doc.assets.next = { type: "image", src };
    const startFrame = 8 - durationFrames;
    f.doc.layers.push({ ...f.doc.layers[0], id: "next", asset: "next", startFrame });
    f.doc.composition.durationFrames = startFrame + 8;
    f.doc.tracks = [{ id: "sequence", clips: [
      { id: "a", layerId: "image", startFrame: 0, durationFrames: 8 },
      { id: "b", layerId: "next", startFrame, durationFrames: 8,
        transitionFromPrevious: { presentation: { type: "crossfade" }, timing: { type: "tween", durationFrames } } }
    ] }];
    const pixel = await render(f);
    pixel(startFrame - 1, [255, 0, 0]);
    if (durationFrames > 1) pixel(startFrame, [255, 0, 0]);
    pixel(7, [0, 0, 255]);
    pixel(startFrame + 7, [0, 0, 255]);
  }
});
