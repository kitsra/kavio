import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";

const project = {
  version: 2, width: 640, height: 360, fps: 30, duration: 8, words: [], waveform: Array.from({ length: 240 }, (_, i) => (i % 7) / 7),
  sources: [{ source: "a.webm", offset: 0, duration: 4, audio: false }, { source: "b.webm", offset: 4, duration: 4, audio: false }],
  scenes: [{ id: "a", sourceIndex: 0, start: 0, end: 4 }]
};

test("waveform zoom scroll preserves source-clock seek, media drops, and responsive peak rendering", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "kavio-zoom-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  await page.goto(pathToFileURL(file).href);
  await page.locator("#source").evaluate(node => {
    let current = 0;
    Object.defineProperty(node, "currentTime", { configurable: true, get: () => current, set: value => { current = value; } });
  });
  const initial = await page.locator("#peaks").evaluate(node => node.width);
  await page.locator("#waveZoomIn").click();
  await page.locator("#waveZoomIn").click();
  assert.equal(await page.locator("#waveZoomLabel").innerText(), "200%");
  const metrics = await page.locator("#wave").evaluate(node => ({ width: node.clientWidth, left: node.getBoundingClientRect().left }));
  assert.ok(metrics.width > 800);
  await page.locator("#waveViewport").evaluate(node => { node.scrollLeft = node.scrollWidth / 4; });
  await page.locator("#wave").evaluate(node => {
    const rect = node.getBoundingClientRect();
    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: rect.left + rect.width * 0.75, clientY: rect.top + 40 }));
  });
  await page.waitForTimeout(30);
  assert.match(await page.locator("#time").innerText(), /0:06\.0/, "seek uses wide source-clock geometry after scroll");

  await page.getByText("Source and sequence edits", { exact: true }).click();
  await page.locator("#rangeLength").fill("30");
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("application/x-kavio-source-index", "1");
    const wave = document.querySelector("#wave");
    const rect = wave.getBoundingClientRect();
    wave.dispatchEvent(new DragEvent("drop", { bubbles: true, clientX: rect.left + rect.width * 0.25, dataTransfer: data }));
  });
  assert.equal(await page.locator(".scene").count(), 3, "media drop maps the zoomed waveform back to the source clock");
  await page.setViewportSize({ width: 700, height: 800 });
  await page.waitForTimeout(30);
  const resized = await page.locator("#peaks").evaluate(node => node.width);
  assert.notEqual(resized, initial, "resize redraws peak canvas at the new viewport size");
  await page.locator("#waveZoomReset").click();
  assert.equal(await page.locator("#waveZoomLabel").innerText(), "100%");
});
