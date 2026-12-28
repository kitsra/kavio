import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { packageRoot } from "./helpers/run-cli.mjs";

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), "kavio-scene-backend-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=320x180:r=30:d=2",
    "-c:v", "libx264", join(cwd, "take.mp4")]);
  const project = { version: 1, duration: 2, width: 320, height: 180, fps: 30, source: "take.mp4",
    audio: false, words: [{ word: "Visible", start: 1.1, end: 1.9 }],
    scenes: [{ id: "plain", start: 0, end: 1 }, { id: "caption", start: 1, end: 2 }] };
  await writeFile(join(cwd, "mixed.json"), JSON.stringify(project));
  await writeFile(join(cwd, "clean.json"), JSON.stringify({ ...project, captions: false }));
  function render(input, output, mode, browser = true) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [
      join(packageRoot, "dist/index.js"), "--json", "edit-render", input+".json", "--out", output+".mp4",
      ...(mode ? ["--scene-renderer", mode] : []),
    ], { cwd, encoding:"utf8", timeout:30000, env: { ...process.env,
      KAVIO_NATIVE_BINARY: join(cwd, "missing-native"),
      ...(!browser && { KAVIO_CHROMIUM_PATH: join(cwd, "missing-browser") }) } });
    assert.ok(stdout, stderr);
    const data = JSON.parse(stdout);
    assert.equal(status, data.ok ? 0 : 1, stdout);
    return data;
  }
  return { render, cwd };
}

test("plain cuts render without Chromium, with cache separation from the forced overlay path", async t => {
  const { render } = await setup(t);
  const result = render("clean", "first", undefined, false);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.backends, { "ffmpeg-direct": 2, "browser-overlay": 0 });
  assert.deepEqual(result.rendered, ["plain","caption"]);
  assert.deepEqual(render("clean", "second", "auto", false).reused, ["plain","caption"]);
  assert.equal(render("clean", "forced", "browser-overlay", false).ok, false);
  assert.equal(render("mixed", "missing", undefined, false).ok, false);
  assert.equal(render("clean", "invalid", "native", false).ok, false);
});

test("mixed direct and overlay scenes retain visible captions and frame boundaries",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async t => {
    const { render, cwd } = await setup(t);
    const first = render("mixed", "cut");
    assert.deepEqual(first.backends, { "ffmpeg-direct": 1, "browser-overlay": 1 });
    const control = render("mixed", "control", "browser-overlay");
    assert.deepEqual(control.rendered, ["plain"]);
    assert.deepEqual(control.reused, ["caption"]);
    for (const name of ["cut","control"]) {
      const frames = execFileSync("ffmpeg", ["-v","error","-i",join(cwd,name+".mp4"),
        "-pix_fmt","gray","-fps_mode","passthrough","-f","rawvideo","-"], {maxBuffer:4000000});
      const size = 320 * 180;
      assert.equal(frames.length,60 * size);
      const visible = frame => frames.subarray(frame*size,(frame+1)*size).some(p => p > 100);
      assert.deepEqual([0,29,30,32,33,56,57,59].map(visible), [false,false,false,false,true,true,false,false]);
    }
  });

test("review scene selection and decoded export agree on fractional source in points in either direction",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async t => {
    const { createRequire } = await import("node:module");
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const { reviewHtml } = await import("../editor/project.mjs");
    const { readFile } = await import("node:fs/promises");
    const cwd = await mkdtemp(join(tmpdir(), "kavio-seek-"));
    t.after(() => rm(cwd, { force: true, recursive: true }));
    const video = join(cwd, "ticks.webm");
    execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i",
      "nullsrc=s=160x90:r=25:d=2,geq=lum='30+4*N':cb=128:cr=128","-c:v","libvpx-vp9","-lossless","1",video]);
    const project = { version:1, duration:2, width:160, height:90, fps:25, source:"ticks.webm", audio:false,
      words:[], scenes:[{ id:"tail",start:1.23,end:1.63 },{ id:"early",start:0.23,end:0.63 }] };
    await writeFile(join(cwd,"edit.json"), JSON.stringify(project));
    execFileSync(process.execPath,[join(packageRoot,"dist/index.js"),"edit-render","edit.json","--out","cut.mp4"],{cwd});
    const frames = execFileSync("ffmpeg",["-v","error","-i",join(cwd,"cut.mp4"),"-vf","scale=2:2",
      "-pix_fmt","rgb24","-fps_mode","passthrough","-f","rawvideo","-"]);
    assert.equal(frames.length,20*12);
    const html = await reviewHtml(project), body = await readFile(video);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route("**/*", route => {
      if (!route.request().url().endsWith("ticks.webm"))
        return route.fulfill({ contentType:"text/html", body:html });
      const range = route.request().headers().range;
      if (!range) return route.fulfill({ contentType:"video/webm", body });
      const start = Number(range.match(/bytes=(\d+)-/)[1]);
      return route.fulfill({ status:206, contentType:"video/webm", body:body.subarray(start),
        headers:{ "Accept-Ranges":"bytes", "Content-Range":"bytes "+start+"-"+(body.length-1)+"/"+body.length } });
    });
    await page.goto("https://review.invalid/");
    async function checkFrame(frame) {
      await page.waitForFunction(() => {
        const video = document.querySelector("#source");
        return video.readyState >= 2 && !video.seeking;
      }, null, {timeout:3000});
      const value = await page.locator("#source").evaluate(video => {
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.drawImage(video,0,0);
        return [ctx.getImageData(1,1,1,1).data[0], video.currentTime];
      });
      const expected = frames[frame*12];
      assert.ok(Math.abs(value[0]-expected)<=2, "frame "+frame+": review "+value+" vs decoded "+expected);
    }
    for (const index of [1,0,1]) {
      await page.locator(".scene").nth(index).click();
      await checkFrame(index*10);
    }
    for (const frame of [19,9,10,0]) {
      await page.locator("#programTarget").fill("00:00:00:"+String(frame).padStart(2,"0"));
      await page.locator("#programTarget").press("Enter");
      await checkFrame(frame);
    }
  });
