import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { compileNativeScene, getNativeRenderSupport, renderComposition } from "../dist/index.js";

function fixture(textMotion) {
  return { version: "0.1", composition: { width: 320, height: 100, fps: 30, durationFrames: 8, background: "#000" }, assets: {},
    layers: [{ id: "title", type: "text", text: "A😀 B", startFrame: 0, durationFrames: 8, position: { x: 0, y: 0 }, size: { width: 300, height: 80 }, style: { fontFamily: "Inter", fontSize: 32, color: "#fff" }, textMotion }],
    exports: [{ name: "test", format: "mp4", width: 320, height: 100 }] };
}

test("native typeOn emits sparse UTF-8 visibility samples without text truncation", () => {
  const scene = compileNativeScene(fixture({ type: "typeOn", staggerFrames: 2 }));
  const content = scene.layers[0].content;
  assert.equal(content.text, "A😀 B");
  assert.deepEqual(content.captions.map(sample => [sample.frame, sample.text, sample.visible]), [
    [0, "", [[0, 1]]], [2, "", [[0, 5]]], [4, "", [[0, 7]]]
  ]);
});

test("native text motion rejects unsupported named sweep colors and allows word typeOn", () => {
  assert.equal(getNativeRenderSupport(fixture({ type: "highlightSweep", color:"tomato" })).ok, false);
  assert.equal(getNativeRenderSupport(fixture({ type: "typeOn", split: "word" })).ok, true);
});

test("native typeOn coalesces centered and end-origin visibility ranges", () => {
  const center = compileNativeScene(fixture({ type: "typeOn", origin: "center", staggerFrames: 1 })).layers[0].content.captions;
  assert.deepEqual(center.map(sample => [sample.frame, sample.visible]), [[0, [[1, 5]]], [1, [[0, 7]]]]);
  const end = compileNativeScene(fixture({ type: "typeOn", origin: "end", staggerFrames: 1 })).layers[0].content.captions;
  assert.deepEqual(end.map(sample => [sample.frame, sample.visible]), [[0, [[6, 7]]], [1, [[1, 7]]], [2, [[0, 7]]]]);
});

test("native typeOn maps word, none, and CRLF line fragments to source bytes", () => {
  const word = fixture({ type: "typeOn", split: "word", staggerFrames: 1 });
  word.layers[0].text = "one two";
  assert.deepEqual(compileNativeScene(word).layers[0].content.captions.map(sample => sample.visible), [
    [[0, 3]], [[0, 7]]
  ]);

  const none = fixture({ type: "typeOn", split: "none", staggerFrames: 1 });
  none.layers[0].text = "one two";
  assert.deepEqual(compileNativeScene(none).layers[0].content.captions.map(sample => sample.visible), [
    [[0, 7]]
  ]);

  const line = fixture({ type: "typeOn", split: "line", staggerFrames: 1 });
  line.layers[0].text = "A\r\nB";
  assert.deepEqual(compileNativeScene(line).layers[0].content.captions.map(sample => sample.visible), [
    [[0, 1]], [[0, 4]]
  ]);
});

test("native typeOn export keeps centered glyph placement while revealing", async t => {
  const root = resolve(new URL("../../../", import.meta.url).pathname);
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
  if (!existsSync(nativeBinary)) return t.skip("native release binary is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-native-type-on-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const doc = fixture({ type: "typeOn", staggerFrames: 1 });
  doc.composition = { width: 160, height: 80, fps: 30, durationFrames: 2, background: "#000" };
  doc.exports[0] = { name: "test", format: "mp4", width: 160, height: 80 };
  doc.layers[0] = { ...doc.layers[0], text: "AB", durationFrames: 2, size: { width: 160, height: 80 }, style: { fontFamily: "Inter", fontSize: 44, color: "#fff", align: "center" } };
  const result = await renderComposition(doc, { preset: "test", renderMode: "native", nativeBinary, outDir: directory });
  assert.equal(result.ok, true, JSON.stringify(result));
  const decoded = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", result.outputPath, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 160 * 80 * 3 * 2 + 1024 });
  assert.equal(decoded.status, 0, decoded.stderr.toString());
  const leftInk = frame => {
    let left = Infinity;
    for (let y = 0; y < 80; y += 1) for (let x = 0; x < 160; x += 1) {
      const offset = (frame * 160 * 80 + y * 160 + x) * 3;
      if (decoded.stdout[offset] > 180 && decoded.stdout[offset + 1] > 180 && decoded.stdout[offset + 2] > 180) left = Math.min(left, x);
    }
    return left;
  };
  const stride = 160 * 80 * 3;
  assert.equal(decoded.stdout.length, 2 * stride);
  const ink = frame => decoded.stdout.subarray(frame*stride,(frame+1)*stride).filter(channel=>channel>180).length;
  assert.ok(ink(1) > ink(0) * 1.5, "the second glyph must appear only in the second frame");
  const first = leftInk(0), final = leftInk(1);
  assert.ok(Number.isFinite(first) && Number.isFinite(final), "revealed glyphs must be visible");
  assert.ok(Math.abs(first - final) <= 1, `glyph reflow shifted the first glyph from ${first} to ${final}`);
});

test("scramble uses the shared seeded sequence, delayed UTF-8 ranges and bounded holds", async()=>{
  const {renderTextMotionFragmentText}=await import("@kitsra/kavio-core");
  const motion={type:"scramble",split:"word",durationFrames:3,staggerFrames:4,origin:"end",seed:7};
  const doc=fixture(motion);
  doc.layers[0].text="Hé 世界";
  const samples=compileNativeScene(doc).layers[0].content.captions;
  const first=renderTextMotionFragmentText("世界",1,0,motion,2);
  assert.equal(samples[0].text,"Hé "+first);
  assert.deepEqual(samples[0].visible,[[4,6]]);
  assert.equal(samples[2].text,"Hé 世界");
  assert.deepEqual(samples[2].visible,[[4,10]]);
  assert.equal(samples.at(-1).frame,6);
  assert.deepEqual(samples.at(-1).visible,[[0,10]]);
  assert.deepEqual(samples,compileNativeScene(doc).layers[0].content.captions);
  doc.layers[0].textMotion.seed=8;
  assert.notEqual(compileNativeScene(doc).layers[0].content.captions[0].text,samples[0].text);
  doc.layers[0].durationFrames=doc.composition.durationFrames=30000;
  assert.ok(compileNativeScene(doc).layers[0].content.captions.length<=6);
  doc.layers[0].textMotion.durationFrames=30000;
  assert.match(getNativeRenderSupport(doc).reason,/scramble exceeds/);
});

test("CPU and Metal scramble settle on the fully shaped static text and hold", async t=>{
  const {streamNativeFrames}=await import("../dist/index.js");
  const binary=process.env.KAVIO_NATIVE_BINARY??resolve(new URL("../../../native/target/release/kavio-native",import.meta.url).pathname);
  if(!existsSync(binary)) return t.skip("Build Rust first");
  const doc=fixture({type:"scramble",durationFrames:3,split:"char",staggerFrames:1,seed:12});
  doc.layers[0].text="Code";
  const scene=compileNativeScene(doc);
  delete doc.layers[0].textMotion;
  const still=compileNativeScene(doc);
  async function pixels(target,compositor){
    const chunks=[];
    await streamNativeFrames({scene:target,binary,compositor,onChunk:async chunk=>chunks.push(chunk)});
    return Buffer.concat(chunks);
  }
  for(const compositor of process.platform==="darwin"?["cpu","metal"]:["cpu"]){
    const frames=await pixels(scene,compositor);
    const reference=await pixels(still,compositor);
    const size=320*100*3;
    assert.equal(frames.length,size*8);
    assert.ok(!frames.subarray(0,size).equals(reference.subarray(0,size)));
    assert.ok(frames.subarray(5*size).equals(reference.subarray(5*size)));
  }
});
