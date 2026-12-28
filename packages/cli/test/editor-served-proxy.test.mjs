import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../../bin/kavio.js", import.meta.url));
async function serve(args, t) {
  const child = spawn(process.execPath, [cli, ...args, "--json"], { cwd:dirname(args[1]), stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill());
  let stderr = "", stdout = "";
  child.stderr.on("data", (part) => stderr += part);
  for await (const part of child.stdout) { stdout += part; try { return JSON.parse(stdout); } catch {} }
  throw new Error(stderr || stdout);
}
test("served review substitutes validated proxies only for playback and preserves original project paths", { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kavio-served-proxy-")); t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source.webm"), proxy = join(root, "preview.webm"), wrong = join(root, "wrong.webm"), edit = join(root, "edit.json");
  const make = (path, duration) => spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `testsrc2=s=${path===source?"320x180":"160x90"}:r=30:d=${duration}`, "-an", "-c:v", "libvpx-vp9", "-y", path], { encoding: "utf8" });
  for (const [path, duration] of [[source, 2], [proxy, 2], [wrong, 1]]) assert.equal(make(path, duration).status, 0);
  const project = { version: 2, width: 160, height: 90, fps: 30, duration: 2, words: [], waveform: [], sources: [{ source, offset: 0, duration: 2, audio: false }], scenes: [{ id: "s", sourceIndex: 0, start: 0, end: 2 }] };
  await writeFile(edit, JSON.stringify(project));
  const served = await serve(["edit-review", edit, "--serve", "--proxy", "0=preview.webm"], t);
  assert.equal(served.ok, true,JSON.stringify(served));
  assert.deepEqual(served.proxySourceIndices,[0]);
  assert.deepEqual(await (await fetch(served.url + "media/0")).arrayBuffer().then(Buffer.from), await readFile(proxy));
  const html = await (await fetch(served.url)).text();
  assert.ok(html.includes(JSON.stringify(source)), "review/download state keeps original source path");
  const {chromium}=createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser=await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(served.url);
  await page.locator("#proxyNotice").waitFor();
  await page.locator("#source").evaluate(video=>video.readyState>0 || new Promise(resolve=>
    video.addEventListener("loadedmetadata",()=>resolve(true),{once:true})));
  assert.equal(await page.locator("#source").evaluate(video=>video.videoWidth),160);
  const event=page.waitForEvent("download");
  await page.locator("#download").click();
  const revision=JSON.parse(await readFile(await (await event).path(),"utf8"));
  assert.equal(revision.sources[0].source,source);
  assert.ok(!JSON.stringify(revision).includes("preview.webm"));
  for (const args of [["edit-review", edit, "--proxy", "0=preview.webm"], ["edit-review", edit, "--serve", "--proxy", "0=wrong.webm"], ["edit-review", edit, "--serve", "--proxy", "0=preview.webm", "--proxy", "0=preview.webm"]]) {
    const result = spawnSync(process.execPath, [cli, ...args, "--json"], { cwd:root,timeout:6000,encoding: "utf8" });
    assert.equal(result.status, 1, args.join(" "));
    assert.match(JSON.parse(result.stdout).errors[0].message,/requires edit-review --serve|duration differs|Duplicate proxy/);
  }
});

test("Kavio-generated WebM editing copies retain audio and the source picture clock", {skip:process.env.KAVIO_EDITOR_E2E!=="1"},async t=>{
  const {createVideoProxy}=await import("@kitsra/kavio-render");
  const {reviewProxies}=await import("../editor/review-proxy.mjs");
  const root=await mkdtemp(join(tmpdir(),"kavio-generated-proxy-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const source=join(root,"source.mp4"),proxy=join(root,"copy.webm");
  const ffmpeg=(...args)=>{
    const run=spawnSync("ffmpeg",["-v","error",...args],{encoding:"utf8"});
    assert.equal(run.status,0,run.stderr);
  };
  ffmpeg("-f","lavfi","-i","testsrc2=s=320x180:r=30:d=2","-f","lavfi","-i","sine=frequency=600:d=2",
    "-c:v","libx264","-c:a","aac",source);
  await createVideoProxy(source,proxy,{maxEdge:160});
  const validate=file=>reviewProxies(["0="+file],[source],30);
  assert.equal((await validate(proxy)).get(0).file,proxy);
  const mute=join(root,"mute.webm"),slow=join(root,"wrong-clock.webm");
  ffmpeg("-i",proxy,"-an","-c:v","copy",mute);
  await assert.rejects(validate(mute),/audio/);
  ffmpeg("-i",proxy,"-vf","fps=15","-c:v","libvpx","-c:a","copy",slow);
  await assert.rejects(validate(slow),/frame count or presentation clock/);
});
