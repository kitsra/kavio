import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";

const project = {
  version: 1, duration: 2, width: 640, height: 360, fps: 30, audio: false,
  source: "missing.webm", waveform: [], words: [],
  scenes: [{ id: "first", start: 0, end: 1 }, { id: "second", start: 1, end: 2 }]
};

test("source-range clipboard is explicit, isolated from the layer clipboard, and uses guarded inserts", async () => {
  const html = await reviewHtml(project);
  assert.match(html, /id="copySourceRange"/);
  assert.match(html, /id="pasteSourceRange"/);
  assert.match(html, /applyRange\("insert_source"\)/);
  assert.match(html, /event\.altKey !== true \|\| event\.ctrlKey \|\| event\.metaKey/);
  assert.match(html, /Layer clipboard is separate/);
});

test("source-range clipboard inserts an immutable copied range and keeps native Ctrl+V untouched", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const root = await mkdtemp(join(tmpdir(), "kavio-source-clipboard-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(pathToFileURL(file).href);

  await page.getByText("Source and sequence edits", { exact: true }).click();
  await page.fill("#rangeIn", "3");
  await page.fill("#rangeLength", "5");
  await page.locator("#copySourceRange").click();
  await page.fill("#rangeIn", "17");
  await page.fill("#rangeLength", "1");
  await page.fill("#rangeAt", "61");
  await page.locator("#pasteSourceRange").click();
  assert.equal(await page.locator(".scene").count(), 2);
  assert.match(await page.textContent("#sourceClipboardStatus"), /valid Sequence start/);
  await page.fill("#rangeAt", "10");
  await page.locator("#pasteSourceRange").click();
  assert.equal(await page.locator(".scene").count(), 4);
  assert.equal(await page.inputValue("#rangeIn"), "3", "paste restores the copied in point");
  assert.equal(await page.inputValue("#rangeLength"), "5", "paste restores the copied duration");
  await page.locator("#undo").click();
  assert.equal(await page.locator(".scene").count(), 2, "paste is one undoable edit");
  await page.locator("#redo").click();
  assert.equal(await page.locator(".scene").count(), 4);
  const ctrlVPrevented = await page.evaluate(() => {
    const event = new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(ctrlVPrevented, false, "native clipboard shortcuts are not captured");

  const download = page.waitForEvent("download");
  await page.locator("#download").click();
  const revision = JSON.parse(await readFile(await (await download).path(), "utf8"));
  assert.deepEqual(revision.scenes.map(({ start, end }) => [start, end]), [[0, 1 / 3], [0.1, 0.26666666666666666], [1 / 3, 1], [1, 2]]);
});
