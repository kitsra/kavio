import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { motionKit, motionLayers } from "../editor/motion.mjs";
import { reviewHtml } from "../editor/project.mjs";
import { evaluateEasing } from "../../core/dist/index.js";

const kit = motionKit();

function item(easing = "cubic-bezier(0.25,0.1,0.25,1)") {
  return {
    kind: "title", text: "Curve", color: "#ffffff", start: 0, end: 1,
    keys: [
      { frame: 0, x: 0, y: 50, scale: 1, rotation: 0, opacity: 0, easing },
      { frame: 10, x: 100, y: 50, scale: 1, rotation: 0, opacity: 1, easing: "linear" },
    ],
  };
}

test("cubic Bezier easing is bounded, validated, and carried into exported motion keyframes", () => {
  const curve = "cubic-bezier(0.2,-0.5,0.8,1.5)";
  assert.deepEqual(kit.parseCubicBezier(curve), [0.2, -0.5, 0.8, 1.5]);
  assert.equal(kit.formatCubicBezier([0.2, -0.5, 0.8, 1.5]), curve);
  assert.equal(kit.parseCubicBezier("cubic-bezier(1.1,0,0,1)"), null);
  assert.equal(kit.parseCubicBezier("cubic-bezier(0,NaN,1,1)"), null);
  assert.throws(() => kit.validate([{ ...item("cubic-bezier(0,4,1,1)") }]), /keyframe/);

  const layer = item(curve);
  const midpoint = kit.sample(layer, 5);
  assert.ok(Math.abs(midpoint.x - evaluateEasing(curve, 0.5) * 100) < 1e-6);
  const [compiled] = motionLayers({ start: 0, end: 1, motion: [layer] }, { width: 100, height: 100, fps: 30 }, 0, 0);
  assert.equal(compiled.keyframes.x[0].easing, curve);
});

test(
  "curve inspector maps screen coordinates without jumps, updates the live shape, and undoes one drag",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const root = await mkdtemp(join(tmpdir(), "kavio-curve-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml({
      version: 1, duration: 3, width: 640, height: 360, fps: 30, audio: false,
      source: "missing.webm", waveform: [], scenes: [{ id: "scene-1", start: 0, end: 3 }], words: []
    }));
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.goto(pathToFileURL(file).href);
    await page.getByText("+ Title", { exact: true }).click();
    await page.locator("#pose-easing").selectOption("custom");
    await page.locator("#key").click();
    assert.equal(await page.locator("#curveEditor").isVisible(), true);
    assert.equal(await page.inputValue("#curveX1"), "0.25");

    await page.locator("#curveGraph").evaluate((graph) => {
      graph.style.width = "260px";
      graph.style.height = "200px";
      graph.style.aspectRatio = "auto";
    });
    const read = () => page.locator("#curveGraph").evaluate((graph) => ({
      x: Number(document.querySelector("#curveX1").value),
      y: Number(document.querySelector("#curveY1").value),
      path: graph.querySelector(".curve-path").getAttribute("d"),
      handle: graph.querySelector('[data-curve-handle="0"]').getAttribute("cy"),
      start: graph.querySelector('[data-curve-connector="0"]').getAttribute("y1"),
      end: graph.querySelector('[data-curve-connector="1"]').getAttribute("y1"),
    }));
    const before = await read();
    assert.equal(before.start, "60", "first connector starts at curveY(0)");
    assert.equal(before.end, "40", "second connector starts at curveY(1)");
    const handle = page.locator('#curveGraph [data-curve-handle="0"]');
    await page.locator("#curveGraph").scrollIntoViewIfNeeded();
    const box = await handle.boundingBox();
    assert.ok(box);
    const centerX = box.x + box.width * 0.65;
    const centerY = box.y + box.height * 0.65;
    await page.mouse.move(centerX, centerY);
    await page.mouse.down();
    await page.mouse.move(centerX, centerY);
    const steady = await read();
    assert.ok(Math.abs(steady.x - before.x) < 0.005, "pointer starts at the existing X value without a jump");
    assert.ok(Math.abs(steady.y - before.y) < 0.01, "pointer starts at the existing Y value without a jump");
    await page.mouse.move(centerX + 45, centerY + 8, { steps: 4 });
    const changed = await read();
    assert.ok(changed.x > before.x + 0.1, "dragging changes the Bezier control point");
    assert.notEqual(changed.path, before.path, "curve path changes during the active drag");
    assert.notEqual(changed.handle, before.handle, "handle position changes during the active drag");
    await page.mouse.up();
    await page.locator("#undo").click();
    const restored = await read();
    assert.equal(restored.x, before.x, "one undo restores the whole graph drag");
    assert.equal(restored.y, before.y, "undo restores the original vertical control point");
  }
);
