import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";

function layer(x, y, rotation, scale) {
  return { kind: "bar", text: "", color: "#ffffff", start: 0, end: 2, group: "group-1",
    keys: [{frame: 0, x, y, rotation, scale, opacity: 1, easing: "linear"}] };
}

const project = { version: 1, duration: 2, width: 640, height: 360, fps: 30, audio: false,
  source: "missing.webm", words: [], waveform: [], scenes: [
    { id: "s", start: 0, end: 2, motion: [layer(30, 35, 22, 1.3), layer(70, 65, -17, 0.8)] }
  ] };

test("canvas alignment uses transformed group bounds with guards and history",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async t => {
    const root = await mkdtemp(join(tmpdir(), "align-"));
    t.after(() => rm(root, {recursive:true, force:true}));
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml(project));
    const {chromium} = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const browser = await chromium.launch({headless:true});
    t.after(() => browser.close());
    const page = await browser.newPage({viewport:{width:1000, height:800}});
    await page.goto(pathToFileURL(file).href);
    const tracks = page.locator("#tracks button");
    await tracks.first().click();
    // Buttons can scroll the page. Compare all positions in canvas space.
    const read = () => page.locator("#stage").evaluate(stage => {
      const area = stage.getBoundingClientRect();
      const bounds = [...stage.querySelectorAll("#overlay .motion-layer")].map(node => node.getBoundingClientRect());
      const left = Math.min(...bounds.map(box => box.left - area.left));
      const right = Math.max(...bounds.map(box => box.right - area.left));
      const top = Math.min(...bounds.map(box => box.top - area.top));
      const bottom = Math.max(...bounds.map(box => box.bottom - area.top));
      return {
        Left: left, CenterX: (left + right - area.width) / 2, Right: right - area.width,
        Top: top, CenterY: (top + bottom - area.height) / 2, Bottom: bottom - area.height,
        dx: bounds[0].left - bounds[1].left, dy: bounds[0].top - bounds[1].top
      };
    });
    const close = (a, b) => assert.ok(Math.abs(a - b) < 0.1, a + " vs " + b);
    for (const axis of ["Left", "CenterX", "Right", "Top", "CenterY", "Bottom"]) {
      const before = await read();
      await page.locator("#align" + axis).click();
      const after = await read();
      close(after[axis], 0);
      close(after.dx, before.dx);
      close(after.dy, before.dy);
      await page.locator("#undo").click();
      const restored = await read();
      for (const key of Object.keys(before)) close(restored[key], before[key]);
      await page.locator("#redo").click();
      close((await read())[axis], 0);
    }
    for (const guard of ["#lockLayer", "#hideLayer"]) {
      await tracks.first().click();
      await page.locator(guard).click();
      await tracks.last().click();
      assert.equal(await page.locator("#alignLeft").isDisabled(), true);
      await tracks.first().click();
      await page.locator(guard).click();
    }
  });
