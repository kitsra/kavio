import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execute, reviewHtml } from "../editor/project.mjs";

test("media bin lazily samples bounded local video thumbnails", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-media-thumbnails-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=1", "-c:v", "libvpx-vp9", join(root, "clip.webm")]);
  await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=180x320:r=30:d=1", "-c:v", "libvpx-vp9", join(root, "tall clip.webm")]);
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml({ version: 2, width: 320, height: 180, duration: 1, fps: 30, audio: false, words: [], waveform: [], sources: ["clip.webm", "missing.webm", "tall clip.webm"].map((source,i)=>({source,offset:i,duration:1,audio:false})), scenes: [{ id: "scene", sourceIndex: 0, start: 0, end: 1 }] }));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  page.setDefaultTimeout(5000);
  await page.goto(pathToFileURL(file).href);
  await page.locator("#mediaBin button").first().hover();
  await page.locator("#mediaBin button").last().focus();
  await page.waitForFunction(() => document.querySelectorAll("#mediaBin canvas").length === 2);
  assert.deepEqual(await page.locator("#mediaBin button").evaluateAll(buttons =>
    buttons.map(button=>{
      const canvas = button.querySelector("canvas");
      return canvas ? [canvas.width,canvas.height] : null;
    })), [[160,90],null,[51,90]]);
});
