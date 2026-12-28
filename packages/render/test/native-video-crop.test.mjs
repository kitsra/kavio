import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compileNativeScene, getNativeRenderSupport, renderComposition } from "../dist/index.js";
import { getNativeDecoderError } from "../dist/native-stream.js";
import { evaluateSubjectCropFocus } from "../../core/dist/index.js";

const root = resolve(new URL("../../../", import.meta.url).pathname);
const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
const ffmpeg = process.env.FFMPEG ?? "ffmpeg";

function fixture(source, crop, fit = "cover") {
  return {
    version: "0.1",
    composition: { width: 80, height: 90, fps: 30, durationFrames: 2, background: "#000000" },
    assets: { source: { type: "video", src: source } },
    layers: [{ id: "clip", type: "video", asset: "source", startFrame: 0, durationFrames: 2,
      position: { x: 0, y: 0 }, size: { width: 80, height: 90 }, fit, crop }],
    exports: [{ name: "test", format: "mp4", width: 80, height: 90, fps: 30, crf: 12 }]
  };
}

test("native compiler carries static and animated cover focus and bounds sample count", () => {
  const document = fixture("/tmp/source.mp4", { mode: "subject", x: 0, y: 1 });
  const scene = compileNativeScene(document);
  assert.deepEqual(scene.layers[0].content.crop, { x: 0, y: 1 });
  if (process.platform === "darwin") assert.equal(getNativeDecoderError(scene,"videotoolbox"),undefined);
  else assert.match(getNativeDecoderError(scene,"videotoolbox"),/macOS/);

  document.layers[0].crop = { mode: "subject", keyframes: [{ frame: 0, x: 0, y: 0 }, { frame: 1, x: 1, y: 1 }] };
  const support = getNativeRenderSupport(document);
  assert.equal(support.ok, true);
  assert.deepEqual(compileNativeScene(document).layers[0].content.crop.samples,document.layers[0].crop.keyframes);
  document.composition.durationFrames = 5;
  document.layers[0].durationFrames = 5;
  document.layers[0].crop = { mode: "subject", keyframes: [{ frame: 0, x: 0, y: 0.5, easing: "inQuad" }, { frame: 4, x: 1, y: 0.5 }] };
  const nonlinear = compileNativeScene(document).layers[0].content.crop.samples;
  assert.equal(nonlinear.length, 5);
  for (const sample of nonlinear) assert.deepEqual([sample.x, sample.y], Object.values(evaluateSubjectCropFocus(document.layers[0].crop, sample.frame)));
  document.layers[0].crop.keyframes = [{ frame: 0, x: 0, y: 0.5, easing: "inQuad" }, { frame: 9000, x: 1, y: 0.5 }];
  document.composition.durationFrames = 9001;
  document.layers[0].durationFrames = 9001;
  assert.match(getNativeRenderSupport(document).reason, /8192 samples/);
  document.layers[0].crop.keyframes[0].easing="hold";
  assert.equal(getNativeRenderSupport(document).ok,true);
  assert.deepEqual(compileNativeScene(document).layers[0].content.crop.samples,[
    {frame:0,x:0,y:0.5},{frame:8999,x:0,y:0.5},{frame:9000,x:1,y:0.5}
  ]);
  document.layers[0].crop.keyframes=Array.from({length:8193},(_,frame)=>({frame,x:0.5,y:0.5}));
  assert.match(getNativeRenderSupport(document).reason,/8192 keyframes/);

  const ignored = fixture("/tmp/source.mp4", { mode: "subject", x: 0, y: 0 }, "contain");
  assert.equal(getNativeRenderSupport(ignored).ok, true);
  assert.equal(compileNativeScene(ignored).layers[0].content.crop, undefined);
});

test("software native export selects the requested static cover edge", async t => {
  if (!existsSync(nativeBinary)) return t.skip("isolated native binary is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-native-crop-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "source.mp4");
  execFileSync(ffmpeg, ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=80x90:r=30",
    "-f", "lavfi", "-i", "color=c=blue:s=80x90:r=30", "-filter_complex", "[0:v][1:v]hstack=inputs=2",
    "-frames:v", "2", "-c:v", "libx264", "-bf", "0", "-pix_fmt", "yuv420p", "-y", source]);

  const pixel = async (x, name) => {
    const result = await renderComposition(fixture(source, { mode: "subject", x, y: 0.5 }), {
      preset: "test", renderMode: "native", nativeBinary, outDir: directory, outputName: `${name}.mp4`
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    const decoded = spawnSync(ffmpeg, ["-nostdin", "-v", "error", "-i", result.outputPath,
      "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 80 * 90 * 3 + 1024 });
    assert.equal(decoded.status, 0, decoded.stderr.toString());
    const index = (45 * 80 + 40) * 3;
    return [...decoded.stdout.subarray(index, index + 3)];
  };
  const animated = await renderComposition(fixture(source,{mode:"subject",keyframes:[
    {frame:0,x:0,y:0.5},{frame:1,x:1,y:0.5}
  ]}),{renderMode:"native",nativeBinary,preset:"test",outDir:directory,outputName:"animated.mp4"});
  assert.ok(animated.ok,JSON.stringify(animated.errors));
  const frames = execFileSync(ffmpeg,["-nostdin","-v","error","-i",animated.outputPath,
    "-fps_mode","passthrough","-pix_fmt","rgb24","-f","rawvideo","-"]);
  assert.equal(frames.length,2*80*90*3);
  const mid=(45*80+40)*3;
  const next=mid+80*90*3;
  assert.ok(frames[mid]>frames[mid+2]+80,"first frame should show the left red half");
  assert.ok(frames[next+2]>frames[next]+80,"second frame should show the right blue half");
  const frozen = fixture(source,{mode:"subject",keyframes:[{frame:0,x:0,y:0.5},{frame:1,x:1,y:0.5}]});
  frozen.layers[0].playbackRate = 0;
  const prefetched = await renderComposition(frozen,{renderMode:"native",decoder:"software-prefetch",nativeBinary,preset:"test",outDir:directory,outputName:"frozen-prefetch.mp4"});
  assert.ok(prefetched.ok,JSON.stringify(prefetched.errors));
  const frozenFrames = execFileSync(ffmpeg,["-nostdin","-v","error","-i",prefetched.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-"]);
  assert.ok(frozenFrames[mid]>frozenFrames[mid+2]+80,"frozen first frame should show red");
  assert.ok(frozenFrames[next+2]>frozenFrames[next]+80,"frozen reframed tail should show blue");
  const reversed = fixture(source,{mode:"subject",keyframes:[{frame:0,x:0,y:0.5},{frame:1,x:1,y:0.5}]});
  reversed.layers[0].reverse = true;
  const reverseResult = await renderComposition(reversed,{renderMode:"native",nativeBinary,preset:"test",outDir:directory,outputName:"reverse-motion.mp4"});
  assert.ok(reverseResult.ok,JSON.stringify(reverseResult.errors));
  const reverseFrames = execFileSync(ffmpeg,["-nostdin","-v","error","-i",reverseResult.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-"]);
  assert.ok(reverseFrames[mid]>reverseFrames[mid+2]+80,"reverse output clock frame 0 should show red");
  assert.ok(reverseFrames[next+2]>reverseFrames[next]+80,"reverse output clock frame 1 should show blue");
  const easedCrop = { mode:"subject",keyframes:[{frame:0,x:0,y:0.5,easing:"inQuad"},{frame:4,x:1,y:0.5}] };
  const eased = fixture(source,easedCrop);
  eased.composition.durationFrames = 5;
  eased.layers[0].durationFrames = 5;
  eased.layers[0].playbackRate = 0;
  const easedResult = await renderComposition(eased,{renderMode:"native",nativeBinary,preset:"test",outDir:directory,outputName:"eased-motion.mp4"});
  assert.ok(easedResult.ok,JSON.stringify(easedResult.errors));
  const easedFrames = execFileSync(ffmpeg,["-nostdin","-v","error","-i",easedResult.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-"]);
  for (let frame=0; frame<5; frame+=1) {
    const focus=evaluateSubjectCropFocus(easedCrop,frame).x;
    const index=(frame*80*90+45*80+40)*3;
    if (focus < 0.5) assert.ok(easedFrames[index]>easedFrames[index+2]+80,`frame ${frame} focus=${focus} should remain red`);
    else assert.ok(easedFrames[index+2]>easedFrames[index]+80,`frame ${frame} focus=${focus} should become blue`);
  }
  easedCrop.keyframes[0].easing="hold";
  const held=await renderComposition(eased,{renderMode:"native",nativeBinary,preset:"test",outDir:directory,outputName:"hold-motion.mp4"});
  assert.ok(held.ok,JSON.stringify(held.errors));
  const heldPixels=execFileSync(ffmpeg,["-nostdin","-v","error","-i",held.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-"]);
  for(let frame=0;frame<5;frame++){
    const index=(frame*80*90+45*80+40)*3;
    assert.ok((heldPixels[index]-heldPixels[index+2])*(frame===4?-1:1)>80,"held crop frame "+frame);
  }
  const left = await pixel(0, "left");
  const right = await pixel(1, "right");
  assert.ok(left[0] > left[2] + 80, `expected red crop, got ${left}`);
  assert.ok(right[2] > right[0] + 80, `expected blue crop, got ${right}`);
});
