import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute } from "../editor/project.mjs";
import { serveReview } from "../editor/serve-review.mjs";

test("served review meters switch real sources without rewriting downloaded local paths", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-served-meters-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = join(root, "first.webm"), second = join(root, "second.webm");
  for (const [path, tone] of [[first, 440], [second, 660]]) {
    await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1", "-f", "lavfi", "-i", `sine=frequency=${tone}:sample_rate=48000:duration=1`, "-shortest", "-c:v", "libvpx-vp9", "-c:a", "libopus", path]);
  }
  const project = { version: 2, width: 160, height: 90, fps: 30, duration: 2, words: [], waveform: [],
    sources: [{ source: first, offset: 0, duration: 1, audio: true }, { source: second, offset: 1, duration: 1, audio: true }],
    scenes: [{ id: "first", sourceIndex: 0, start: 0, end: 1 }, { id: "second", sourceIndex: 1, start: 1, end: 2 }] };
  const server = await serveReview(project, [first, second]);
  t.after(async () => server.close());
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(server.url);
  await page.locator("#source").evaluate(video => video.readyState > 0 || new Promise(resolve =>
    video.addEventListener("loadedmetadata", () => resolve(true), { once:true })));
  await page.locator("#enableAudioMeters").click();
  await page.locator("#playCut").click();
  await page.locator("#programLeftMeter").evaluate(meter => new Promise((resolve,reject) => {
    const start = performance.now();
    function poll() {
      if (meter.value > 0.02) resolve(true);
      else if (performance.now()-start > 5000) reject(new Error("No program audio detected"));
      else requestAnimationFrame(poll);
    }
    poll();
  }));
  await page.locator("#sources button").nth(1).click();
  await page.locator("#audioMeterStatus").filter({hasText:"Peaks reset"}).waitFor();
  const download = page.waitForEvent("download");
  await page.locator("#download").click();
  const downloaded = await download;
  const json = JSON.parse(await readFile(await downloaded.path(), "utf8"));
  assert.deepEqual(json.sources.map((source) => source.source), [first, second]);
});
