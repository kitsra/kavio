import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateComposition } from "@kitsra/kavio-schema";
import { compileNativeScene, getNativeRenderSupport, renderComposition } from "../dist/index.js";

const path = relative => fileURLToPath(new URL("../../../" + relative, import.meta.url));
const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? path("native/target/release/kavio-native");
const stops = [{ offset: 0, color: "#ff0000" }, { offset: 1, color: "#0000ff" }];
const linear = { kind: "linear", angle: 90, stops };
const size = { width: 400, height: 100 };

function scene(type, gradient, motion) {
  const text = "MMMM MMMM";
  const style = { gradient, fontFamily: "Inter", color: "#ffffff", fontSize: 44, align: "center",
    lineHeight: 1.4, padding: 10, background: "#111111" };
  const layer = { type, id: "ink", size, style, startFrame: 0, durationFrames: 8, position: { x: 0, y: 0 } };
  if (type === "text") {
    layer.text = text;
    if (motion) layer.textMotion = { type: motion, split: "word", durationFrames: 3, staggerFrames: 2, amount: 4 };
  } else {
    style.highlight = { mode: "word", color: "#00ff00" };
    layer.source = { kind: "inline", cues: [{ text, startFrame: 0, endFrame: 8, words: [
      { text: "MMMM", startFrame: 0, endFrame: 4 }, { text: "MMMM", startFrame: 4, endFrame: 8 }
    ] }] };
  }
  return { version: "0.1", composition: { ...size, fps: 30, durationFrames: 8, background: "#000000" },
    assets: { face: { type: "font", family: "Inter", src: path("native/vendor/filmcraft/assets/fonts/Inter-Regular.ttf") } },
    layers: [layer], exports: [{ name: "still", format: "png", ...size, frame: 7 }] };
}

test("shape and glyph paints share stop validation and native coordinates", () => {
  for (const type of ["text", "caption"]) {
    const doc = scene(type, linear);
    assert.ok(validateComposition(doc).ok);
    const paint = compileNativeScene(doc).layers[0].content.gradient;
    assert.equal(paint.angle, 90);
    assert.deepEqual(paint.stops[1].color, [0, 0, 255, 255]);
    for (const invalid of [{ kind: "radial", stops, angle: 10 }, { ...linear, stops: [...stops].reverse() },
      { ...linear, angle: 361 }, null]) {
      doc.layers[0].style.gradient = invalid;
      assert.equal(validateComposition(doc).ok, false);
      assert.equal(getNativeRenderSupport(doc).path, "layers.0.style.gradient");
    }
  }
});

for (const [type, gradient, motion, frame] of [
  ["text", linear, undefined, 7], ["text", { kind: "radial", stops }, undefined, 7],
  ["text", linear, "cascade", 7], ["text", linear, "typeOn", 0],
  ["caption", linear, undefined, 3], ["caption", linear, undefined, 4]
]) {
  test(`${type} ${motion ?? gradient.kind} at frame ${frame} uses one gradient across the box`, async t => {
    const doc = scene(type, gradient, motion);
    doc.exports[0].frame = frame;
    const outDir = await mkdtemp(join(tmpdir(), "kavio-ink-"));
    t.after(() => rm(outDir, { recursive: true, force: true }));
    let reference;
    const modes = ["browser-overlay"];
    if (existsSync(nativeBinary)) modes.push("cpu", ...(process.platform === "darwin" ? ["metal"] : []));
    for (const mode of modes) {
      const result = await renderComposition(doc, { preset: "still", outDir, outputName: mode + ".png",
        ...(mode === "browser-overlay" ? { renderMode: mode } : { renderMode: "native", compositor: mode, nativeBinary }) });
      assert.ok(result.ok, JSON.stringify(result.errors));
      if (mode !== "browser-overlay") assert.equal(result.native.compositor, mode);
      const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", result.outputPath, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
      assert.deepEqual([...rgb.subarray(0, 3)], [17, 17, 17]);
      const ink = [0, 0], green = [0, 0];
      let matched = 0;
      for (let i = 0; i < rgb.length; i += 3) {
        const x = (i / 3) % size.width, y = Math.floor(i / 3 / size.width);
        const side = Number(x >= size.width / 2);
        if (rgb[i + 1] > 220) green[side]++;
        if (rgb[i] + rgb[i+2] < 245) continue;
        ink[side]++;
        const ratio = gradient.kind === "linear" ? (x + 0.5) / size.width :
          Math.min(1, Math.hypot((x + 0.5) / 200 - 1, (y + 0.5) / 50 - 1));
        if (Math.abs(rgb[i + 2] - 255 * ratio) < 14) matched++;
      }
      const details = JSON.stringify({ mode, ink, green, matched });
      assert.ok(matched > 0.96 * (ink[0] + ink[1]), details);
      if (type === "caption") {
        const active = Number(frame >= 4);
        assert.ok(green[active] > 500 && green[1-active] === 0 && ink[1-active] > 500, details);
      } else {
        assert.ok(ink[0] > 500 && (motion === "typeOn" ? ink[1] === 0 : ink[1] > 500), details);
      }
      reference ??= rgb;
      const mae = rgb.reduce((sum, channel, i) => sum + Math.abs(channel - reference[i]), 0) / rgb.length;
      assert.ok(mae < 6, mode + " mean absolute error " + mae);
    }
  });
}
