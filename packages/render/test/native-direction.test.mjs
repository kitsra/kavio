import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { validateComposition } from "@kitsra/kavio-schema";
import { compileNativeScene, getNativeRenderSupport, renderComposition } from "../dist/index.js";

const local = fileURLToPath(new URL("../../../native/vendor/filmcraft/assets/fonts/Inter-Regular.ttf", import.meta.url));
const binary = process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native", import.meta.url));

function fixture(type, direction, text = "KAVIO !!!", src = local) {
  const family = src === local ? "Inter" : "Arial";
  const payload = type === "text" ? { text } : { source: { kind: "inline", cues: [{ startFrame: 0, endFrame: 2, text }] } };
  return { version: "0.1", composition: { width: 360, height: 100, fps: 30, durationFrames: 2, background: "#000000" },
    assets: { font: { type: "font", family, src } },
    layers: [{ id: "label", type, ...payload, startFrame: 0, durationFrames: 2, position: { x: 0, y: 0 },
      size: { width: 360, height: 100 }, style: { fontFamily: family, fontSize: 44, color: "#ffffff",
        lineHeight: 1.4, align: "left", ...(direction !== undefined && { direction }) } }],
    exports: [{ name: "still", format: "png", width: 360, height: 100, frame: 1 }] };
}

test("paragraph direction is optional, validated and independent of alignment", () => {
  for (const type of ["text", "caption"]) {
    for (const direction of [undefined, "ltr", "rtl"]) {
      const doc = fixture(type, direction);
      assert.ok(validateComposition(doc).ok);
      const content = compileNativeScene(doc).layers[0].content;
      assert.equal(content.rtl, direction === undefined ? undefined : direction === "rtl");
      assert.equal(content.align, "left");
    }
    const invalid = fixture(type, "backwards");
    assert.equal(validateComposition(invalid).ok, false);
    assert.equal(getNativeRenderSupport(invalid).path, "layers.0.style.direction");
  }
});

const hebrew = "/System/Library/Fonts/Supplemental/Arial.ttf";
for (const [type, text, src] of [["text", "KAVIO !!!", local], ["caption", "KAVIO !!!", local],
  ["text", "שלום KAVIO 123", hebrew]]) {
  test(type + " direction changes visual order consistently in Chromium and native for " + text, async t => {
    if (!existsSync(src) || !existsSync(binary)) return t.skip("Requires the declared local test font and release renderer");
    const outDir = await mkdtemp(join(tmpdir(), "kavio-bidi-"));
    t.after(() => rm(outDir, { recursive: true, force: true }));
    const rows = {};
    for (const mode of ["browser-overlay", "cpu", ...(process.platform === "darwin" ? ["metal"] : [])]) {
      for (const direction of ["ltr", "rtl"]) {
        const result = await renderComposition(fixture(type, direction, text, src), {
          outDir, outputName: mode + "-" + direction + ".png", preset: "still",
          ...(mode === "browser-overlay" ? { renderMode: mode } : { renderMode: "native", nativeBinary: binary, compositor: mode })
        });
        assert.ok(result.ok, JSON.stringify(result.errors));
        if (mode !== "browser-overlay") assert.equal(result.native.compositor, mode);
        const pixels = execFileSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", result.outputPath,
          "-pix_fmt", "gray", "-f", "rawvideo", "-"]);
        assert.equal(pixels.length, 360 * 100);
        // Sum ink by column to isolate horizontal reordering from vertical font metrics.
        const ink = new Array(360).fill(0);
        pixels.forEach((value, i) => { ink[i % 360] += value; });
        rows[mode + direction] = ink;
      }
      const distance = (a, b) => rows[a].reduce((sum, value, x) => sum + Math.abs(value - rows[b][x]), 0);
      assert.ok(distance(mode + "ltr", mode + "rtl") > 50000, mode + " did not move the runs");
      for (const dir of ["ltr", "rtl"]) {
        const other = dir === "ltr" ? "rtl" : "ltr";
        const sameOrder = distance(mode + dir, "browser-overlay" + dir);
        const wrongOrder = distance(mode + dir, "browser-overlay" + other);
        assert.ok(sameOrder < wrongOrder, JSON.stringify({ mode, dir, sameOrder, wrongOrder }));
      }
    }
  });
}
