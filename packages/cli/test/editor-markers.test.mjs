import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { validateProject, reviewHtml } from "../editor/project.mjs";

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

test("project validation accepts bounded source-clock markers and rejects malformed markers", () => {
  const valid = structuredClone(project);
  valid.markers = [{ id: "m1", name: "Chapter", color: "#11aa22", start: 1, duration: 0.5 }];
  validateProject(valid);
  const invalid = structuredClone(valid);
  invalid.markers[0].duration = 3;
  assert.throws(() => validateProject(invalid), /Invalid marker/);
  invalid.markers[0] = { id: "m1", name: "", color: "red", start: 1 };
  assert.throws(() => validateProject(invalid), /Invalid marker/);
});

test(
  "marker editor supports source-clock add, edit, delete, history, recovery, revision download, and safe CSV",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const root = await mkdtemp(join(tmpdir(), "kavio-markers-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "review.html");
    await writeFile(file, await reviewHtml(project));
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(pathToFileURL(file).href);
    await page.locator("#markerName").fill("=formula");
    await page.locator("#markerColor").fill("#aa1133");
    await page.locator("#markerDuration").fill("0.25");
    await page.evaluate(() => { document.querySelector("#source").currentTime = 1.25; });
    await page.locator("#addMarker").click();
    assert.equal(await page.locator("#markers button").count(), 1);
    assert.match(await page.locator("#markers button").textContent(), /0:01.25/);

    const csvDownload = page.waitForEvent("download");
    await page.locator("#exportMarkers").click();
    assert.match(await readFile(await (await csvDownload).path(), "utf8"), /"'=formula"/);

    await page.locator("#markers button").click();
    await page.locator("#markerName").fill("Edited marker");
    await page.evaluate(() => { document.querySelector("#source").currentTime = 1.5; });
    await page.locator("#editMarker").click();
    assert.match(await page.locator("#markers button").textContent(), /Edited marker · 0:01.50/);
    await page.locator("#deleteMarker").click();
    assert.equal(await page.locator("#markers button").count(), 0);
    await page.locator("#undo").click();
    assert.equal(await page.locator("#markers button").count(), 1);

    await page.locator("#recovery").click();
    await page.reload();
    assert.equal(await page.locator("#recovery").textContent(), "Restore local recovery");
    await page.locator("#recovery").click();
    assert.equal(await page.locator("#markers button").count(), 1, "recovery restores marker snapshots only after an explicit action");

    const revisionDownload = page.waitForEvent("download");
    await page.locator("#download").click();
    const revision = JSON.parse(await readFile(await (await revisionDownload).path(), "utf8"));
    assert.deepEqual(revision.markers.map(({ name, start, duration, color }) => ({ name, start, duration, color })), [
      { name: "Edited marker", start: 1.5, duration: 0.25, color: "#aa1133" }
    ]);
  }
);
