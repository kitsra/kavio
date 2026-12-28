import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execute, reviewHtml } from "../editor/project.mjs";

const project = {
  version: 2, width: 160, height: 90, fps: 30, duration: 4, words: [], waveform: [],
  sources: [
    { source: "mono.webm", offset: 0, duration: 2, audio: true },
    { source: "other.webm", offset: 2, duration: 2, audio: true },
  ],
  scenes: [{ id: "first", sourceIndex: 0, start: 0, end: 2 }, { id: "second", sourceIndex: 1, start: 2, end: 4 }],
};

test("program meters are explicit, accessible, and source-resettable", async () => {
  const html = await reviewHtml(project);
  for (const id of ["sourceLeftMeter", "sourceRightMeter", "programLeftMeter", "programRightMeter"])
    assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /sourceStereo\.channelCountMode = "explicit"/);
  assert.match(html, /getFloatTimeDomainData/);
  assert.match(html, /file-origin media; normal program audio remains unchanged/);
  assert.match(html, /kavio-source-change/);
  assert.match(html, /audioMeterAwaitingPlayback = true/);
  assert.match(html, /Clipping detected/);
});

test("program meters upmix mono, report near/full scale, and reset on source changes", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-editor-meters-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const makeSource = async (name, expression) => execute("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=2",
    "-f", "lavfi", "-i", `aevalsrc=${expression}:s=48000:d=2`, "-shortest",
    "-c:v", "libvpx-vp9", "-c:a", "libopus", join(root, name),
  ]);
  await makeSource("mono.webm", "0.99*sin(2*PI*440*t)");
  await makeSource("other.webm", "1|1");
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("http://kavio.test/**", async (route) => {
    const name = new URL(route.request().url()).pathname;
    if (name === "/review.html") return route.fulfill({ path: file });
    if (name === "/mono.webm" || name === "/other.webm")
      return route.fulfill({ path: join(root, name.slice(1)) });
    return route.abort();
  });
  await page.goto("http://kavio.test/review.html");
  await page.waitForFunction(() => document.querySelector("#source")?.readyState > 0);
  await page.locator("#enableAudioMeters").click();
  await page.locator("#playCut").click();
  await page.waitForFunction(() => Number(document.querySelector("#programLeftMeter")?.value) > 0.1);
  const levels = await page.locator("#audioMeters meter").evaluateAll((nodes) => nodes.map((node) => Number(node.value)));
  assert.equal(levels.length, 4);
  assert.ok(levels.every((value) => value > 0), "source and program stereo meters receive signal");
  assert.match(await page.locator("#audioMeterStatus").textContent(), /Near limit|Clipping detected/, "near-full-scale source produces a warning");
  await page.locator("#sources button").nth(1).click();
  assert.match(await page.locator("#audioMeterStatus").textContent(), /Peaks reset for the new program source/);
  assert.equal(await page.locator("#sourceLeftPeak").textContent(), "−∞ dBFS");
  assert.equal(await page.locator("#resetAudioMeters").isDisabled(), false);
  await page.locator("#source").evaluate((node) => node.play());
  await page.waitForFunction(() => document.querySelector("#audioMeterStatus")?.textContent?.startsWith("Clipping detected"));
});

test("file-origin meter enable leaves native program playback untouched", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-editor-file-meters-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml({ ...project, version: 1, source: "missing.webm", audio: true, duration: 2, scenes: [{ id: "one", start: 0, end: 2 }] }));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(pathToFileURL(file).href);
  await page.locator("#enableAudioMeters").click();
  assert.match(await page.locator("#audioMeterStatus").textContent(), /file-origin media/);
  assert.deepEqual(await page.locator("#source").evaluate((node) => ({ muted: node.muted, pan: node.dataset.audioPan ?? null })), { muted: false, pan: null });
});
