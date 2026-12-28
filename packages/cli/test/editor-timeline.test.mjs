import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectEdit, applyEdits } from "@kitsra/kavio-render/editor";
import { execute, reviewHtml } from "../editor/project.mjs";

test(
  "timeline cuts actual source ranges and downloads a reversible revision",
  {
    skip: process.env.KAVIO_EDITOR_E2E !== "1",
  },
  async (t) => {
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const root = await mkdtemp(join(tmpdir(), "kavio-timeline-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    // A freely decodable source also works in Chromium builds without H.264.
    await execute("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x180:r=30:d=3",
      "-c:v",
      "libvpx-vp9",
      join(root, "review.webm"),
    ]);
    const scene = { id: "<img src=x>", start: 0, end: 3 };
    const data = {
      version: 1,
      duration: 3,
      width: 320,
      height: 180,
      fps: 30,
      audio: false,
      source: "review.webm",
      waveform: Array(6000).fill(0.25),
      scenes: [scene],
      words: [{ word: "test", start: 1.021, end: 1.478 }],
    };
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml(data));
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => document.querySelector("video").readyState > 0);
    assert.equal(await page.locator("img").count(), 0);
    await page.getByText("+ Title", { exact: true }).click();
    await page.fill("#copy", "<img src=x>");
    await page.locator("#copy").blur();
    await page.getByText("+ Accent bar", { exact: true }).click();
    await page.click("#lowerLayer");
    assert.equal(await page.locator("#overlay div").last().textContent(), "<img src=x>");
    assert.equal(await page.locator("#overlay img").count(), 0);
    await page.locator("#keys button").last().click();
    await page.fill("#pose-x", "64");
    await page.click("#key");
    assert.equal(
      await page
        .locator("#overlay div")
        .first()
        .evaluate((el) => el.style.left),
      "64%"
    );
    await page.click("#hideLayer");
    assert.equal(await page.locator("#overlay div").first().isVisible(), false);
    await page.click("#undo");
    await page.click(".word");
    await page.click("#remove");
    assert.equal(await page.locator(".scene").count(), 2);
    await page.click("#later");
    await page.click("#undo");
    const download = page.waitForEvent("download");
    await page.click("#download");
    const revision = JSON.parse(await readFile(await (await download).path(), "utf8"));
    assert.equal(revision.scenes[0].motion[0].keys.at(-1).x, 64);
    assert.equal(revision.scenes[1].motion[1].text, "<img src=x>");
    assert.deepEqual(
      revision.scenes.map((s) => [s.start, s.end]),
      [
        [0, 1],
        [1.5, 3],
      ]
    );
    assert.equal(revision.words.length, 1);
    const automated = applyEdits(data, { baseRevision: inspectEdit(data).revision,
      operations: [{ op: "remove_words", indexes: [0] }] });
    assert.deepEqual(revision.scenes.map(({ id, start, end }) => ({ id, start, end })), automated.scenes);
    assert.deepEqual(revision.removedWordIndexes, automated.removedWordIndexes);
    await page.click("#undo");
    assert.equal(await page.locator(".scene").count(), 1);
    await page.click(".word");
    await page.click("#split");
    assert.equal(await page.locator(".scene").count(), 2);
    await copyFile(join(root, "review.webm"), join(root, "another.webm"));
    const multi = {
      ...data,
      version: 2,
      duration: 6,
      sources: [
        { source: "review.webm", offset: 0, duration: 3, audio: false },
        { source: "another.webm", offset: 3, duration: 3, audio: false },
      ],
      scenes: [
        { id: "a", sourceIndex: 0, start: 2.6, end: 3 },
        { id: "b", sourceIndex: 1, start: 3.2, end: 4 },
      ],
      words: [{ word: "second", start: 3.4, end: 3.6 }],
    };
    await writeFile(file, await reviewHtml(multi));
    await page.reload();
    await page.click("#playCut");
    await page.waitForFunction(
      () =>
        document.querySelector("video").src.endsWith("another.webm") &&
        document.querySelector("video").currentTime > 0.25
    );
    await page.click(".word");
    assert.equal(await page.inputValue("#in"), "3.200");
    await page.fill("#in", "0");
    await page.locator("#in").blur();
    assert.equal(await page.inputValue("#in"), "3.000");
    await page.click("#earlier");
    await page.click("#playCut");
    await page.waitForFunction(
      () =>
        document.querySelector("video").src.endsWith("review.webm") &&
        document.querySelector("video").currentTime > 2.6
    );
    await page.setViewportSize({ width: 390, height: 820 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
);
