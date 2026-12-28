import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execute, reviewHtml } from "../editor/project.mjs";

const project = {
  version: 2, width: 160, height: 90, fps: 30, duration: 6, words: [], waveform: [],
  sources: [
    { source: "music-a.webm", offset: 0, duration: 3, audio: true },
    { source: "picture-b.webm", offset: 3, duration: 3, audio: true },
  ],
  scenes: [{ id: "a", sourceIndex: 0, start: 0, end: 1.5 }, { id: "b", sourceIndex: 1, start: 3, end: 4.5 }],
};

test("independent audio clip lanes are local, editable, and source-range based", async () => {
  const html = await reviewHtml(project);
  for (const id of ["addAudioClip", "audioClipLanes", "audioClipGain", "muteAudioClip", "deleteAudioClip", "audioClipPreview"])
    assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /Audio clip exceeds the shortened program timeline/);
  assert.match(html, /audio-clip-handle/);
  assert.match(html, /sourceAudioSolo/);
});

test("audio clips span picture cuts, drag/trim, mix, undo, and persist", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-audio-clips-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, frequency] of [["music-a.webm", 440], ["picture-b.webm", 660]]) {
    await execute("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=30:duration=3",
      "-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=48000:duration=3`, "-shortest",
      "-c:v", "libvpx-vp9", "-c:a", "libopus", join(root, name),
    ]);
  }
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await page.route("http://kavio.test/**", async (route) => {
    const name = new URL(route.request().url()).pathname;
    if (name === "/review.html") return route.fulfill({ path: file });
    if (name === "/music-a.webm" || name === "/picture-b.webm") return route.fulfill({ path: join(root, name.slice(1)) });
    return route.abort();
  });
  await page.goto("http://kavio.test/review.html");
  await page.waitForFunction(() => document.querySelector("#source")?.readyState > 0);
  await page.getByText("Source and sequence edits", { exact: true }).click();
  await page.locator("#rangeSource").selectOption("0");
  await page.locator("#rangeIn").fill("0");
  await page.locator("#rangeLength").fill("60");
  await page.locator("#addAudioClip").click();
  const clip = page.locator(".audio-clip");
  assert.equal(await clip.count(), 1);
  assert.equal(await page.locator("#audioClipGain").inputValue(), "1.00");
  await page.locator("#audioClipPan").evaluate((node) => { node.value = "0.5"; node.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.locator("#audioClipFadeIn").fill("5"); await page.locator("#audioClipFadeIn").blur();
  await page.locator("#audioClipFadeOut").fill("5"); await page.locator("#audioClipFadeOut").blur();

  // The added clip spans the first picture cut. Native audio preview stays
  // synchronized as the program player switches recording files.
  await page.locator("#playCut").click();
  await page.waitForFunction(() => document.querySelector("#audioClipPreview audio")?.currentTime > 0.15);
  assert.equal(await page.locator("#audioClipPreview audio").evaluate((node) => node.volume), 1, "Web Audio owns gain when pan/fades are enabled");
  await page.waitForFunction(() => document.querySelector("#source")?.src.endsWith("picture-b.webm"));
  assert.ok(await page.locator("#audioClipPreview audio").evaluate((node) => node.currentTime) > 0.8);
  await page.locator("#soloAudioClip").click();
  assert.deepEqual(await page.locator("#source").evaluate((node) => ({ muted: node.muted, volume: node.volume })), { muted: true, volume: 0 });
  assert.equal(await page.locator("#audioClipPreview audio").evaluate((node) => node.muted), false, "solo auditions even a future saved mute state without changing it");
  await page.locator("#soloAudioClip").click();
  assert.equal(await page.locator("#source").evaluate((node) => node.muted), false, "closing solo restores program audio state");
  await page.locator("#source").evaluate((node) => node.pause());

  await clip.scrollIntoViewIfNeeded();
  const body = await clip.boundingBox();
  assert.ok(body);
  await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2);
  await page.mouse.down();
  await page.mouse.move(body.x + body.width / 2 + 70, body.y + body.height / 2);
  await page.mouse.up();
  const right = await page.locator(".audio-clip-handle.right").boundingBox();
  assert.ok(right);
  await page.mouse.move(right.x + 2, right.y + right.height / 2);
  await page.mouse.down();
  await page.mouse.move(right.x - 45, right.y + right.height / 2);
  await page.mouse.up();
  await page.locator("#audioClipGain").fill("0.40");
  await page.locator("#audioClipGain").blur();
  await page.locator("#muteAudioClip").click();
  const download = page.waitForEvent("download");
  await page.locator("#download").click();
  const saved = JSON.parse(await readFile(await (await download).path(), "utf8"));
  assert.equal(saved.audioClips.length, 1);
  assert.equal(saved.audioClips[0].sourceIndex, 0);
  assert.equal(saved.audioClips[0].volume, 0.4);
  assert.equal(saved.audioClips[0].muted, true);
  assert.equal(saved.audioClips[0].pan, 0.5);
  assert.equal(saved.audioClips[0].fadeInFrames, 5);
  assert.equal(saved.audioClips[0].fadeOutFrames, 5);
  assert.ok(saved.audioClips[0].startFrame > 0, "drag repositions in output frames");
  assert.ok(saved.audioClips[0].durationFrames < 60, "right trim shortens the clip");
  await page.locator("#deleteAudioClip").click();
  assert.equal(await page.locator(".audio-clip").count(), 0);
  await page.locator("#undo").click();
  assert.equal(await page.locator(".audio-clip").count(), 1, "delete is reversible");

  // A picture trim that shortens the sequence never silently clamps audio.
  await page.locator(".scene").nth(1).click();
  await page.locator("#out").fill("3.2");
  await page.locator("#out").blur();
  assert.match(await page.locator("#audioClipStatus").textContent(), /shortened program timeline/);
});

test("file-origin independent clips retain native preview and disclose pan/fade fallback", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-audio-clip-file-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true }); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(pathToFileURL(file).href);
  await page.getByText("Source and sequence edits", { exact: true }).click();
  await page.locator("#rangeSource").selectOption("0");
  await page.locator("#rangeIn").fill("0");
  await page.locator("#rangeLength").fill("30");
  await page.locator("#addAudioClip").click();
  assert.equal(await page.locator(".audio-clip").count(), 1);
  await page.locator("#audioClipPan").evaluate((node) => { node.value = "0.5"; node.dispatchEvent(new Event("change", { bubbles: true })); });
  assert.match(await page.locator("#audioClipStatus").textContent(), /saved for export; file-origin preview uses native audio/);
});

test("browser warns on replay of removed speech and refreshes on mute and undo",
  {skip:process.env.KAVIO_EDITOR_E2E!=="1"},async t=>{
    const {chromium}=createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const dir=await mkdtemp(join(tmpdir(),"kavio-word-review-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const file=join(dir,"review.html");
    await writeFile(file,await reviewHtml({...project,
      words:[{word:"private",start:0.25,end:0.51},{word:"next",start:0.52,end:0.83}],
      audioClips:[{id:"room",sourceIndex:0,startFrame:2,offsetFrames:6,durationFrames:15}]}));
    const browser=await chromium.launch({headless:true});
    t.after(()=>browser.close());
    const page=await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(pathToFileURL(file).href);
    const panel=page.locator("#wordCutReview");
    assert.ok(await panel.isHidden());
    await page.locator(".word").first().click();
    await page.click("#remove");
    assert.match(await panel.textContent(),/1 other word shares.*audio clip 1 at program frame 3/);
    await page.locator(".audio-clip").first().click();
    await page.click("#muteAudioClip");
    assert.doesNotMatch(await panel.textContent(),/may still play/);
    assert.match(await panel.textContent(),/1 other word shares/);
    await page.click("#undo");
    assert.match(await panel.textContent(),/may still play/);
    await page.click("#undo");
    assert.ok(await panel.isHidden());
  });
