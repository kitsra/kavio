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
    keys: [{ frame: 0, x, y: x < 50 ? 38 : 62, scale: 1, rotation: x < 50 ? 15 : 0, opacity: 1, easing: "linear" }]
  })) }]
};

test("group rotation preserves pixel distances, snaps a shared turn and undoes once",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async t => {
    const root = await mkdtemp(join(tmpdir(), "kavio-group-rotation-"));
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
    const handle = page.locator("#overlay .motion-handle.rotate");
    const read = () => page.locator("#overlay .motion-layer").evaluateAll(nodes => nodes.map(node => ({
      x: parseFloat(node.style.left), y: parseFloat(node.style.top),
      angle: Math.round(Math.atan2(new DOMMatrix(getComputedStyle(node).transform).b, new DOMMatrix(getComputedStyle(node).transform).a) * 180 / Math.PI)
    })));
    await page.locator("#stage").scrollIntoViewIfNeeded();
    const box = await handle.boundingBox();
    assert.ok(box);
    const before = await read();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const stage = await page.locator("#stage").boundingBox();
    const cx = stage.x + stage.width / 2, cy = stage.y + stage.height / 2;
    const turn = 41 * Math.PI / 180;
    await page.mouse.move(x, y);
    await page.keyboard.down("Shift");
    await page.mouse.down();
    await page.mouse.move(cx + (x - cx) * Math.cos(turn) - (y - cy) * Math.sin(turn),
      cy + (x - cx) * Math.sin(turn) + (y - cy) * Math.cos(turn), { steps: 4 });
    const after = await read();
    await page.mouse.up();
    await page.keyboard.up("Shift");
    for (const [i, pose] of after.entries()) {
      assert.equal(pose.angle - before[i].angle, 45);
      const dx = (before[i].x - 50) * stage.width / 100;
      const dy = (before[i].y - 50) * stage.height / 100;
      assert.ok(Math.abs((pose.x - 50) * stage.width / 100 - (dx - dy) / Math.SQRT2) < 0.01);
      assert.ok(Math.abs((pose.y - 50) * stage.height / 100 - (dx + dy) / Math.SQRT2) < 0.01);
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
