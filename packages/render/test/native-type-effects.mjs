import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { compileNativeScene, getNativeRenderSupport, renderComposition } from "../dist/index.js";

function documentWithText(style) {
  return { version: "0.1", composition: { width: 320, height: 180, fps: 30, durationFrames: 30, background: "#000" }, assets: {},
    layers: [{ id: "title", type: "text", text: "Kavio", startFrame: 0, durationFrames: 30, position: { x: 20, y: 20 }, size: { width: 280, height: 120 }, style: { fontFamily: "Inter", fontSize: 48, color: "#fff", ...style } }],
    exports: [{ name: "test", format: "mp4", width: 320, height: 180 }] };
}

test("native compiler preserves text stroke and shadow", () => {
  const doc = documentWithText({ background: "#1234", padding: 8, stroke: { color: "#f00", width: 3 }, shadow: { color: "#0008", x: 4, y: 5, blur: 6 } });
  assert.equal(getNativeRenderSupport(doc).ok, true);
  const content = compileNativeScene(doc).layers[0].content;
  assert.deepEqual(content.stroke, { color: [255, 0, 0, 255], width: 3 });
  assert.deepEqual(content.shadow, { color: [0, 0, 0, 136], x: 4, y: 5, blur: 6 });
  assert.deepEqual(content.background, [17, 34, 51, 68]);
  assert.equal(content.padding, 8);
});

test("native compiler keeps text-effect limits fail-closed", () => {
  const doc = documentWithText({ stroke: { color: "#f00", width: 65 } });
  assert.equal(getNativeRenderSupport(doc).ok, false);
  assert.throws(() => compileNativeScene(doc), error => error.code === "ASSET_UNSUPPORTED");
});

test("software exports retain title and caption stroke/shadow pixels", async t => {
  const directory = await mkdtemp(join(tmpdir(), "kavio-native-type-effects-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = resolve(new URL("../../../", import.meta.url).pathname);
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
  const doc = documentWithText({ stroke: { color: "#ff0000", width: 4 }, shadow: { color: "#000000", x: 8, y: 8, blur: 3 } });
  doc.layers.push({ id: "caption", type: "caption", startFrame: 0, durationFrames: 30, position: { x: 20, y: 100 }, size: { width: 280, height: 60 }, source: { kind: "inline", cues: [{ startFrame: 0, endFrame: 30, text: "caption", words: [] }] }, style: { fontFamily: "Inter", fontSize: 36, color: "#ffffff", stroke: { color: "#00ff00", width: 3 }, shadow: { color: "#000000", x: 6, y: 6, blur: 2 } } });
  const result = await renderComposition(doc, { preset: "test", renderMode: "native", nativeBinary, outDir: directory, outputName: "effects.mp4" });
  assert.equal(result.ok, true, JSON.stringify(result));
  const decoded = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", result.outputPath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1024 * 1024 });
  assert.equal(decoded.status, 0, decoded.stderr.toString());
  const pixels = decoded.stdout;
  const has = (start, end, predicate) => {
    for (let i = start * 320 * 3; i < end * 320 * 3; i += 3)
      if (predicate(pixels[i],pixels[i+1],pixels[i+2])) return true;
    return false;
  };
  assert.ok(has(0,95,(r,g,b) => r > 165 && g < 95 && b < 95), "red title outline");
  assert.ok(has(95,180,(r,g,b) => g > 165 && r < 95 && b < 95), "green caption outline");
  assert.ok(has(0,180,(r,g,b) => Math.min(r,g,b)>220), "bright text fills");
});

test("inset text and captions retain the background in cue gaps and beneath the glyph mask", async t => {
  const outDir = await mkdtemp(join(tmpdir(),"kavio-inset-"));
  t.after(() => rm(outDir, { recursive:true, force:true }));
  const style = { background:"#0000ff", padding:10, stroke:{color:"#ff0000",width:2}, fontSize:26 };
  const doc = documentWithText(style);
  doc.layers[0].size.height = 65;
  doc.layers[0].anchor = "top-left";
  doc.layers.push({ ...doc.layers[0], id:"subtitle",type:"caption", position:{x:20,y:100},
    source:{kind:"inline", cues:[{startFrame:5,endFrame:12,text:"Kavio",words:[]}]} });
  delete doc.layers[1].text;
  const result = await renderComposition(doc, { preset:"test",renderMode:"native",outDir });
  assert.ok(result.ok,JSON.stringify(result));
  const decoded = spawnSync("ffmpeg",["-v","error","-i",result.outputPath,"-f","rawvideo","-pix_fmt","rgb24","-"], {maxBuffer:6000000});
  assert.equal(decoded.status,0);
  for (const frame of [0,5,11,12,29]) {
    for (const y of [20,100]) {
      let bright = 0, red = 0;
      for(let row=y+3;row<y+60;row++) for(let x=23;x<180;x++) {
        const i=((frame*180+row)*320+x)*3;
        const [r,g,b]=decoded.stdout.subarray(i,i+3);
        if (x<26 || row<y+6) assert.ok(b>190 && r<50, "blue padding");
        if (r>180 && g>180 && b>180) bright++;
        if (r>140 && g<105 && b<110) red++;
        assert.ok(Math.max(r,g,b)>65, "background must remain under antialiased glyphs");
      }
      const visible = y===20 || (frame>=5 && frame<12);
      assert.equal(bright>0,visible);
      assert.equal(red>0,visible);
    }
  }
  doc.layers[0].style.padding=34;
  assert.equal(getNativeRenderSupport(doc).ok,false);
});
