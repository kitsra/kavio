import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execute, reviewHtml } from "../editor/project.mjs";

const project = {
  version: 2, width: 320, height: 180, duration: 4, fps: 30, words: [], waveform: [],
  sources: [
    { source: "camera-a.webm", offset: 0, duration: 2, audio: false },
    { source: "camera-b.webm", offset: 2, duration: 2, audio: false }
  ],
  scenes: [{ id: "a", sourceIndex: 0, start: 0, end: 2 }, { id: "b", sourceIndex: 1, start: 2, end: 4 }]
};

test("source monitor markup is independent and permanently muted", async () => {
  const html = await reviewHtml(project);
  assert.match(html, /id="sourceMonitor" controls muted/);
  assert.match(html, /sourceMonitor\.volume = 0/);
  assert.match(html, /event\.target === \$\("sourceMonitor"\)/);
});

test("source monitor seeks and plays local sources without moving or sounding the program monitor", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-source-monitor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ["camera-a.webm", "camera-b.webm"]) {
    await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2", "-c:v", "libvpx-vp9", join(root, name)]);
  }
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await page.goto(pathToFileURL(file).href);
  await page.waitForFunction(() => document.querySelector("#source")?.readyState > 0);
  await page.locator("#source").evaluate((node) => { node.currentTime = 1; });
  await page.waitForFunction(() => document.querySelector("#source")?.currentTime > 0.9);
  const programSrc = await page.locator("#source").evaluate((node) => node.src);

  await page.locator("#mediaBin button").nth(1).click();
  await page.waitForFunction(() => {
    const node = document.querySelector("#sourceMonitor");
    return node?.src.endsWith("camera-b.webm") && node.readyState > 0;
  });
  assert.equal(await page.locator("#source").evaluate((node) => node.src), programSrc, "source browsing leaves program media selected");
  assert.ok(await page.locator("#source").evaluate((node) => node.currentTime) > 0.9, "source browsing leaves program position intact");
  assert.equal(await page.locator("#sourceMonitor").evaluate((node) => node.muted && node.volume === 0), true);

  // Program I/O must synchronize the shared range dropdown, media-bin button,
  // and source monitor rather than leaving the range associated with A.
  await page.getByText("Source and sequence edits", { exact: true }).click();
  await page.locator("#sources button").nth(1).click();
  await page.waitForFunction(() => document.querySelector("#source")?.src.endsWith("camera-b.webm"));
  await page.locator("#source").evaluate((node) => { node.currentTime = 0.4; });
  await page.waitForFunction(() => document.querySelector("#source")?.currentTime > 0.35);
  await page.locator("#markIn").click();
  assert.equal(await page.inputValue("#rangeSource"), "1");
  assert.equal(await page.locator("#mediaBin button").nth(1).getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#sourceMonitor").evaluate((node) => node.src.endsWith("camera-b.webm")), true);
  assert.ok(await page.locator("#sourceMonitor").evaluate((node) => node.currentTime) > 0.35);
  await page.locator("#source").evaluate((node) => { node.currentTime = 0.6; });
  await page.locator("#markOut").click();
  assert.equal(await page.inputValue("#rangeLength"), "6");

  await page.locator("#sourceMonitor").evaluate((node) => { node.currentTime = 0.5; });
  await page.locator("#sourceMonitorForward").click();
  await page.waitForFunction(() => Math.abs(document.querySelector("#sourceMonitor").currentTime - 16 / 30) < 0.02);
  await page.locator("#sourceMonitorMarkIn").click();
  await page.locator("#sourceMonitor").evaluate((node) => { node.currentTime = 0.7; });
  await page.locator("#sourceMonitorMarkOut").click();
  assert.equal(await page.inputValue("#rangeSource"), "1");
  assert.equal(await page.inputValue("#rangeIn"), "16");
  assert.equal(await page.inputValue("#rangeLength"), "5");

  await page.locator("#sourceMonitor").evaluate((node) => node.play());
  const before = await page.locator("#sourceMonitor").evaluate((node) => node.currentTime);
  await page.waitForTimeout(120);
  assert.ok(await page.locator("#sourceMonitor").evaluate((node) => node.currentTime) > before, "source monitor plays independently");
  await page.locator("#sourceMonitorForward").click();
  assert.equal(await page.locator("#sourceMonitor").evaluate((node) => node.paused), true, "frame stepping pauses source playback");
  await page.locator("#sourceMonitor").evaluate((node) => node.pause());
  await page.locator("#sourceMonitor").focus();
  await page.keyboard.press("l");
  await page.keyboard.press("l");
  assert.equal(await page.locator("#source").evaluate((node) => node.playbackRate), 1, "source-monitor focus does not invoke program shuttle");

  await page.locator("#rangeAt").waitFor({ state: "visible" });
  await page.fill("#rangeAt", "0");
  await page.locator("#copySourceRange").click();
  await page.locator("#mediaBin button").first().click();
  assert.equal(await page.inputValue("#rangeSource"), "0");
  await page.locator("#pasteSourceRange").click();
  assert.equal(await page.inputValue("#rangeSource"), "1", "clipboard paste restores its copied source selection");
  assert.equal(await page.locator("#mediaBin button").nth(1).getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#sourceMonitor").evaluate((node) => node.src.endsWith("camera-b.webm")), true);
  assert.equal(await page.locator(".scene").count(), 3, "monitor marks feed the existing guarded insert");
  const download = page.waitForEvent("download");
  await page.locator("#download").click();
  const revision = JSON.parse(await readFile(await (await download).path(), "utf8"));
  assert.equal(revision.scenes[0].sourceIndex, 1);
});
