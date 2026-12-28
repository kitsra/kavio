import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { composition } from "../../render/editor/project.mjs";
import { reviewHtml } from "../editor/project.mjs";

const project = {
  version: 1, duration: 3, width: 640, height: 360, fps: 30, audio: false,
  source: "missing.webm", waveform: [], words: [], scenes: [{ id: "scene-1", start: 0, end: 3 }]
};

test("motion group metadata is validated but does not change export layer semantics", () => {
  const grouped = structuredClone(project);
  grouped.scenes[0].motion = [
    { group: "group-1", kind: "bar", text: "", color: "#9cebc1", start: 0, end: 3, keys: [{ frame: 0, x: 40, y: 58, scale: 1, rotation: 0, opacity: 1, easing: "linear" }] },
    { group: "group-1", kind: "panel", text: "", color: "#15282e", start: 0, end: 3, keys: [{ frame: 0, x: 60, y: 45, scale: 1, rotation: 0, opacity: 1, easing: "linear" }] }
  ];
  const ungrouped = structuredClone(grouped);
  for (const layer of ungrouped.scenes[0].motion) delete layer.group;
  assert.deepEqual(composition(grouped, "source.mp4").layers, composition(ungrouped, "source.mp4").layers);
});

test("grouped layers move together, reject locked members, undo once, and persist ungrouping", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-motion-groups-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await page.goto(pathToFileURL(file).href);
  await page.getByText("+ Title", { exact: true }).click();
  await page.getByText("+ Accent bar", { exact: true }).click();
  const tracks = page.locator("#tracks button");
  await tracks.nth(0).click();
  await tracks.nth(1).dispatchEvent("click", { ctrlKey: true });
  assert.deepEqual(await tracks.evaluateAll((items) => items.map((item) => item.getAttribute("aria-pressed"))), ["true", "true"]);
  assert.equal(await page.locator("#groupLayers").isDisabled(), false);
  await page.locator("#groupLayers").click();
  const groupedDownload = page.waitForEvent("download");
  await page.locator("#download").click();
  const grouped = JSON.parse(await readFile(await (await groupedDownload).path(), "utf8"));
  assert.equal(grouped.scenes[0].motion[0].group, grouped.scenes[0].motion[1].group);

  assert.equal(await page.locator("#overlay .motion-handle.rotate").count(), 1);
  assert.equal(await page.locator("#overlay .motion-handle.resize").count(), 1);
  const initialBarX = Number(await page.inputValue("#pose-x"));
  const layer = page.locator("#overlay .motion-layer").nth(1);
  await page.locator("#stage").scrollIntoViewIfNeeded();
  const box = await layer.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 3 });
  await page.mouse.up();
  const movedBarX = Number(await page.inputValue("#pose-x"));
  await tracks.nth(0).click();
  const movedTitleX = Number(await page.inputValue("#pose-x"));
  assert.ok(movedBarX > initialBarX + 1);
  assert.ok(movedTitleX > 51, "one canvas gesture translates every group member");
  await page.locator("#undo").click();
  assert.equal(Number(await page.inputValue("#pose-x")), 50, "one undo restores the group gesture");
  await tracks.nth(1).click();
  assert.equal(Number(await page.inputValue("#pose-x")), initialBarX);

  await tracks.nth(0).click();
  await page.locator("#lockLayer").click();
  assert.equal(await page.locator("#ungroupLayers").isDisabled(), true, "locked group member blocks ungrouping");
  const lockedBox = await layer.boundingBox();
  await page.mouse.move(lockedBox.x + lockedBox.width / 2, lockedBox.y + lockedBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(lockedBox.x + lockedBox.width / 2 + 50, lockedBox.y + lockedBox.height / 2, { steps: 2 });
  await page.mouse.up();
  await tracks.nth(1).click();
  assert.equal(Number(await page.inputValue("#pose-x")), initialBarX, "locked group cannot move through another member");

  await tracks.nth(0).click();
  await page.locator("#lockLayer").click();
  await page.locator("#ungroupLayers").click();
  const ungroupedDownload = page.waitForEvent("download");
  await page.locator("#download").click();
  const ungrouped = JSON.parse(await readFile(await (await ungroupedDownload).path(), "utf8"));
  assert.equal(ungrouped.scenes[0].motion.every((item) => item.group === undefined), true);
});
