import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";

const project = {
  version: 1, duration: 2, width: 640, height: 360, fps: 30, audio: false,
  source: "missing.webm", waveform: [], words: [],
  scenes: [{ id: "scene-1", start: 0, end: 2, motion: [35, 65].map(x => ({
    kind: "bar", text: "", color: "#ffffff", start: 0, end: 2, group: "group-1",
    keys: [{ frame: 0, x, y: 50, scale: 1, rotation: 0, opacity: 1, easing: "linear" }]
  })) }]
};

test("group resize moves both centers around one pivot, undoes once and respects locks and visibility",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async t => {
    const root = await mkdtemp(join(tmpdir(), "kavio-group-resize-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml(project));
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    page.setDefaultTimeout(5000);
    await page.goto(pathToFileURL(file).href);
    const tracks = page.locator("#tracks button");
    await tracks.nth(1).click();
    const handle = page.locator("#overlay .motion-handle.resize");
    const read = () => page.locator("#overlay .motion-layer").evaluateAll(nodes => nodes.map(node => ({
      x: parseFloat(node.style.left), y: parseFloat(node.style.top),
      scale: new DOMMatrix(getComputedStyle(node).transform).a
    })));
    await page.locator("#stage").scrollIntoViewIfNeeded();
    const box = await handle.boundingBox();
    assert.ok(box);
    const before = await read();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y, { steps: 4 });
    const after = await read();
    await page.mouse.up();
    assert.ok(after[1].scale > 1.05, JSON.stringify(after));
    assert.equal(after[0].scale, after[1].scale);
    for (const [i, pose] of after.entries()) {
      assert.ok(Math.abs((pose.x - 50) - (before[i].x - 50) * pose.scale) < 0.001);
      assert.equal(pose.y, 50);
    }
    await page.locator("#undo").click();
    assert.deepEqual(await read(), before);
    await page.locator("#redo").click();
    assert.deepEqual(await read(), after);
    for (const control of ["#lockLayer", "#hideLayer"]) {
      await tracks.first().click();
      await page.locator(control).click();
      await tracks.nth(1).click();
      assert.equal(await handle.count(), 0, control);
      await tracks.first().click();
      await page.locator(control).click();
      assert.equal(await handle.count(), 1);
    }
  });
