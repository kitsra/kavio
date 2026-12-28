import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";

const project = {
  version: 1,
  duration: 2,
  width: 640,
  height: 360,
  fps: 30,
  audio: false,
  source: "missing.webm",
  waveform: [],
  scenes: [
    { id: "first", start: 0, end: 1 },
    { id: "second", start: 1, end: 2 }
  ],
  words: []
};

test(
  "motion clipboard rebases layers, targets exact frames, guards locks, and preserves export data",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const root = await mkdtemp(join(tmpdir(), "kavio-clipboard-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml(project));
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(pathToFileURL(file).href);
    await page.getByText("+ Title", { exact: true }).click();
    await page.fill("#pose-x", "68");
    await page.locator("#key").click();
    await page.locator("#copyLayer").click();
    await page.locator("#copyKey").click();

    await page.locator(".scene").nth(1).click();
    assert.equal(await page.locator("#pasteLayer").isDisabled(), false);
    await page.locator("#pasteLayer").click();
    assert.equal(await page.locator("#tracks button").count(), 1);
    await page.locator("#undo").click();
    assert.equal(await page.locator("#tracks button").count(), 0, "layer paste is one reversible edit");
    await page.locator("#redo").click();
    assert.equal(await page.locator("#tracks button").count(), 1);
    assert.equal(await page.inputValue("#pose-x"), "68");
    await page.locator("#lockLayer").click();
    assert.equal(await page.locator("#pasteKey").isDisabled(), true, "locked layer rejects keyframe paste");
    await page.locator("#lockLayer").click();
    await page.locator("#pasteKey").click();
    assert.equal(await page.inputValue("#pose-x"), "68", "keyframe paste targets the exact current frame");

    const download = page.waitForEvent("download");
    await page.locator("#download").click();
    const revision = JSON.parse(await readFile(await (await download).path(), "utf8"));
    assert.equal(revision.scenes[1].motion.length, 1);
    assert.equal(revision.scenes[1].motion[0].start, 1, "layer source clock is rebased to destination scene start");
    assert.equal(revision.scenes[1].motion[0].end, 2, "layer duration is preserved without clipping");
    assert.equal(revision.scenes[1].motion[0].keys.find((key) => key.frame === 0).x, 68);
  }
);

test(
  "motion clipboard refuses a layer that would exceed destination scene bounds",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const root = await mkdtemp(join(tmpdir(), "kavio-clipboard-bounds-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml({
      ...project,
      duration: 3,
      scenes: [{ id: "long", start: 0, end: 2 }, { id: "short", start: 2, end: 3 }]
    }));
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(pathToFileURL(file).href);
    await page.getByText("+ Title", { exact: true }).click();
    await page.locator("#copyLayer").click();
    await page.locator(".scene").nth(1).click();
    assert.equal(await page.locator("#pasteLayer").isDisabled(), true, "paste refuses an implicit clip");
    assert.match(await page.locator("#pasteLayer").getAttribute("title") ?? "", /Copied layer does not fit/);
    assert.equal(await page.locator("#tracks button").count(), 0);
  }
);
