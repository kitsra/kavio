import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";

const project = {
  version: 2, width: 320, height: 180, fps: 30, duration: 8, words: [],
  sources: [
    { source: "camera-a.mp4", offset: 0, duration: 4, audio: true },
    { source: "camera-b.mp4", offset: 4, duration: 4, audio: true }
  ],
  // Deliberately reordered. Recording B also has a source-clock gap from 4–5.
  scenes: [{ id: "b", sourceIndex: 1, start: 5, end: 8 }, { id: "a", sourceIndex: 0, start: 0, end: 4 }]
};

test("media bin previews known recordings and explicitly inserts or appends guarded source ranges", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "kavio-media-bin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await page.goto(pathToFileURL(file).href);
  const media = page.locator("#mediaBin button");
  assert.equal(await media.count(), 2);
  await media.nth(1).click();
  assert.equal(await page.locator("#rangeSource").inputValue(), "1", "selection only previews known project media");
  assert.equal(await page.locator(".scene").count(), 2, "preview does not mutate timeline");

  await page.getByText("Source and sequence edits", { exact: true }).click();
  await page.locator("#rangeIn").fill("0");
  await page.locator("#rangeLength").fill("30");
  await page.locator("#rangeAt").fill("0");
  await page.locator("#mediaInsert").click();
  assert.match(await page.locator("#mediaResult").innerText(), /Inserted/);
  assert.equal(await page.locator(".scene").count(), 3);
  const download = page.waitForEvent("download");
  await page.locator("#download").click();
  const saved = JSON.parse(await readFile(await (await download).path(), "utf8"));
  assert.deepEqual(saved.sources, project.sources, "bin selection preserves source path mapping");
  assert.equal(saved.scenes[0].sourceIndex, 1);
  await page.locator("#undo").click();
  assert.equal(await page.locator(".scene").count(), 2);

  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("application/x-kavio-source-index", "1");
    const wave = document.querySelector("#wave");
    wave.dispatchEvent(new DragEvent("drop", { bubbles: true, clientX: wave.getBoundingClientRect().left + 80, dataTransfer: data }));
  });
  assert.equal(await page.locator(".scene").count(), 4, "dragging another known source maps the source clock through reordered output scenes");
  await page.locator("#undo").click();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("application/x-kavio-source-index", "1");
    const wave = document.querySelector("#wave");
    wave.dispatchEvent(new DragEvent("drop", { bubbles: true, clientX: wave.getBoundingClientRect().left + wave.getBoundingClientRect().width * 0.525, dataTransfer: data }));
  });
  assert.match(await page.locator("#mediaResult").innerText(), /source-clock gap/);
  assert.equal(await page.locator(".scene").count(), 2, "gap drops are refused without changing the cut");
  await page.keyboard.press("Alt+A");
  assert.equal(await page.locator(".scene").count(), 3, "Alt+A appends the selected range");
});
