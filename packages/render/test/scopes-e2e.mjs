import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { inspectVideoFrame, measureVideoScopes } from "../dist/index.js";
import { createCatalog } from "../../mcp/dist/catalog.js";

test("RGB, luma, parade and vectorscope grids preserve counts and orientation", () => {
  const { summary, histogram, waveform, parade, vectorscope } =
    measureVideoScopes(Uint8Array.of(0,0,0, 255,255,255, 255,0,0, 0,0,255), 4, 1);
  assert.deepEqual([summary.black, summary.white, summary.minLuma, summary.maxLuma], [1,1,0,255]);
  assert.equal(histogram.luma[54], 1);
  assert.equal(histogram.luma[18], 1);
  assert.equal(histogram.red[255], 2);
  assert.equal(waveform[0], 1);
  assert.equal(waveform[63*64+16], 1);
  assert.equal(parade[63*192+32], 1);
  assert.equal(vectorscope[32*64+32], 2);
  const sum = a => a.reduce((x,y) => x+y, 0);
  assert.deepEqual([sum(waveform),sum(parade),sum(vectorscope)], [4,12,4]);
  assert.throws(() => measureVideoScopes(new Uint8Array(4),1,1), /RGB24/);
});

test("CLI, MCP and SDK select the same presented frame and render an offline report", async t => {
  const dir = await mkdtemp(join(tmpdir(),"kavio-scopes-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const source = join(dir,"clip.mp4"), report = join(dir,"report.html");
  execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","color=black:s=320x180:r=4:d=1",
    "-f","lavfi","-i","color=white:s=320x180:r=4:d=1","-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0",
    "-c:v","libx264",source]);
  assert.equal((await inspectVideoFrame(source,3)).summary.maxLuma,0);
  const sdk = await inspectVideoFrame(source,4);
  assert.equal(sdk.summary.minLuma,255);
  await assert.rejects(inspectVideoFrame(source,8),/frame 8/);
  await assert.rejects(inspectVideoFrame(source,0,AbortSignal.abort()), e => e.code === "RENDER_CANCELLED");
  const tool = createCatalog().tools.find(t => t.name === "inspect_video_frame");
  const result = await tool.handler({source,frame:4,histogram:true});
  assert.deepEqual(result.data.summary,sdk.summary);
  assert.deepEqual(result.data.histogram,sdk.histogram);
  assert.equal((await tool.handler({source:"https://invalid",frame:0})).ok,false);
  const args = [new URL("../../cli/dist/index.js",import.meta.url).pathname,"--json","scopes",source,"--frame","4","--out",report];
  assert.deepEqual(JSON.parse(execFileSync(process.execPath,args)).summary,sdk.summary);
  assert.notEqual(spawnSync(process.execPath,args).status,0);
  const browser = await chromium.launch({headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({offline:true});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(pathToFileURL(report).href);
  assert.deepEqual(errors,[]);
  assert.deepEqual(await page.locator("canvas").evaluateAll(items => items.map(c =>
    c.getContext("2d").getImageData(0,0,c.width,c.height).data.some((v,i) => i%4!==3 && v>150))), [true,true,true,true]);
});
