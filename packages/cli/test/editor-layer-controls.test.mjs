import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";
import { composition } from "../../render/editor/project.mjs";
import { execute } from "../../render/editor/project.mjs";
import { cacheKey, renderEdit } from "../../render/editor/incremental.mjs";

const project = {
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
};

test("layer visibility and order compile into different scene documents and cache keys", () => {
  const visible = structuredClone(project);
  visible.scenes[0].motion = [
    { kind: "bar", text: "", color: "#9cebc1", start: 0, end: 3, keys: [{ frame: 0, x: 50, y: 58, scale: 1, rotation: 0, opacity: 1, easing: "linear" }] },
    { kind: "panel", text: "", color: "#15282e", start: 0, end: 3, keys: [{ frame: 0, x: 50, y: 45, scale: 1, rotation: 0, opacity: 1, easing: "linear" }] }
  ];
  const hidden = structuredClone(visible);
  hidden.scenes[0].motion[1].hidden = true;
  const reordered = structuredClone(visible);
  reordered.scenes[0].motion.reverse();
  const visibleDoc = composition(visible, "/tmp/source.mp4", visible.scenes, visible.words);
  const hiddenDoc = composition(hidden, "/tmp/source.mp4", hidden.scenes, hidden.words);
  const reorderedDoc = composition(reordered, "/tmp/source.mp4", reordered.scenes, reordered.words);
  assert.equal(visibleDoc.layers.filter((layer) => layer.id.startsWith("motion-")).length, 2);
  assert.equal(hiddenDoc.layers.filter((layer) => layer.id.startsWith("motion-")).length, 1, "hidden layers do not export");
  assert.deepEqual(
    visibleDoc.layers.filter((layer) => layer.id.startsWith("motion-")).map((layer) => layer.z),
    [2, 4],
    "motion list order determines exported z order"
  );
  assert.notEqual(cacheKey("source", visibleDoc, ["renderer"]), cacheKey("source", hiddenDoc, ["renderer"]));
  assert.notEqual(cacheKey("source", visibleDoc, ["renderer"]), cacheKey("source", reorderedDoc, ["renderer"]));
});

test(
  "editor layer controls lock, retain visibility, duplicate, order, and undo",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const root = await mkdtemp(join(tmpdir(), "kavio-layer-controls-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml(project));
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(pathToFileURL(file).href);
    await page.getByText("+ Title", { exact: true }).click();
    await page.getByText("+ Accent bar", { exact: true }).click();
    assert.equal(await page.locator("#tracks button").count(), 2);

    await page.locator("#tracks button").first().click();
    await page.locator("#lockLayer").click();
    assert.equal(await page.locator("#lockLayer").textContent(), "Unlock");
    assert.equal(await page.locator("#copy").isDisabled(), true);
    assert.equal(await page.locator("#hideLayer").isDisabled(), true);
    assert.equal(await page.locator("#duplicateLayer").isDisabled(), true);
    assert.equal(await page.locator("#overlay .motion-layer").first().isVisible(), true, "locking does not hide a rendered layer");
    const before = await page.inputValue("#pose-x");
    await page.locator("body").click({ position: { x: 2, y: 2 } });
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.inputValue("#pose-x"), before, "locking blocks keyboard motion edits");

    await page.locator("#lockLayer").click();
    await page.locator("#duplicateLayer").click();
    assert.equal(await page.locator("#tracks button").count(), 3);
    assert.equal(await page.locator("#tracks button").nth(1).getAttribute("aria-pressed"), "true", "duplicate selects the new layer");
    await page.locator("#hideLayer").click();
    assert.equal(await page.locator("#overlay .motion-layer").nth(1).isVisible(), false, "visibility control hides the live layer");
    await page.locator("#undo").click();
    assert.equal(await page.locator("#overlay .motion-layer").nth(1).isVisible(), true, "undo restores visibility");
    await page.locator("#redo").click();
    assert.equal(await page.locator("#overlay .motion-layer").nth(1).isVisible(), false, "redo reapplies visibility");
    await page.locator("#lowerLayer").click();
    assert.equal(await page.locator("#tracks button").nth(0).getAttribute("aria-pressed"), "true", "lower changes selected layer order");
  }
);

test(
  "visibility edits invalidate the scene cache and the resulting exports decode",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "kavio-layer-render-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = join(root, "source.mp4");
    const cache = join(root, "cache");
    await execute("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=1",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", source
    ]);
    const visible = structuredClone(project);
    visible.duration = 1;
    visible.width = 160;
    visible.height = 90;
    visible.source = source;
    visible.scenes = [{ id: "scene-1", start: 0, end: 1 }];
    visible.scenes[0].motion = [
      { kind: "bar", text: "", color: "#9cebc1", start: 0, end: 1, keys: [{ frame: 0, x: 50, y: 58, scale: 1, rotation: 0, opacity: 1, easing: "linear" }] }
    ];
    const first = await renderEdit(visible, source, cache, join(root, "visible.mp4"));
    const hidden = structuredClone(visible);
    hidden.scenes[0].motion[0].hidden = true;
    const second = await renderEdit(hidden, source, cache, join(root, "hidden.mp4"));
    assert.deepEqual(first.rendered, ["scene-1"]);
    assert.deepEqual(second.rendered, ["scene-1"], "visibility change cannot reuse the prior visual cache entry");
    for (const output of [join(root, "visible.mp4"), join(root, "hidden.mp4")]) {
      await execute("ffmpeg", ["-v", "error", "-xerror", "-i", output, "-f", "null", "-"]);
    }
  }
);
