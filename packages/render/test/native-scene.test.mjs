import assert from "node:assert/strict";
import test from "node:test";
import { compileNativeScene, getNativeRenderSupport, renderComposition, createFakeFfmpegRunner } from "../dist/index.js";
import { evaluateLayer, evaluateTransitionSeries } from "../../core/dist/index.js";
import { transitionTypes, validateComposition } from "../../schema/dist/index.js";

function fixture() {
  return { version: "0.1", composition: { width: 320, height: 180, fps: 30, durationFrames: 30, background: "#102030" }, assets: {},
    layers: [{ id: "box", type: "shape", shape: "rect", fill: "#f00", startFrame: 0, durationFrames: 30, position: { x: 160, y: 90 }, size: { width: 100, height: 60 }, anchor: "center" }],
    exports: [{ name: "test", format: "mp4", width: 320, height: 180 }] };
}

test("static layers compile to one retained state", () => {
  const scene = compileNativeScene(fixture());
  assert.equal(scene.layers[0].states.length, 1);
  assert.deepEqual(scene.layers[0].content.color, [255, 0, 0, 255]);
  assert.deepEqual(scene.layers[0].anchor, [0.5, 0.5]);
  assert.equal(scene.layers[0].end, 30);
});

test("compiled easing, rotation, opacity and fades match the existing evaluator", () => {
  const doc = fixture();
  Object.assign(doc.layers[0], { keyframes: { x: [{ frame: 0, value: 40 }, { frame: 29, value: 240, easing: "inOutCubic" }], scale: [{ frame: 0, value: 1 }, { frame: 29, value: 1.5 }], rotation: [{ frame: 0, value: -15 }, { frame: 29, value: 15 }] }, transitionIn: { type: "fade", durationFrames: 6 } });
  const layer = compileNativeScene(doc).layers[0];
  for (let frame = 0; frame < 30; frame++) {
    const actual = layer.states.findLast(s => s.frame <= frame);
    const expected = evaluateLayer(doc.layers[0], frame, doc.composition);
    assert.equal(actual.x, expected.position.x);
    assert.equal(actual.scale, expected.scale);
    assert.equal(actual.rotation, expected.rotation);
    assert.equal(actual.opacity, expected.opacity);
  }
});

test("native preflight refuses unsupported content and missing font choices", () => {
  const cases = [
    d => { d.layers[0].mask = { source: { kind: "asset", asset: "matte" } }; },
    d => { d.layers[0].effects = [{ type: "blur", radius: 49 }]; },
    d => { d.layers[0].transitionIn = { type: "dip", color: "red", durationFrames: 5 }; },
    d => { delete d.layers[0].size; },
    d => { d.layers[0] = { ...d.layers[0], type: "text", text: "Hello" }; },
    d => { d.composition.background = "transparent"; },
    d => { d.layers[0] = { ...d.layers[0], type: "image", asset: "remote" }; d.assets.remote = { type: "image", src: "https://example.com/a.png" }; }
  ];
  for (const mutate of cases) {
    const doc = fixture(); mutate(doc);
    assert.equal(getNativeRenderSupport(doc).ok, false);
    assert.throws(() => compileNativeScene(doc), e => e.code === "ASSET_UNSUPPORTED");
  }
});

test("z order is compiled and omitted shape fill remains transparent", () => {
  const doc = fixture();
  doc.layers.push({ ...doc.layers[0], id: "behind", z: -1 });
  delete doc.layers[1].fill;
  const scene = compileNativeScene(doc);
  assert.equal(scene.layers[0].id, "behind");
  assert.deepEqual(scene.layers[0].content.color, [0, 0, 0, 0]);
});

test("unsupported native render fails before launching FFmpeg", async () => {
  const doc = fixture(); delete doc.layers[0].size;
  const runner = createFakeFfmpegRunner();
  const result = await renderComposition(doc, { preset: "test", renderMode: "native", ffmpegRunner: runner });
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, "ASSET_UNSUPPORTED");
  assert.equal(runner.calls.length, 0);
});

test("surface budgets reject unreasonable retained allocations", () => {
  const doc = fixture();
  doc.layers = Array.from({ length: 9 }, (_, i) => ({ ...doc.layers[0], id: String(i), size: { width: 3840, height: 2160 } }));
  assert.throws(() => compileNativeScene(doc), e => e.code === "RENDER_FAILED" && e.message.includes("surfaces exceed"));
});

test("native track timing cannot bridge an inactive layer gap", () => {
  const doc = fixture();
  doc.tracks = [{ id: "main", clips: [{ id: "c", layerId: "box", startFrame: 10, durationFrames: 20 }] }];
  assert.equal(getNativeRenderSupport(doc).ok, false);
  assert.equal(getNativeRenderSupport(doc).path, "tracks.0.clips.0");
});

test("the shared catalog validates and compiles every transition without losing effects", () => {
  assert.equal(new Set(transitionTypes).size, 36);
  for (const type of transitionTypes) {
    const doc = fixture();
    doc.layers[0].transitionIn = { type, durationFrames: 30, easing: "linear" };
    assert.equal(validateComposition(doc).ok, true, type);
    const scene = compileNativeScene(doc);
    assert.equal(scene.protocol, 2);
    for (let frame = 0; frame < 30; frame++) {
      const actual = scene.layers[0].states.findLast(s => s.frame <= frame);
      const expected = evaluateLayer(doc.layers[0], frame, doc.composition);
      for (const key of ["reveal", "revealShape", "revealPattern", "transform"]) {
        assert.deepEqual(actual.effects?.[key], expected[key], `${type} frame ${frame} ${key}`);
      }
      assert.equal(actual.effects?.blur ?? 0, expected.filter?.blur ?? 0);
      assert.equal(actual.effects?.wash?.opacity, expected.wash?.opacity);
    }
  }
});

test("new cut and zoom recipes have deliberate visible endpoints", () => {
  for (const type of ["pushCut", "zoomInOut", "dreamyZoom"]) {
    const doc = fixture();
    doc.layers[0].transitionIn = { type, durationFrames: 30 };
    const layer = compileNativeScene(doc).layers[0];
    assert.equal(layer.states[0].opacity, 0, type);
    assert.equal(layer.states.at(-1).opacity, 1, type);
    assert.equal(layer.states.at(-1).scale, 1, type);
    doc.layers[0].transitionIn = undefined;
    doc.layers[0].transitionOut = { type, durationFrames: 30 };
    const out = compileNativeScene(doc).layers[0];
    assert.equal(out.states[0].opacity, 1, type);
    assert.equal(out.states.at(-1).opacity, 0, type);
  }
});

test("native transition parameters fail preflight outside bounded blur", () => {
  const doc = fixture();
  doc.layers[0].transitionIn = { type: "zoomBlur", amount: 49, durationFrames: 10 };
  assert.equal(getNativeRenderSupport(doc).ok, false);
  doc.layers[0].transitionIn = { type: "zoomBlur", intensity: 49, durationFrames: 10 };
  assert.equal(getNativeRenderSupport(doc).ok, false);
  doc.layers[0].transitionIn = { type: "zoomBlur", amount: 48, durationFrames: 10 };
  assert.equal(getNativeRenderSupport(doc).ok, true);
});

test("native video uses composition time, additive source offset and stable stacking", () => {
  const doc = fixture();
  doc.assets.source = { type: "video", src: "/tmp/source.mp4", trimStartFrames: 7 };
  const video = { type: "video", id: "pip", asset: "source", startFrame: 3, durationFrames: 20,
    offsetFrames: 4, playbackRate: 1.5, fit: "contain", size: { width: 120, height: 80 }, z: -1,
    keyframes: { x: [{ frame: 0, value: 10 }, { frame: 19, value: 50 }] } };
  doc.layers.push(video);
  const scene = compileNativeScene(doc);
  assert.deepEqual(scene.layers[0].content, { kind: "video", path: "/tmp/source.mp4", fit: "contain",
    fps: 30, offset_frames: 11, playback_rate: 1.5 });
  doc.exports[0].fps = 24;
  assert.equal(compileNativeScene(doc).layers[0].content.fps, 24);
  delete doc.exports[0].fps;
  assert.equal(scene.layers[0].states.length, 20);
  for (const patch of [{ playbackRate: -1 }, { fit: "unknown" }, { crop: {} }]) {
    doc.layers[1] = { ...video, ...patch };
    assert.equal(getNativeRenderSupport(doc).ok, false);
  }
  doc.layers[1] = video;
  for (const patch of [{ loop: true }, { trimEndFrames: 4 }, { src: "https://example.org/a" }]) {
    doc.assets.source = { type: "video", src: "/tmp/source.mp4", ...patch };
    assert.equal(getNativeRenderSupport(doc).ok, false);
  }
});

test("auto avoids concatenating simultaneous clips and only opts into configured native rendering", async () => {
  const { selectRenderBackend } = await import("../dist/index.js");
  const doc = fixture();
  doc.assets.v = { type: "video", src: "/tmp/v.mp4" };
  const layer = { type: "video", id: "v", asset: "v", startFrame: 0, durationFrames: 30, size: { width: 320, height: 180 } };
  doc.layers = [layer];
  assert.equal(selectRenderBackend(doc, "auto", true).renderMode, "ffmpeg-direct");
  doc.layers.push({ ...layer, id: "pip", size: { width: 60, height: 40 } });
  assert.equal(selectRenderBackend(doc, "auto").renderMode, "browser-overlay");
  assert.equal(selectRenderBackend(doc, "auto", true).renderMode, "native");
  assert.equal(selectRenderBackend(doc, "browser-overlay", true).renderMode, "browser-overlay");
  assert.match(selectRenderBackend(doc, "auto").reason, /KAVIO_NATIVE_BINARY/);
  doc.layers[1].fit = "none";
  assert.equal(selectRenderBackend(doc, "auto", true).renderMode, "native");
  doc.layers[1].effects = [{ type: "blur", radius: 64 }];
  const fallback = selectRenderBackend(doc, "auto", true);
  assert.equal(fallback.renderMode, "browser-overlay");
  assert.match(fallback.reason, /FFmpeg-direct.*Native rendering is unavailable at layers/);
});

test("caption samples track layer-local cues, UTF-8 word clusters and gaps", () => {
  const doc = fixture();
  const caption = { id: "c", type: "caption", startFrame: 3, durationFrames: 20,
    size: { width: 280, height: 50 }, position: { x: 20, y: 20 },
    style: { fontFamily: "Inter", color: "#fff", highlight: { mode: "word", color: "#f00" } },
    source: { kind: "inline", cues: [{ startFrame: 1, endFrame: 10, text: "été ici", words: [
      { text: "été", startFrame: 1, endFrame: 5 }, { text: "ici", startFrame: 5, endFrame: 10 }
    ] }] } };
  doc.layers = [caption];
  assert.ok(validateComposition(doc).ok, JSON.stringify(validateComposition(doc)));
  const samples = compileNativeScene(doc).layers[0].content.captions;
  assert.deepEqual(samples.map(s => [s.frame, s.text, s.highlights]), [
    [3, "", []], [4, "été ici", [[0, 5]]], [8, "été ici", [[6, 9]]], [13, "", []]
  ]);
  assert.deepEqual(samples[1].color, [255, 0, 0, 255]);
  caption.style.highlight.scale = 1.2;
  assert.equal(getNativeRenderSupport(doc).ok, true);
  assert.equal(compileNativeScene(doc).layers[0].content.captions[1].scale, 1.2);
  caption.style.highlight.scale = 4.1;
  assert.equal(getNativeRenderSupport(doc).ok, false);
});

test("sparse caption plans match every-frame core sampling across gaps, overlaps and clipped ends", () => {
  for (const mode of ["line","word","none",undefined]) {
    const doc = fixture();
    const layer = { type:"caption", id:"c", startFrame:4, durationFrames:22,
      position:{x:1,y:1},size:{width:300,height:60},style:{fontFamily:"Inter",highlight:{mode,color:"#fa0"}},
      source:{kind:"inline",cues:[
        {startFrame:0,endFrame:6,text:"one two",words:[{text:"one",startFrame:0,endFrame:3},{text:"two",startFrame:3,endFrame:6}]},
        {startFrame:5,endFrame:8,text:"different"},
        {startFrame:12,endFrame:22,text:"again"}
      ]} };
    if(mode===undefined) delete layer.style.highlight;
    doc.layers = [layer];
    const sparse = compileNativeScene(doc).layers[0];
    layer.keyframes = { x:[{frame:0,value:1},{frame:21,value:1}] };
    const dense = compileNativeScene(doc).layers[0];
    assert.deepEqual(sparse, dense);
    assert.ok(sparse.content.captions.every(s => s.frame < sparse.end));
  }
});

test("video track transitions use core overlap paint without shifting trimmed or reversed clocks",()=>{
  const doc=fixture();
  doc.assets={a:{type:"video",src:"/a.mp4",trimStartFrames:3},b:{type:"video",src:"/b.mp4",trimStartFrames:7}};
  doc.layers=["a","b"].map((id,i)=>({
    id,type:"video",asset:id,startFrame:i*10,durationFrames:20,size:{width:320,height:180},
    offsetFrames:2,...(i?{reverse:true}:{playbackRate:0.5})
  }));
  const bare=compileNativeScene(doc);
  const clips=doc.layers.map(({id,startFrame,durationFrames})=>({id:id+"-clip",layerId:id,startFrame,durationFrames}));
  doc.tracks=[{id:"main",clips}];
  for (const type of transitionTypes) {
    clips[1].transitionFromPrevious={presentation:{type},timing:{type:"tween",durationFrames:10,easing:"linear"}};
    const valid=validateComposition(doc);
    assert.ok(valid.ok,JSON.stringify(valid.errors));
    const {layers}=compileNativeScene(doc);
    for(const [i,l] of layers.entries()){
      assert.deepEqual(l.content,bare.layers[i].content);
      assert.equal(l.start,i*10);
      assert.equal(l.end,i*10+20);
    }
    for(let frame=10;frame<20;frame++){
      const [overlap]=evaluateTransitionSeries(doc,frame);
      for(const [i,clip] of [overlap.previous,overlap.next].entries()){
        const state=layers[i].states.findLast(s=>s.frame<=frame);
        assert.equal(clip.localFrame,frame-layers[i].start);
        assert.equal(state.opacity,clip.layer.opacity);
        assert.equal(state.x,clip.layer.position.x);
        assert.equal(state.y,clip.layer.position.y);
        assert.equal(state.scale,clip.layer.scale);
        for(const key of ["reveal","revealShape","revealPattern","transform"])
          assert.deepEqual(state.effects?.[key],clip.layer[key],type+" frame "+frame);
      }
    }
  }
  clips[1].transitionFromPrevious.timing.durationFrames=11;
  assert.equal(getNativeRenderSupport(doc).ok,false);
  clips[1].transitionFromPrevious.timing.durationFrames=10;
  clips[1].startFrame=9;
  assert.equal(getNativeRenderSupport(doc).ok,false);
});
