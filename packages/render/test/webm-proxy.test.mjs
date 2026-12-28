import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createRenderHarnessServer, createVideoProxy, createVideoProxyLadder } from "../dist/index.js";

const ffmpeg = process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg";
const ffprobe = process.env.KAVIO_FFPROBE_PATH ?? "ffprobe";

function run(binary, args, options = {}) {
  return execFileSync(binary, [...(binary === ffmpeg ? ["-nostdin"] : []), "-v", "error", ...args], {
    encoding: "utf8", maxBuffer: 8 * 1024 * 1024, ...options
  });
}

function probe(path) {
  return JSON.parse(run(ffprobe, ["-show_entries", "format=duration:stream=codec_type,codec_name", "-of", "json", path]));
}

async function redThenBlueFixture(t) {
  const root = await mkdtemp(join(tmpdir(), "kavio-webm-proxy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source.mp4");
  run(ffmpeg, [
    "-f", "lavfi", "-i", "color=red:s=160x90:r=30:d=0.5",
    "-f", "lavfi", "-i", "color=blue:s=160x90:r=30:d=0.5",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:d=1",
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]", "-map", "[v]", "-map", "2:a",
    "-c:v", "libx264", "-bf", "0", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", source
  ]);
  return { root, source };
}

function assertWebmProxy(path, sourceDuration) {
  const { format, streams } = probe(path);
  const video = streams.find(stream => stream.codec_type === "video");
  const audio = streams.find(stream => stream.codec_type === "audio");
  assert.equal(video?.codec_name, "vp8", "WebM proxy uses VP8 video");
  assert.equal(audio?.codec_name, "opus", "WebM proxy preserves optional audio as Opus");
  assert.ok(Math.abs(Number(format.duration) - sourceDuration) < 1 / 20,
    `proxy duration ${format.duration} must preserve source duration ${sourceDuration}`);
}

test("WebM video proxy preserves media duration and refuses to replace an existing target", async t => {
  const { root, source } = await redThenBlueFixture(t);
  const output = join(root, "proxy.webm");
  const original = await readFile(source);
  const sourceDuration = Number(probe(source).format.duration);

  const result = await createVideoProxy(source, output, { maxEdge: 128 });
  assert.equal(result.output, output);
  assertWebmProxy(output, sourceDuration);
  assert.deepEqual(await readFile(source), original, "proxy creation must not modify the source");

  const before = await readFile(output);
  await assert.rejects(createVideoProxy(source, output, { maxEdge: 128 }), error => error?.code === "EEXIST");
  assert.deepEqual(await readFile(output), before, "an existing proxy must never be replaced");
});

test("WebM proxy ladders propagate format and browser-seek red then blue media through the render harness", async t => {
  const { root, source } = await redThenBlueFixture(t);
  const sourceDuration = Number(probe(source).format.duration);
  const ladder = await createVideoProxyLadder(source, join(root, "ladder"), {
    format: "webm", maxEdges: [128, 160]
  });

  assert.deepEqual(ladder.variants.map(item => item.src), ["proxy-128.webm", "proxy-160.webm"]);
  for (const variant of ladder.variants) {
    assertWebmProxy(join(ladder.output, variant.src), sourceDuration);
  }

  const seekable = join(ladder.output, ladder.variants.at(-1).src);
  const server = await createRenderHarnessServer({ composition: {
    version: "0.1", composition: { width: 160, height: 90, fps: 30, durationFrames: 30 },
    assets: { proxy: { type: "video", src: seekable } }, layers: [], exports: []
  } });
  t.after(() => server.close());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);

  const [red, blue] = await page.evaluate(async (sourceUrl) => {
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    video.src = sourceUrl;
    document.body.append(video);
    const wait = (event) => new Promise((resolve, reject) => {
      video.addEventListener(event, resolve, { once: true });
      video.addEventListener("error", () => reject(new Error(video.error?.message ?? "video error")), { once: true });
    });
    await wait("loadedmetadata");
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const sample = async (time) => {
      const seeked = wait("seeked");
      video.currentTime = time;
      await seeked;
      context.drawImage(video, 0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    return [await sample(0.2), await sample(0.75)];
  }, server.url + "assets/proxy");
  assert.ok(red[0] > 170 && red[1] < 80 && red[2] < 80, `expected red seek sample, got ${red}`);
  assert.ok(blue[2] > 170 && blue[0] < 80 && blue[1] < 80, `expected blue seek sample, got ${blue}`);
});

test("explicit SDR interpretation is verified on MP4 and WebM and refuses conflicting source tags", async t => {
  const { root, source } = await redThenBlueFixture(t);
  const original = await readFile(source);
  for (const [format, inputColor, matrix] of [["mp4", "srgb-bt601", "smpte170m"], ["webm", "srgb-bt709", "bt709"]]) {
    const output = join(root, "tagged." + format);
    await createVideoProxy(source, output, { maxEdge: 128, inputColor });
    const tags = JSON.parse(run(ffprobe, ["-select_streams", "v:0", "-show_entries",
      "stream=color_space,color_transfer,color_primaries", "-of", "json", output])).streams[0];
    assert.deepEqual(tags, { color_space: matrix, color_transfer: "iec61966-2-1", color_primaries: "bt709" });
    const target = join(root, "incompatible." + format);
    await assert.rejects(createVideoProxy(output, target, {
      inputColor: format === "mp4" ? "srgb-bt709" : "srgb-bt601"
    }), /Conflicting color_space on source/);
    await assert.rejects(readFile(target), { code: "ENOENT" });
  }
  assert.deepEqual(await readFile(source), original);
});
