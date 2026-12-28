import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";

function layer(x, y, rotation, scale) {
  return { kind: "bar", text: "", color: "#ffffff", start: 0, end: 2,
    keys: [{frame: 0, x, y, rotation, scale, opacity: 1, easing: "linear"}] };
}

const project = { version: 1, duration: 2, width: 640, height: 360, fps: 30, audio: false,
  source: "missing.webm", words: [], waveform: [], scenes: [
    { id: "s", start: 0, end: 2, motion: [layer(12, 12, 2, 0.5), layer(31, 33, 17, 0.7), layer(85, 82, -4, 0.8)] }
  ] };

test("distribution equalizes visual gaps while preserving endpoints and undo history",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async t => {
    const root = await mkdtemp(join(tmpdir(), "distribute-"));
    t.after(() => rm(root, {recursive:true, force:true}));
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml(project));
    const {chromium} = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const browser = await chromium.launch({headless:true});
    t.after(() => browser.close());
    const page = await browser.newPage({viewport:{width:1000, height:800}});
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(pathToFileURL(file).href);
    const tracks = page.locator("#tracks button");
    const poses = () => page.evaluate(() => state.scenes[0].motion);
    // Scrolling to the history buttons changes transformed DOMRects by
    // fractions of a pixel. Compare the underlying tracks exactly as well.
    const sameBounds = (actual, expected) => {
      for (const [i, value] of expected.entries()) assert.ok(Math.abs(value - actual[i]) < 0.001);
    };
    const select = async () => {
      await tracks.first().click();
      await tracks.nth(1).dispatchEvent("click", {ctrlKey:true});
      assert.ok(await page.locator("#distributeX").isDisabled());
      await tracks.last().dispatchEvent("click", {ctrlKey:true});
      assert.deepEqual(errors, []);
      assert.ok(await page.locator("#distributeX").isEnabled());
    };
    for (const axis of ["X", "Y"]) {
      await select();
      const bounds = () => page.locator("#stage").evaluate((stage, axis) => {
        const area = stage.getBoundingClientRect();
        const start = axis === "X" ? "left" : "top", end = axis === "X" ? "right" : "bottom";
        const boxes = [...stage.querySelectorAll("#overlay .motion-layer")].map(el => el.getBoundingClientRect());
        return [boxes[0][start]-area[start], boxes[2][end]-area[start],
          boxes[1][start]-boxes[0][end], boxes[2][start]-boxes[1][end]];
      }, axis);
      const before = await bounds(), original = await poses();
      assert.ok(Math.abs(before[2]-before[3]) > 1);
      await page.locator("#distribute"+axis).click();
      const after = await bounds(), distributed = await poses();
      assert.ok(Math.abs(after[2]-after[3]) < 0.1);
      sameBounds(after.slice(0,2), before.slice(0,2));
      assert.deepEqual(distributed[0], original[0]);
      assert.deepEqual(distributed[2], original[2]);
      await page.locator("#undo").click();
      assert.deepEqual(await poses(), original);
      sameBounds(await bounds(), before);
      await page.locator("#redo").click();
      assert.deepEqual(await poses(), distributed);
      sameBounds(await bounds(), after);
    }
    await select();
    await page.locator("#groupLayers").click();
    assert.ok(await page.locator("#distributeX").isDisabled());
    assert.ok(await page.locator("#distributeY").isDisabled());
  });
