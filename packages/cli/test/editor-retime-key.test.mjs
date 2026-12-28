import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execute, reviewHtml } from "../editor/project.mjs";

const motion = {
  kind: "bar", text: "", color: "#ffffff", start: 0, end: 1,
  keys: [
    { frame: 0, x: 20, y: 50, scale: 1, rotation: 0, opacity: 1, easing: "hold" },
    { frame: 10, x: 80, y: 50, scale: 1, rotation: 0, opacity: 1, easing: "linear" },
  ],
};

test(
  "motion keyframes retime at exact local frames without collisions and undo as one transaction",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "kavio-retime-key-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const media = join(root, "clip.webm");
    await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=1", "-c:v", "libvpx-vp9", media]);
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml({
      version: 1, duration: 1, width: 320, height: 180, fps: 30, audio: false,
      source: "clip.webm", waveform: [], words: [],
      scenes: [{ id: "scene-1", start: 0, end: 1, motion: [motion] }],
    }));
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => document.querySelector("#source")?.readyState === 4);
    await page.locator("#tracks button").first().click();
    const frames = () => page.locator("#keys button").allTextContents();
    assert.deepEqual(await frames(), ["Frame 0", "Frame 10"]);

    await page.locator("#retimeKeyFrame").fill("10");
    await page.locator("#retimeKey").click();
    assert.deepEqual(await frames(), ["Frame 0", "Frame 10"], "destination collision leaves the keys unchanged");
    assert.equal(await page.locator("#undo").isDisabled(), true, "a rejected collision does not create history");

    await page.locator("#retimeKeyFrame").fill("5.5");
    await page.locator("#retimeKey").click();
    assert.deepEqual(await frames(), ["Frame 0", "Frame 10"], "fractional destinations leave the keys unchanged");
    assert.equal(await page.locator("#undo").isDisabled(), true, "an invalid destination does not create history");

    await page.locator("#retimeKeyFrame").fill("5");
    await page.locator("#retimeKey").click();
    await page.waitForFunction(() => document.querySelector("#source")?.currentTime > 0.15);
    assert.deepEqual(await frames(), ["Frame 5", "Frame 10"], "retime preserves sorted keys");
    assert.equal(await page.inputValue("#pose-easing"), "hold", "retiming preserves outgoing easing");
    assert.equal(await page.inputValue("#pose-x"), "20", "retiming preserves every key value");
    await page.locator("#undo").click();
    assert.deepEqual(await frames(), ["Frame 0", "Frame 10"], "one undo restores the original keyframe frame");
    await page.locator("#redo").click();
    assert.deepEqual(await frames(), ["Frame 5", "Frame 10"], "redo restores the retimed keyframe");

    // Both scene trims and the layer origin are fractional source times.
    // The exported local span is [5,22). Frame 5 must seek to scene start.
    const trimmed = join(root, "trimmed.html");
    await writeFile(trimmed, await reviewHtml({
      version: 1, duration: 1, width: 320, height: 180, fps: 30, audio: false,
      source: "clip.webm", waveform: [], words: [],
      scenes: [{ id: "cut", start: 0.21, end: 0.78, motion: [{ ...motion, start: 0.035 }] }],
    }));
    await page.goto(pathToFileURL(trimmed).href);
    await page.waitForFunction(() => document.querySelector("#source")?.readyState === 4);
    await page.locator("#tracks button").first().click();
    assert.deepEqual(await frames(), ["Frame 10"]);
    await page.locator("#keys button").first().click();
    const input=page.locator("#retimeKeyFrame");
    assert.equal(await input.getAttribute("min"), "5");
    assert.equal(await input.getAttribute("max"), "21");
    for (const invalid of ["4","22"]) {
      await input.fill(invalid);
      await page.locator("#retimeKey").click();
      assert.deepEqual(await frames(), ["Frame 10"]);
      assert.ok(await page.locator("#undo").isDisabled());
    }
    await input.fill("5");
    await page.locator("#retimeKey").click();
    assert.deepEqual(await frames(), ["Frame 5"]);
    assert.ok(Math.abs(await page.locator("#source").evaluate(video=>video.currentTime)-0.21)<0.001);
  },
);
