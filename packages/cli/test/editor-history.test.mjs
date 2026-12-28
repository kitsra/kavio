import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";

test(
  "editor history supports redo, keyboard shortcuts, editable guards, and opted-in recovery",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const root = await mkdtemp(join(tmpdir(), "kavio-history-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml({
      version: 1,
      duration: 3,
      width: 320,
      height: 180,
      fps: 30,
      audio: false,
      source: "missing.webm",
      waveform: [],
      scenes: [{ id: "scene-1", start: 0, end: 3 }],
      words: []
    }));
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(pathToFileURL(file).href);
    await page.locator("#undo").waitFor();

    await page.getByText("+ Title", { exact: true }).click();
    assert.equal(await page.locator("#tracks button").count(), 1);
    assert.equal(await page.locator("#undo").isDisabled(), false);

    await page.keyboard.press("Control+z");
    assert.equal(await page.locator("#tracks button").count(), 0);
    assert.equal(await page.locator("#redo").isDisabled(), false);
    await page.keyboard.press("Control+Shift+z");
    assert.equal(await page.locator("#tracks button").count(), 1);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+y");
    assert.equal(await page.locator("#tracks button").count(), 1);

    await page.locator("#copy").focus();
    await page.keyboard.press("Control+z");
    assert.equal(await page.locator("#tracks button").count(), 1, "editable fields retain native undo handling");

    await page.locator("#recovery").click();
    assert.equal(await page.locator("#recovery").textContent(), "Clear local recovery");
    await page.reload();
    assert.equal(await page.locator("#recovery").textContent(), "Restore local recovery");
    await page.locator("#recovery").click();
    assert.equal(await page.locator("#tracks button").count(), 1, "recovery requires an explicit restore action");

    const other = join(root, "other-review.html");
    await writeFile(other, await reviewHtml({
      version: 1,
      duration: 3,
      width: 320,
      height: 180,
      fps: 30,
      audio: false,
      source: "missing.webm",
      waveform: [],
      scenes: [{ id: "scene-1", start: 0, end: 3 }],
      words: [{ word: "different-project", start: 1, end: 2 }]
    }));
    await page.goto(pathToFileURL(other).href);
    assert.equal(await page.locator("#recovery").textContent(), "Enable local recovery", "recovery is scoped to the project identity");
  }
);
