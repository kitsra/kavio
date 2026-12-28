import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";
import { motionKit } from "../editor/motion.mjs";

const baseProject = {
  version: 1,
  duration: 3,
  width: 320,
  height: 180,
  fps: 30,
  audio: false,
  source: "missing.webm",
  waveform: [],
  words: [{ word: "removed", start: 2.2, end: 2.4 }],
  removedWordIndexes: [0],
  scenes: [
    { id: "first", start: 0, end: 1.5, motion: [] },
    { id: "second", start: 1.5, end: 3, motion: [] }
  ]
};

test(
  "editor joins only compatible contiguous scenes and preserves undo, redo, and removed ranges",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const root = await mkdtemp(join(tmpdir(), "kavio-join-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml(baseProject));
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(pathToFileURL(file).href);
    await page.locator("#join").waitFor();
    assert.equal(await page.locator("#join").isDisabled(), false);

    await page.locator("#join").click();
    assert.equal(await page.locator(".scene").count(), 1);
    const download = page.waitForEvent("download");
    await page.locator("#download").click();
    const revision = JSON.parse(await readFile(await (await download).path(), "utf8"));
    assert.deepEqual(revision.scenes.map(({ start, end }) => [start, end]), [[0, 3]]);
    assert.deepEqual(revision.removedWordIndexes, [0], "joining does not restore removed ranges");

    await page.locator("#undo").click();
    assert.equal(await page.locator(".scene").count(), 2);
    await page.locator("#redo").click();
    assert.equal(await page.locator(".scene").count(), 1);

    for (const start of [1.4, 1.6]) {
      const file = join(root, "discontinuous-" + start + ".html");
      await writeFile(file, await reviewHtml({
        ...baseProject, scenes: [baseProject.scenes[0], { ...baseProject.scenes[1], start }]
      }));
      await page.goto(pathToFileURL(file).href);
      assert.equal(await page.locator("#join").isDisabled(), true, "gaps and overlaps must survive");
    }

    const fillers = join(root, "fillers.html");
    await writeFile(fillers, await reviewHtml({
      ...baseProject, scenes: [{ id: "speech", start: 0, end: 3 }], removedWordIndexes: [],
      words: [{ word: "Um,", start: 0.5, end: 0.75 }, { word: "hello", start: 1, end: 1.3 }]
    }));
    await page.goto(pathToFileURL(fillers).href);
    await page.locator("#fillers").click();
    assert.deepEqual(await page.locator(".word.selected").allTextContents(), ["Um,"]);
    assert.equal(await page.locator("#undo").isDisabled(), true, "suggestions have no edit side effects");
    await page.locator("#clearWords").click();
    assert.equal(await page.locator(".word.selected").count(), 0);
    await page.locator("#fillers").click();
    await page.locator("#remove").click();
    assert.equal(await page.locator(".scene").count(), 2);
    assert.equal(await page.locator("#join").isDisabled(), true, "cannot reinsert a deleted filler");
    await page.locator("#undo").click();
    assert.equal(await page.locator(".scene").count(), 1);

    const animated = join(root, "animated.html");
    const motion = motionKit().make("title", { start: 1.5, end: 3 }, 30);
    await writeFile(animated, await reviewHtml({
      ...baseProject,
      scenes: [
        { id: "first", start: 0, end: 1.5, motion: [] },
        { id: "second", start: 1.5, end: 3, motion: [motion] }
      ]
    }));
    await page.goto(pathToFileURL(animated).href);
    assert.equal(await page.locator("#join").isDisabled(), true, "animated scenes cannot be merged");
    assert.match(await page.locator("#join").getAttribute("title"), /animation would restart differently/);
  }
);
