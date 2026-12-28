import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";

const project = { version: 1, width: 160, height: 90, fps: 30, duration: 3, source: "missing.webm", audio: true, words: [], waveform: [], scenes: [{ id: "one", start: 0, end: 3 }] };

test("audio clipboard controls are scoped to independent clip lanes", async () => {
  const html = await reviewHtml(project);
  for (const id of ["duplicateAudioClip", "copyAudioClip", "pasteAudioClip"])
    assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /target\.closest\?\.\("#audioClipLanes"\)/);
  assert.match(html, /Cannot paste here/);
});

test("audio clips copy, duplicate, delete by focused shortcut and undo", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-audio-clipboard-")); t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "review.html"); await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true }); t.after(() => browser.close());
  const page = await browser.newPage(); await page.goto(pathToFileURL(file).href);
  await page.getByText("Source and sequence edits", { exact: true }).click();
  await page.locator("#rangeLength").fill("90"); await page.locator("#addAudioClip").click();
  await page.locator("#audioClipGain").fill("0.4"); await page.locator("#audioClipGain").blur();
  await page.locator("#copyAudioClip").click(); await page.locator("#pasteAudioClip").click();
  assert.equal(await page.locator(".audio-clip").count(), 2);
  await page.locator(".audio-clip").last().focus(); await page.keyboard.press("Delete");
  assert.equal(await page.locator(".audio-clip").count(), 1);
  await page.locator("#undo").click(); assert.equal(await page.locator(".audio-clip").count(), 2);
  await page.locator("#out").fill("1"); await page.locator("#out").blur();
  await page.locator("#pasteAudioClip").click();
  assert.match(await page.locator("#audioClipStatus").textContent(), /Cannot paste here/);
});
