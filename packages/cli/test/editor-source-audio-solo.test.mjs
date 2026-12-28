import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execute, reviewHtml } from "../editor/project.mjs";

const project = {
  version: 2, width: 320, height: 180, duration: 4, fps: 30, words: [], waveform: [],
  sources: [
    { source: "audible.webm", offset: 0, duration: 2, audio: true },
    { source: "silent.webm", offset: 2, duration: 2, audio: false }
  ],
  scenes: [{ id: "a", sourceIndex: 0, start: 0, end: 2 }, { id: "b", sourceIndex: 1, start: 2, end: 4 }]
};

test("source solo controls are explicit and preserve program audio state", async () => {
  const html = await reviewHtml(project);
  assert.match(html, /id="sourceMonitorAudio"/);
  assert.match(html, /function stopSourceAudioSolo/);
  assert.match(html, /video\.addEventListener\("play", stopSourceAudioSolo\)/);
});

test("source audio solo excludes program audio and restores it across transport and silent-source switches", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-source-solo-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-shortest", "-c:v", "libvpx-vp9", "-c:a", "libopus", join(root, "audible.webm")]);
  await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2", "-c:v", "libvpx-vp9", join(root, "silent.webm")]);
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await page.goto(pathToFileURL(file).href);
  await page.waitForFunction(() => document.querySelector("#sourceMonitor")?.readyState > 0);
  await page.locator("#source").evaluate((node) => { node.muted = false; node.volume = 0.37; });

  await page.locator("#sourceMonitorAudio").click();
  assert.equal(await page.locator("#sourceMonitorAudio").getAttribute("aria-pressed"), "true");
  assert.deepEqual(await page.locator("#source").evaluate((node) => ({ muted: node.muted, volume: node.volume })), { muted: true, volume: 0 });
  assert.equal(await page.locator("#sourceMonitor").evaluate((node) => node.muted), false);
  await page.locator("#sourceMonitor").evaluate((node) => node.play());
  assert.equal(await page.locator("#sourceMonitor").evaluate((node) => node.paused), false);
  await page.locator("#sourceMonitorAudio").click();
  assert.deepEqual(await page.locator("#source").evaluate((node) => ({ muted: node.muted, volume: node.volume })), { muted: false, volume: 0.37 });
  assert.deepEqual(await page.locator("#sourceMonitor").evaluate((node) => ({ muted: node.muted, volume: node.volume })), { muted: true, volume: 0 });

  await page.locator("#sourceMonitorAudio").click();
  await page.locator("body").click({ position: { x: 2, y: 2 } });
  await page.keyboard.press("l");
  await page.waitForFunction(() => document.querySelector("#sourceMonitorAudio")?.getAttribute("aria-pressed") === "false");
  assert.deepEqual(await page.locator("#source").evaluate((node) => ({ muted: node.muted, volume: node.volume })), { muted: false, volume: 0.37 }, "keyboard transport restores program audio");

  await page.locator("#sourceMonitorAudio").click();
  await page.locator("#mediaBin button").nth(1).click();
  assert.equal(await page.locator("#sourceMonitorAudio").isDisabled(), true, "silent source cannot enter solo mode");
  assert.equal(await page.locator("#sourceMonitorAudio").getAttribute("aria-pressed"), "false");
  assert.deepEqual(await page.locator("#source").evaluate((node) => ({ muted: node.muted, volume: node.volume })), { muted: false, volume: 0.37 }, "silent switch restores program audio");
});
