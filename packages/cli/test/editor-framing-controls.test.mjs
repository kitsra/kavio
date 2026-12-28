import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { composition, execute, reviewHtml, validateProject } from "../editor/project.mjs";

const project = {
  version: 2, width: 320, height: 180, duration: 2, fps: 30, audio: false, words: [], waveform: [],
  sources: [
    { source: "clip.webm", offset: 0, duration: 1, audio: false },
    { source: "clip.webm", offset: 1, duration: 1, audio: false },
  ],
  scenes: [
    { id: "a", sourceIndex: 0, start: 0, end: 1 },
    { id: "b", sourceIndex: 1, start: 1, end: 2 },
  ],
  framing: { version: 1, tracks: [[{ frame: 0, wide: true }], [{ frame: 0, wide: true }]] },
};

test("manual source framing uses cover/wide keys, preserves recordings, and supports undo/redo", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-framing-controls-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=1", "-c:v", "libvpx-vp9", join(root, "clip.webm")]);
  const file = join(root, "review.html");
  await writeFile(file, await reviewHtml(project));
  const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await page.goto(pathToFileURL(file).href);
  await page.waitForFunction(() => document.querySelector("#source")?.readyState === 4);

  await page.locator("#framingWide").uncheck();
  await page.locator("#framingX").fill("0.2");
  await page.locator("#framingY").fill("0.7");
  await page.locator("#setFraming").click();
  await page.waitForFunction(() => document.querySelector("#source")?.style.objectFit === "cover");
  assert.equal(await page.locator("#source").evaluate((video) => video.style.objectPosition), "20% 70%");
  await page.locator("#undo").click();
  await page.waitForFunction(() => document.querySelector("#source")?.style.objectFit === "contain");
  await page.locator("#redo").click();
  await page.waitForFunction(() => document.querySelector("#source")?.style.objectFit === "cover");

  await page.locator("#source").evaluate((video) => { video.currentTime = 5 / 30; video.dispatchEvent(new Event("timeupdate")); });
  await page.locator("#framingCut").check();
  await page.locator("#framingX").fill("0.35");
  await page.locator("#framingY").fill("0.4");
  await page.locator("#setFraming").click();
  assert.equal(await page.locator("#deleteFraming").isDisabled(), false, "manual source-frame key is removable");
  const revision = async () => {
    const [download]=await Promise.all([page.waitForEvent("download"),page.locator("#download").click()]);
    const saved=JSON.parse(await readFile(await download.path(),"utf8"));
    validateProject(saved);
    return saved;
  };
  const saved=await revision();
  assert.deepEqual(saved.framing.tracks[0], [{frame:0,x:0.2,y:0.7},{frame:5,x:0.35,y:0.4,cut:true}]);
  assert.deepEqual(saved.framing.tracks[1],project.framing.tracks[1]);
  const compiled=composition(saved, [join(root,"clip.webm"),join(root,"clip.webm")]);
  assert.deepEqual(compiled.layers[0].crop.keyframes.slice(0,3),[
    {frame:0,x:0.2,y:0.7},{frame:4,x:0.2,y:0.7},{frame:5,x:0.35,y:0.4}
  ]);
  assert.equal(compiled.layers[1].fit,"contain");
  await page.locator("#deleteFraming").click();
  assert.equal(await page.locator("#deleteFraming").isDisabled(), true, "deleting removes the later source-frame key");

  await page.locator(".scene").nth(1).click();
  await page.waitForFunction(() => document.querySelector("#framingStatus")?.textContent.includes("Recording 2"));
  assert.equal(await page.locator("#framingWide").isChecked(), true, "other recording framing track stays wide");

  const plain=join(root,"plain.html");
  await writeFile(plain,await reviewHtml({...project,framing:undefined}));
  await page.goto(pathToFileURL(plain).href);
  await page.waitForFunction(()=>document.querySelector("#source").readyState===4);
  await page.locator("#framingWide").uncheck();
  await page.locator("#setFraming").click();
  await page.waitForFunction(()=>document.querySelector("#source").style.objectFit==="cover");
  await page.locator("#undo").click();
  await page.waitForFunction(()=>document.querySelector("#source").style.objectFit==="contain");
  assert.equal((await revision()).framing,undefined);
});
