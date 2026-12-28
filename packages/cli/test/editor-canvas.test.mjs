import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";

test(
  "canvas motion supports selection, drag, snap guides, resize, rotate, nudging, and one-step undo",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const root = await mkdtemp(join(tmpdir(), "kavio-canvas-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml({
      version: 1,
      duration: 3,
      width: 640,
      height: 360,
      fps: 30,
      audio: false,
      source: "missing.webm",
      waveform: [],
      scenes: [{ id: "scene-1", start: 0, end: 3 }],
      words: []
    }));
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.goto(pathToFileURL(file).href);
    await page.getByText("+ Title", { exact: true }).click();
    const layer = page.locator("#overlay .motion-layer");
    await layer.waitFor();
    const initialX = Number(await page.inputValue("#pose-x"));
    await page.locator("#stage").scrollIntoViewIfNeeded();
    let box = await layer.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 70, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    const movedX = Number(await page.inputValue("#pose-x"));
    assert.ok(movedX > initialX + 1, "dragging updates the current frame keyframe");
    await page.locator("#undo").click();
    assert.equal(Number(await page.inputValue("#pose-x")), initialX, "one undo restores the entire drag gesture");
    await page.locator("#redo").click();
    assert.ok(Number(await page.inputValue("#pose-x")) > initialX + 1);

    await page.locator("#stage").scrollIntoViewIfNeeded();
    box = await layer.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 70, box.y + box.height / 2, { steps: 3 });
    assert.equal(await page.locator("#overlay .canvas-guide.vertical").count(), 1, "dragging near center shows a snap guide");
    await page.mouse.up();
    assert.equal(Math.round(Number(await page.inputValue("#pose-x"))), 50, "drag snaps to center");

    const beforeScale = Number(await page.inputValue("#pose-scale"));
    const resize = page.locator("#overlay .motion-handle.resize");
    box = await resize.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + 5, box.y + 5);
    await page.mouse.down();
    await page.mouse.move(box.x + 35, box.y + 35, { steps: 3 });
    await page.mouse.up();
    assert.ok(Number(await page.inputValue("#pose-scale")) > beforeScale, "resize handle scales the layer");

    const rotate = page.locator("#overlay .motion-handle.rotate");
    box = await rotate.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + 5, box.y + 5);
    await page.mouse.down();
    await page.mouse.move(box.x + 45, box.y + 18, { steps: 3 });
    await page.mouse.up();
    assert.notEqual(Number(await page.inputValue("#pose-rotation")), 0, "rotate handle changes rotation");

    const beforeNudge = Number(await page.inputValue("#pose-x"));
    await page.locator("body").click({ position: { x: 2, y: 2 } });
    await page.keyboard.press("ArrowRight");
    assert.equal(Number(await page.inputValue("#pose-x")), beforeNudge + 1, "arrow key nudges selected layer by one percent");
    await page.locator("#undo").click();
    assert.equal(Number(await page.inputValue("#pose-x")), beforeNudge, "nudge is one undo step");
  }
);
