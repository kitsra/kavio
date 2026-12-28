import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execute, reviewHtml } from "../editor/project.mjs";

const project = {
  version: 2, width: 320, height: 180, duration: 4, fps: 30, words: [],
  waveform: Array.from({ length: 240 }, (_, index) => ((index * 7) % 19) / 19),
  sources: [
    { source: "take-a.webm", offset: 0, duration: 2, audio: true },
    { source: "take-b.webm", offset: 2, duration: 2, audio: true }
  ],
  scenes: [{ id: "a", sourceIndex: 0, start: 0, end: 2 }, { id: "b", sourceIndex: 1, start: 2, end: 4 }]
};

test("source waveform lanes use the shared source-clock viewport", async () => {
  const html = await reviewHtml(project);
  assert.match(html, /id="audioLanes"/);
  assert.match(html, /function renderAudioLanes/);
  assert.match(html, /audioLanes\.style\.width =/);
});

test("multiple source waveform lanes seek their own source and stay zoom/scroll aligned", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-wave-lanes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, frequency] of [["take-a.webm", "440"], ["take-b.webm", "660"]]) {
    await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2", "-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=48000:duration=2`, "-shortest", "-c:v", "libvpx-vp9", "-c:a", "libopus", join(root, name)]);
  }
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await page.goto(pathToFileURL(file).href);
  await page.waitForFunction(() => document.querySelector("#source")?.readyState === 4);
  assert.deepEqual(await page.locator("#source").evaluate((node) => ({ readyState: node.readyState, src: node.src, error: node.error?.code ?? null })), { readyState: 4, src: pathToFileURL(join(root, "take-a.webm")).href, error: null }, "program source loads local media");
  const lanes = page.locator("#audioLanes .audio-lane");
  assert.equal(await lanes.count(), 2);
  assert.equal(await lanes.nth(1).getAttribute("aria-label"), "Source audio lane: 2 · take-b.webm. Click to seek this source.");
  await page.waitForFunction(() => {
    const canvas = document.querySelectorAll("#audioLanes canvas")[1];
    if (!canvas) return false;
    return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some((v, i) => i % 4 === 3 && v > 0);
  });
  assert.equal(await lanes.nth(1).locator("canvas").evaluate((canvas) => {
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    return data.some((value, index) => index % 4 === 3 && value > 0);
  }), true, "second lane draws its source-window waveform");

  await page.locator("#waveZoomIn").click();
  assert.equal(await page.locator("#wave").evaluate((node) => node.style.width), "150%");
  assert.equal(await page.locator("#audioLanes").evaluate((node) => node.style.width), "150%");
  await page.locator("#waveViewport").evaluate((node) => { node.scrollLeft = 80; node.dispatchEvent(new Event("scroll")); });
  const aligned = await page.evaluate(() => {
    const wave = document.querySelector("#wave").getBoundingClientRect();
    const lanes = document.querySelector("#audioLanes").getBoundingClientRect();
    return Math.abs(wave.left - lanes.left) < 1 && document.querySelector("#waveViewport").scrollLeft > 0;
  });
  assert.equal(aligned, true, "lanes share the waveform scroll viewport");

  await lanes.nth(1).focus();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("kavio-source-change")));
  assert.ok(await lanes.nth(1).evaluate(lane => document.activeElement === lane), "redrawing lanes preserves keyboard focus");

  const clickLaneAt = (index, fraction) => page.locator("#audioLanes .audio-lane").nth(index).evaluate((lane, fraction) => {
    const box = lane.getBoundingClientRect();
    lane.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: box.left + box.width * fraction }));
  }, fraction);

  // Exercise an interior seek while switching files, before either boundary seek.
  await clickLaneAt(1, 3 / 4);
  await page.waitForFunction(() => {
    const source = document.querySelector("#source");
    return source?.src.endsWith("take-b.webm") && source.readyState >= 2 && Math.abs(source.currentTime - 1) < 0.04;
  });
  await clickLaneAt(0, 1);
  await page.waitForFunction(() => document.querySelector("#source")?.src.endsWith("take-a.webm") && document.querySelector("#source")?.currentTime > 1.8);
  assert.equal(await page.inputValue("#rangeSource"), "0", "the end of the first lane remains in its source");

  await clickLaneAt(1, 0);
  await page.waitForFunction(() => document.querySelector("#source")?.src.endsWith("take-b.webm") && document.querySelector("#source")?.currentTime < 0.1);
  assert.equal(await page.inputValue("#rangeSource"), "1", "the beginning of the second lane selects its own source");

  await clickLaneAt(1, 3 / 4);
  await page.waitForFunction(() => document.querySelector("#source")?.src.endsWith("take-b.webm") && document.querySelector("#source")?.currentTime > 0.9);
  assert.equal(await page.locator("#audioLanes .audio-lane").nth(1).getAttribute("aria-pressed"), "true");
  assert.equal(await page.inputValue("#rangeSource"), "1");
  assert.equal(await page.locator(".scene").count(), 2, "lane browsing does not alter cuts");
});
