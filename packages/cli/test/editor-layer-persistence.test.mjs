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
  version: 1, duration: 2, width: 640, height: 360, fps: 30, audio: false,
  source: "missing.webm", waveform: [], words: [], scenes: [{ id: "scene-1", start: 0, end: 2 }]
};

test("locked and hidden motion flags remain backward-compatible optional project data", () => {
  const legacy = structuredClone(project);
  legacy.scenes[0].motion = [{ kind: "bar", text: "", color: "#9cebc1", start: 0, end: 2, keys: [{ frame: 0, x: 50, y: 58, scale: 1, rotation: 0, opacity: 1, easing: "linear" }] }];
  const locked = structuredClone(legacy);
  locked.scenes[0].motion[0].locked = true;
  const hidden = structuredClone(locked);
  hidden.scenes[0].motion[0].hidden = true;
  assert.equal(composition(legacy, "source.mp4").layers.filter((layer) => layer.id.startsWith("motion-")).length, 1);
  assert.equal(composition(locked, "source.mp4").layers.filter((layer) => layer.id.startsWith("motion-")).length, 1, "locked layers still export");
  assert.equal(composition(hidden, "source.mp4").layers.filter((layer) => layer.id.startsWith("motion-")).length, 0, "hidden layers do not export");
});

test("layer locks, visibility, order, and history persist through revision download and reload", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-layer-persistence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const initial = join(root, "initial.html");
  await writeFile(initial, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(pathToFileURL(initial).href);
  await page.getByText("+ Title", { exact: true }).click();
  await page.getByText("+ Accent bar", { exact: true }).click();
  await page.locator("#tracks button").nth(1).click();
  await page.locator("#lowerLayer").click();
  await page.locator("#tracks button").nth(1).click();
  await page.locator("#lockLayer").click();
  const download = page.waitForEvent("download");
  await page.locator("#download").click();
  const saved = JSON.parse(await readFile(await (await download).path(), "utf8"));
  assert.equal(saved.scenes[0].motion[0].kind, "bar", "ordering is saved after raise");
  assert.equal(saved.scenes[0].motion[1].locked, true, "lock is saved as JSON data");
  assert.equal(composition(saved, "source.mp4").layers.filter((layer) => layer.id.startsWith("motion-")).length, 2, "locked visible layer exports");

  const reloaded = join(root, "reloaded.html");
  await writeFile(reloaded, await reviewHtml(saved));
  await page.goto(pathToFileURL(reloaded).href);
  await page.locator("#tracks button").nth(1).click();
  assert.equal(await page.locator("#lockLayer").textContent(), "Unlock");
  assert.equal(await page.locator("#tint").isDisabled(), true, "reloaded locked layer remains non-editable");
  await page.locator("#lockLayer").click();
  await page.locator("#hideLayer").click();
  await page.locator("#undo").click();
  assert.equal(await page.locator("#overlay .motion-layer").nth(1).isVisible(), true, "undo restores visible overlay");
  await page.locator("#redo").click();
  const hiddenDownload = page.waitForEvent("download");
  await page.locator("#download").click();
  const hidden = JSON.parse(await readFile(await (await hiddenDownload).path(), "utf8"));
  assert.equal(hidden.scenes[0].motion[1].hidden, true, "visibility is saved after redo");
  assert.equal(composition(hidden, "source.mp4").layers.filter((layer) => layer.id.startsWith("motion-")).length, 1, "saved hidden overlay does not export");
});
