import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execute, reviewHtml } from "../editor/project.mjs";
import { motionKit, motionLayers } from "../../render/editor/motion.mjs";
import { evaluateKeyframes } from "../../core/dist/index.js";

const holdLayer = {
  kind: "bar", text: "", color: "#ffffff", start: 0, end: 1,
  keys: [
    { frame: 0, x: 20, y: 50, scale: 1, rotation: 0, opacity: 1, easing: "hold" },
    { frame: 10, x: 80, y: 50, scale: 1, rotation: 0, opacity: 1, easing: "linear" },
  ],
};

test("hold keeps the outgoing value, including partial trims, and exports the shared hold easing", () => {
  const kit = motionKit();
  assert.equal(kit.sample(holdLayer, 9).x, 20);
  assert.equal(kit.sample(holdLayer, 10).x, 80);
  assert.throws(() => kit.validate([{ ...holdLayer, keys: [{ ...holdLayer.keys[0], easing: "Hold" }, holdLayer.keys[1]] }]), /keyframe/);

  const [whole] = motionLayers({ start: 0, end: 1, motion: [holdLayer] }, { width: 100, height: 100, fps: 30 }, 0, 0);
  assert.deepEqual(whole.keyframes.x.map((key) => key.frame), [0, 10, 29]);
  assert.equal(whole.keyframes.x[0].easing, "hold", "export preserves the shared core hold easing");
  assert.equal(evaluateKeyframes(whole.keyframes.x, 9, 0), 20);
  assert.equal(evaluateKeyframes(whole.keyframes.x, 10, 0), 80);

  const [partial] = motionLayers(
    { start: 3 / 30, end: 7 / 30, motion: [holdLayer] },
    { width: 100, height: 100, fps: 30 },
    0,
    0,
  );
  assert.deepEqual(partial.keyframes.x.map((key) => [key.frame, key.value, key.easing]), [[0, 20, "hold"], [3, 20, "hold"]]);
  assert.equal(evaluateKeyframes(partial.keyframes.x, 2, 0), 20, "trimmed hold remains stable through its final included frame");
});

test(
  "editor selects an outgoing hold, restores it through history, and previews the exact next frame",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "kavio-hold-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const media = join(root, "clip.webm");
    await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=1", "-c:v", "libvpx-vp9", media]);
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml({
      version: 1, duration: 1, width: 320, height: 180, fps: 30, audio: false,
      source: "clip.webm", waveform: [], words: [],
      scenes: [{ id: "scene-1", start: 0, end: 1, motion: [{ ...holdLayer, keys: holdLayer.keys.map((key) => ({ ...key, easing: key.frame === 0 ? "outCubic" : key.easing })) }] }],
    }));
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => document.querySelector("#source")?.readyState === 4);
    await page.locator("#tracks button").first().click();
    await page.locator("#pose-easing").selectOption("hold");
    await page.locator("#key").click();
    assert.equal(await page.inputValue("#pose-easing"), "hold");
    await page.locator("#undo").click();
    assert.equal(await page.inputValue("#pose-easing"), "outCubic", "one undo restores the former easing");
    await page.locator("#redo").click();
    assert.equal(await page.inputValue("#pose-easing"), "hold");

    const seekFrame = async (frame, expected) => {
      await page.locator("#source").evaluate((video, seconds) => {
        video.currentTime = seconds;
        video.dispatchEvent(new Event("timeupdate"));
      }, frame / 30);
      await page.waitForFunction((value) => Number(document.querySelector("#pose-x")?.value) === value, expected);
    };
    await seekFrame(9, 20);
    await seekFrame(10, 80);
  },
);
