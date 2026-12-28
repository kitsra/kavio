import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { reviewHtml } from "../editor/project.mjs";

function layer(x, y, { group, rotation = 0, scale = 1 } = {}) {
  return {
    kind: "bar",
    text: "",
    color: "#ffffff",
    start: 0,
    end: 2,
    group,
    keys: [{ frame: 0, x, y, rotation, scale, opacity: 1, easing: "linear" }],
  };
}

const project = {
  version: 1,
  duration: 2,
  width: 640,
  height: 360,
  fps: 30,
  audio: false,
  source: "missing.webm",
  words: [],
  waveform: [],
  scenes: [{
    id: "scene-1",
    start: 0,
    end: 2,
    motion: [
      layer(20, 38, { group: "title-pair", rotation: 18, scale: 1.25 }),
      layer(42, 58, { group: "title-pair", rotation: -13, scale: 0.8 }),
      layer(72, 50, { rotation: 11, scale: 1.15 }),
    ],
  }],
};

function close(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1.5, `${message}: ${actual} vs ${expected}`);
}

test(
  "canvas edge snap uses transformed group and sibling bounds, draws guides, undoes, and Alt bypasses",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "kavio-edge-snap-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml(project));

    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    page.setDefaultTimeout(5000);
    await page.goto(pathToFileURL(file).href);
    await page.locator("#tracks button").first().click();
    await page.locator("#stage").scrollIntoViewIfNeeded();

    const bounds = () => page.locator("#stage").evaluate((stage) => {
      const stageBox = stage.getBoundingClientRect();
      const rect = (index) => stage.querySelector(`[data-motion-layer="${index}"]`).getBoundingClientRect();
      const group = [rect(0), rect(1)];
      const sibling = rect(2);
      const toStage = (box) => ({
        left: box.left - stageBox.left,
        right: box.right - stageBox.left,
        top: box.top - stageBox.top,
        bottom: box.bottom - stageBox.top,
      });
      return {
        stage: { width: stageBox.width, height: stageBox.height },
        group: {
          left: Math.min(...group.map((box) => box.left - stageBox.left)),
          right: Math.max(...group.map((box) => box.right - stageBox.left)),
          top: Math.min(...group.map((box) => box.top - stageBox.top)),
          bottom: Math.max(...group.map((box) => box.bottom - stageBox.top)),
        },
        members: group.map(toStage),
        sibling: toStage(sibling),
      };
    });
    const dragToSibling = async (withAlt = false) => {
      const before = await bounds();
      const node = page.locator('[data-motion-layer="0"]');
      const nodeBox = await node.boundingBox();
      assert.ok(nodeBox, "selected group member is visible");
      // Land just inside the snap threshold. The correction must use transformed
      // group bounds, not the selected member's untransformed pose.
      const dx = before.sibling.left - before.group.right + before.stage.width * 0.003;
      const x = nodeBox.x + nodeBox.width / 2;
      const y = nodeBox.y + nodeBox.height / 2;
      if (withAlt) await page.keyboard.down("Alt");
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y, { steps: 4 });
      if (withAlt) await page.keyboard.up("Alt");
      return { before };
    };

    const first = await dragToSibling();
    assert.equal(await page.locator("#overlay .canvas-guide.vertical").count(), 1, "sibling edge snap draws a vertical guide");
    assert.equal(await page.locator("#overlay .canvas-guide.horizontal").count(), 0, "horizontal position did not snap");
    await page.mouse.up();
    const snapped = await bounds();
    close(snapped.group.right, snapped.sibling.left, "group right edge snaps to transformed sibling left edge");
    const moveX = snapped.members[0].left - first.before.members[0].left;
    close(snapped.members[1].left - first.before.members[1].left, moveX, "group preserves member horizontal offset");
    close(snapped.members[1].top - first.before.members[1].top, 0, "group preserves member vertical position");

    await page.locator("#undo").click();
    const restored = await bounds();
    close(restored.group.right, first.before.group.right, "undo restores transformed group bounds");
    await page.locator("#redo").click();
    const redone = await bounds();
    close(redone.group.right, redone.sibling.left, "redo restores sibling edge snap");

    await page.locator("#undo").click();
    const bypass = await dragToSibling(true);
    assert.equal(await page.locator("#overlay .canvas-guide").count(), 0, "Alt bypass suppresses all guides");
    await page.mouse.up();
    const unsnapped = await bounds();
    assert.ok(
      unsnapped.group.right - unsnapped.sibling.left > bypass.before.stage.width * 0.001,
      "Alt keeps the raw pointer delta rather than applying the sibling edge correction",
    );
  },
);
