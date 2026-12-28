import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";

const project = {
  version: 2, width: 320, height: 180, fps: 30, duration: 6, waveform: [], words: [],
  sources: [
    { source: "missing-a.webm", offset: 0, duration: 3, audio: false },
    { source: "missing-b.webm", offset: 3, duration: 3, audio: false }
  ],
  scenes: [{ id: "scene-a", sourceIndex: 0, start: 0, end: 3 }, { id: "scene-b", sourceIndex: 1, start: 3, end: 6 }]
};

test("J/K/L shuttle is focus-safe, uses the speed ladder, and frame-steps within a source", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "kavio-shuttle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(() => {
    const node = document.querySelector("#source");
    let current = 1, rate = 1, paused = true;
    Object.defineProperties(node, {
      currentTime: { configurable: true, get: () => current, set: value => { current = value; } },
      playbackRate: { configurable: true, get: () => rate, set: value => { rate = value; } },
      paused: { configurable: true, get: () => paused }
    });
    node.play = () => { paused = false; return Promise.resolve(); };
    node.pause = () => { paused = true; };
  });

  await page.keyboard.press("l");
  assert.equal(await page.locator("#source").evaluate(node => node.playbackRate), 1);
  await page.keyboard.press("l");
  assert.equal(await page.locator("#source").evaluate(node => node.playbackRate), 2);
  await page.keyboard.press("k");
  assert.equal(await page.locator("#source").evaluate(node => node.playbackRate), 1);
  assert.equal(await page.locator("#source").evaluate(node => node.paused), true);

  const before = await page.locator("#source").evaluate(node => node.currentTime);
  await page.keyboard.press(",");
  assert.equal(await page.locator("#source").evaluate(node => node.currentTime), before - 1 / 30);
  await page.getByText("Source and sequence edits", { exact: true }).click();
  await page.locator("#rangeIn").focus();
  await page.keyboard.press("l");
  assert.equal(await page.locator("#source").evaluate(node => node.playbackRate), 1, "editable controls retain normal keyboard input");
  await page.locator("body").click({ position: { x: 2, y: 2 } });
  await page.keyboard.press("j");
  await page.waitForTimeout(80);
  assert.ok(await page.locator("#source").evaluate(node => node.currentTime) < before - 1 / 30, "reverse shuttle steps whole source frames");
  await page.locator("#sources button").nth(1).click();
  assert.equal(await page.locator("#source").evaluate(node => node.playbackRate), 1, "switching source cancels reverse shuttle and restores rate");
  await page.locator("#source").evaluate(node => {
    node.playbackRate = 4;
    node.dispatchEvent(new Event("play"));
  });
  assert.equal(await page.locator("#source").evaluate(node => node.playbackRate), 1, "ordinary playback restores normal rate after shuttle");
  await page.locator("#source").evaluate(node => { node.currentTime = 1; });
  await page.keyboard.press("i");
  await page.locator("#source").evaluate(node => { node.currentTime = 2; });
  await page.keyboard.press("o");
  assert.equal(await page.locator("#rangeSource").inputValue(), "1");
  assert.equal(await page.locator("#rangeIn").inputValue(), "30");
  assert.equal(await page.locator("#rangeLength").inputValue(), "30", "I/O delegate to existing source mark controls");
  await page.keyboard.press("k");
});
