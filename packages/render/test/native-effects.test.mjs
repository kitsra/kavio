import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { compileNativeScene, getNativeRenderSupport, renderComposition } from "../dist/index.js";

function fixture(effects = []) {
  return {
    version: "0.1", composition: { width: 64, height: 64, fps: 30, durationFrames: 2, background: "#000" }, assets: {},
    layers: [{ id: "color", type: "shape", shape: "rect", fill: "#64c832", startFrame: 0, durationFrames: 2,
      position: { x: 0, y: 0 }, size: { width: 64, height: 64 }, effects }],
    exports: [{ name: "test", format: "mp4", width: 64, height: 64 }]
  };
}

test("native compiler carries bounded general CPU color effects", () => {
  const scene = compileNativeScene(fixture([
    { type: "blur", radius: 3 }, { type: "brightness", value: 0.5 },
    { type: "contrast", value: 1.25 }, { type: "saturate", value: 0 }, { type: "tint", color: "#ff000080" }
  ]));
  assert.deepEqual(scene.layers[0].states[0].effects, {
    blur: 3, brightness: 0.5, contrast: 1.25, saturate: 0, tint: [255, 0, 0, 128]
  });
});

test("native preflight rejects invalid and ambiguous general effects", () => {
  for (const effects of [
    [{ type: "blur", radius: 49 }], [{ type: "brightness", value: -0.01 }],
    [{ type: "tint", color: "red" }], [{ type: "saturate", value: 1 }, { type: "saturate", value: 0.5 }]
  ]) assert.equal(getNativeRenderSupport(fixture(effects)).ok, false);
  const doc = fixture([{ type: "blur", radius: 4 }]);
  doc.layers[0].transitionIn = { type: "blurDissolve", durationFrames: 1 };
  assert.equal(getNativeRenderSupport(doc).ok, false);
});

test("software export applies selected general color effects", async t => {
  const root = resolve(new URL("../../../", import.meta.url).pathname);
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
  if (!existsSync(nativeBinary)) return t.skip("native release binary is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-native-effects-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const base = await renderComposition(fixture(), { preset: "test", renderMode: "native", nativeBinary, outDir: directory, outputName: "base.mp4" });
  const effected = await renderComposition(fixture([{ type: "brightness", value: 0.5 }, { type: "saturate", value: 0 }, { type: "tint", color: "#ff000080" }]), { preset: "test", renderMode: "native", nativeBinary, outDir: directory, outputName: "effect.mp4" });
  assert.equal(base.ok, true, JSON.stringify(base));
  assert.equal(effected.ok, true, JSON.stringify(effected));
  const pixel = path => {
    const decoded = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", path, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 64 * 64 * 3 + 1024 });
    assert.equal(decoded.status, 0, decoded.stderr.toString());
    return [...decoded.stdout.subarray((32 * 64 + 32) * 3, (32 * 64 + 33) * 3)];
  };
  const original = pixel(base.outputPath);
  const changed = pixel(effected.outputPath);
  assert.ok(changed[0] > changed[1] && Math.abs(changed[1] - changed[2]) <= 2, `${changed}`);
  assert.ok(changed[0] < original[0] && changed[1] < original[1], `${original} -> ${changed}`);
});

test("shared effect order produces matching sampled colors in browser and native exports",async t=>{
  const {validateComposition}=await import("@kitsra/kavio-schema");
  const {evaluateLayer}=await import("@kitsra/kavio-core");
  for(const effect of [{},{type:"blur"},{type:"tint"},{type:"saturate",value:-1},{type:"brightness",value:"1"}])
    assert.equal(validateComposition(fixture([effect])).ok,false);
  const doc=fixture([{type:"tint",color:"#ff000080"},{type:"saturate",value:0},
    {type:"brightness",value:0.5},{type:"blur",radius:2}]);
  assert.deepEqual(evaluateLayer(doc.layers[0],0,doc.composition).effects.map(e=>e.type),["blur","brightness","saturate","tint"]);
  const directory=await mkdtemp(join(tmpdir(),"kavio-color-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const nativeBinary=process.env.KAVIO_NATIVE_BINARY ?? resolve(new URL("../../../native/target/release/kavio-native",import.meta.url).pathname);
  const pixels=[];
  for(const renderMode of ["browser-overlay","native"]){
    const result=await renderComposition(doc,{preset:"test",renderMode,nativeBinary,outDir:directory,outputName:renderMode+".mp4"});
    assert.equal(result.ok,true,JSON.stringify(result));
    const decoded=spawnSync("ffmpeg",["-v","error","-i",result.outputPath,"-frames:v","1","-vf","crop=2:2:32:32","-pix_fmt","rgb24","-f","rawvideo","-"]);
    assert.equal(decoded.status,0,decoded.stderr.toString());
    pixels.push([...decoded.stdout.subarray(0,3)]);
  }
  assert.ok(pixels[0][0]>pixels[0][1]+25,JSON.stringify(pixels));
  assert.ok(pixels[0].every((v,i)=>Math.abs(v-pixels[1][i])<6),JSON.stringify(pixels));
});

test("native fixed surfaces begin at their own frame and retain the sampled effect",()=>{
  const doc=fixture([{type:"brightness",value:0.8}]);
  doc.composition.durationFrames=108000;
  doc.layers[0].startFrame=90000;
  doc.layers[0].durationFrames=18000;
  const layer=compileNativeScene(doc).layers[0];
  assert.deepEqual(layer.states.map(s=>s.frame),[90000]);
  assert.equal(layer.end,108000);
  assert.equal(layer.states[0].effects.brightness,0.8);
});
