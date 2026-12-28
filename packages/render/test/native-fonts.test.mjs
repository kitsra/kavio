import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { compileNativeScene, getNativeRenderSupport, renderComposition } from "../dist/index.js";

function documentWithText(asset) {
  return {
    version: "0.1",
    composition: { width: 320, height: 180, fps: 30, durationFrames: 30 },
    assets: { brand: asset },
    layers: [{ id: "title", type: "text", text: "Kavio", startFrame: 0, durationFrames: 30,
      position: { x: 20, y: 20 }, size: { width: 280, height: 80 },
      style: { fontFamily: "Brand Sans", fontWeight: 600, fontStyle: "italic", fontSize: 32, color: "#fff" } }],
    exports: [{ name: "test", format: "mp4", width: 320, height: 180 }]
  };
}

test("native compiler carries an exact local font descriptor", () => {
  const doc = documentWithText({ type: "font", family: "Brand Sans", weight: 600, style: "italic", src: "/tmp/BrandSans-SemiBoldItalic.otf" });
  assert.deepEqual(getNativeRenderSupport(doc), { ok: true });
  const content = compileNativeScene(doc).layers[0].content;
  assert.equal(content.font_path, "/tmp/BrandSans-SemiBoldItalic.otf");
  assert.equal(content.font_weight, 600);
  assert.equal(content.font_italic, true);
});

test("native compiler preserves a declared CSS fallback chain in order", () => {
  const doc = documentWithText({ type: "font", family: "Brand Sans", weight: 600, style: "italic", src: "/tmp/BrandSans-SemiBoldItalic.otf" });
  doc.assets.fallback = { type: "font", family: "Fallback Serif", weight: 600, style: "italic", src: "/tmp/Fallback-SemiBoldItalic.otf" };
  doc.layers[0].style.fontFamily = '"Brand Sans", "Fallback Serif"';
  assert.deepEqual(getNativeRenderSupport(doc), { ok: true });
  const content = compileNativeScene(doc).layers[0].content;
  assert.equal(content.family, "Brand Sans");
  assert.deepEqual(content.font_fallbacks, [{
    family: "Fallback Serif", style: "SemiBold Italic", font_path: "/tmp/Fallback-SemiBoldItalic.otf", font_weight: 600, font_italic: true
  }]);
});

test("native compiler labels explicit local weights and fallbacks from Thin through Black", () => {
  const labels = { 100: "Thin", 200: "ExtraLight", 300: "Light", 400: "Regular", 500: "Medium", 600: "SemiBold", 700: "Bold", 800: "ExtraBold", 900: "Black" };
  for (const [rawWeight, label] of Object.entries(labels)) {
    const weight = Number(rawWeight);
    const doc = documentWithText({ type: "font", family: "Brand Sans", weight, style: "italic", src: `/tmp/Brand-${weight}.otf` });
    doc.assets.fallback = { type: "font", family: "Fallback", weight, style: "italic", src: `/tmp/Fallback-${weight}.otf` };
    doc.layers[0].style.fontFamily = "Brand Sans, Fallback";
    doc.layers[0].style.fontWeight = weight;
    assert.deepEqual(getNativeRenderSupport(doc), { ok: true }, String(weight));
    const content = compileNativeScene(doc).layers[0].content;
    assert.equal(content.style, `${label} Italic`);
    assert.equal(content.font_weight, weight);
    assert.equal(content.font_fallbacks?.[0]?.style, `${label} Italic`);
    assert.equal(content.font_fallbacks?.[0]?.font_weight, weight);
  }
});

test("native compiler rejects non-step weights and does not synthesize unsupported bundled weights", () => {
  for (const weight of [99, 350, 950]) {
    const doc = documentWithText({ type: "font", family: "Brand Sans", weight, style: "normal", src: `/tmp/Brand-${weight}.otf` });
    doc.layers[0].style.fontWeight = weight;
    doc.layers[0].style.fontStyle = "normal";
    const support = getNativeRenderSupport(doc);
    assert.equal(support.ok, false, String(weight));
    assert.match(support.reason, /100-point steps/);
  }
  const doc = documentWithText({});
  doc.assets = {};
  doc.layers[0].style.fontFamily = "Inter";
  doc.layers[0].style.fontWeight = 100;
  assert.equal(getNativeRenderSupport(doc).ok, false);
});

test("native compiler rejects an undeclared member of a CSS fallback chain", () => {
  const doc = documentWithText({ type: "font", family: "Brand Sans", weight: 600, style: "italic", src: "/tmp/BrandSans-SemiBoldItalic.otf" });
  doc.layers[0].style.fontFamily = "Brand Sans, Missing Fallback";
  const support = getNativeRenderSupport(doc);
  assert.equal(support.ok, false);
  assert.equal(support.path, "layers.0.style.fontFamily");
  assert.match(support.reason, /Missing Fallback needs one local asset/);
});

test("native compiler rejects missing, ambiguous, and non-local custom faces", () => {
  const cases = [
    { type: "font", family: "Brand Sans", weight: 400, style: "normal", src: "/tmp/regular.ttf" },
    { type: "font", family: "Brand Sans", weight: 600, style: "italic", src: "https://example.test/brand.otf" },
    { type: "font", family: "Brand Sans", weight: 600, style: "oblique", src: "/tmp/oblique.otf" }
  ];
  for (const asset of cases) {
    const support = getNativeRenderSupport(documentWithText(asset));
    assert.equal(support.ok, false);
    assert.equal(support.path, "layers.0.style.fontFamily");
  }
  const doc = documentWithText({ type: "font", family: "Brand Sans", weight: 600, style: "italic", src: "/tmp/a.otf" });
  doc.assets.second = { type: "font", family: "Brand Sans", weight: 600, style: "italic", src: "/tmp/b.otf" };
  assert.equal(getNativeRenderSupport(doc).ok, false);
});

test("native export loads an explicit local font and rejects a wrong declared face", async t => {
  const root = resolve(new URL("../../../", import.meta.url).pathname);
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
  if (!existsSync(nativeBinary)) return t.skip("native release binary is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-native-font-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(root, "native/vendor/filmcraft/assets/fonts/Inter-Regular.ttf");
  const doc = {
    version: "0.1", composition: { width: 160, height: 80, fps: 30, durationFrames: 1, background: "#000" },
    assets: { inter: { type: "font", family: "Inter", weight: 400, style: "normal", src: source } },
    layers: [{ id: "title", type: "text", text: "Kavio", startFrame: 0, durationFrames: 1, position: { x: 8, y: 8 }, size: { width: 144, height: 64 }, style: { fontFamily: "Inter", fontWeight: 400, fontStyle: "normal", fontSize: 32, color: "#fff" } }],
    exports: [{ name: "test", format: "mp4", width: 160, height: 80 }]
  };
  const result = await renderComposition(doc, { preset: "test", renderMode: "native", nativeBinary, outDir: directory });
  assert.equal(result.ok, true, JSON.stringify(result));
  const decoded = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", result.outputPath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 160 * 80 * 3 + 1024 });
  assert.equal(decoded.status, 0, decoded.stderr.toString());
  assert.ok(decoded.stdout.some(value => value > 200), "local font glyphs must reach the export");
  doc.assets.inter = { ...doc.assets.inter, weight: 700, style: "italic" };
  doc.layers[0].style.fontWeight = 700;
  doc.layers[0].style.fontStyle = "italic";
  const rejected = await renderComposition(doc, { preset: "test", renderMode: "native", nativeBinary, outDir: directory, outputName: "wrong.mp4" });
  assert.equal(rejected.ok, false);
  assert.match(rejected.errors[0]?.message ?? "", /exactly match the declared face/);
});

test("late unsupported caption glyph identifies the layer before any output frame",async t=>{
  const root = resolve(new URL("../../../", import.meta.url).pathname);
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
  if (!existsSync(nativeBinary)) return t.skip("native release binary is unavailable");
  const directory = await mkdtemp(join(tmpdir(),"kavio-native-glyph-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const doc = documentWithText({});
  doc.assets={};
  doc.layers=[{id:"words",type:"caption",startFrame:0,durationFrames:30,
    position:{x:0,y:0},size:{width:320,height:90},
    style:{fontFamily:"Inter",fontSize:24,color:"#fff"},
    source:{kind:"inline",cues:[{startFrame:0,endFrame:15,text:"Valid"},{startFrame:15,endFrame:30,text:"Invalid \u{10ffff}"}]}}];
  const result=await renderComposition(doc,{preset:"test",renderMode:"native",nativeBinary,outDir:directory});
  assert.equal(result.ok,false);
  const [error]=result.errors;
  assert.equal(error.code,"ASSET_UNSUPPORTED",JSON.stringify(error));
  assert.equal(error.path,"layers.0.style.fontFamily");
  assert.match(error.message,/words caption sample \d+: U\+10FFFF/);
  assert.match(error.hint,/local face/);
});

test("declared fallback paints a missing Inter glyph in native text and captions",async t=>{
  const root=resolve(new URL("../../../",import.meta.url).pathname);
  const nativeBinary=process.env.KAVIO_NATIVE_BINARY??join(root,"native/target/release/kavio-native");
  if(!existsSync(nativeBinary)) return t.skip("Build Rust first");
  const directory=await mkdtemp(join(tmpdir(),"kavio-native-stack-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const doc=documentWithText({type:"font",family:"Noto Serif",weight:400,style:"normal",
    src:join(root,"native/vendor/filmcraft/assets/fonts/NotoSerif-Regular.ttf")});
  doc.exports[0].format="png";
  doc.exports[0].frame=15;
  for(const kind of ["text","caption"]){
    const layer={id:"heading",type:kind,startFrame:0,durationFrames:30,position:{x:4,y:4},size:{width:300,height:130},
      style:{fontFamily:"Inter",fontSize:52,color:"#fff"},
      ...(kind==="text"?{text:"Ǆ"}:{source:{kind:"inline",cues:[{startFrame:12,endFrame:30,text:"Ǆ"}]}})};
    doc.layers=[layer];
    const render=async (family,compositor="cpu")=>{
      layer.style.fontFamily=family;
      return renderComposition(doc,{preset:"test",nativeBinary,compositor,renderMode:"native",outDir:directory,outputName:kind+"-"+compositor+".png"});
    };
    const missing=await render("Inter");
    assert.equal(missing.ok,false);
    assert.match(missing.errors[0].message,/U\+01C4/);
    for(const mode of process.platform==="darwin"?["cpu","metal"]:["cpu"]){
      const painted=await render('Inter, "Noto Serif"',mode);
      assert.ok(painted.ok,JSON.stringify(painted.errors));
      const rgb=spawnSync("ffmpeg",["-v","error","-i",painted.outputPath,"-f","rawvideo","-pix_fmt","rgb24","-"]);
      assert.equal(rgb.status,0);
      assert.ok(rgb.stdout.filter(x=>x>200).length>90);
    }
  }
});

test("fallback selects a common face for a base and combining marks in text and timed captions",async t=>{
  const root=resolve(new URL("../../../",import.meta.url).pathname);
  const nativeBinary=process.env.KAVIO_NATIVE_BINARY??join(root,"native/target/release/kavio-native");
  if(!existsSync(nativeBinary)) return t.skip("Build Rust first");
  const directory=await mkdtemp(join(tmpdir(),"kavio-native-clusters-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const doc=documentWithText({type:"font",family:"Noto Serif",weight:400,style:"normal",
    src:join(root,"native/vendor/filmcraft/assets/fonts/NotoSerif-Regular.ttf")});
  doc.exports[0]={...doc.exports[0],format:"png",frame:15};
  // Inter lacks U+0305 in the first cluster and U+01C4 in the second.
  // Choosing each scalar independently switches faces in opposite directions.
  const text="A\u0305Ǆ\u0301";
  for (const kind of ["text","caption"]) {
    const layer={id:"heading",type:kind,startFrame:0,durationFrames:30,position:{x:4,y:4},size:{width:300,height:130},
      style:{fontFamily:"Inter",fontSize:52,color:"#fff"},
      ...(kind==="text"?{text}:{source:{kind:"inline",cues:[{startFrame:12,endFrame:30,text}]}})};
    doc.layers=[layer];
    const render=async (family,compositor,label)=>{
      layer.style.fontFamily=family;
      const result=await renderComposition(doc,{preset:"test",nativeBinary,compositor,renderMode:"native",
        outDir:directory,outputName:kind+"-"+label+"-"+compositor+".png"});
      assert.ok(result.ok,JSON.stringify(result.errors));
      const rgb=spawnSync("ffmpeg",["-v","error","-i",result.outputPath,"-f","rawvideo","-pix_fmt","rgb24","-"]);
      assert.equal(rgb.status,0);
      assert.ok(rgb.stdout.filter(x=>x>200).length>90);
      return rgb.stdout;
    };
    for(const mode of process.platform==="darwin"?["cpu","metal"]:["cpu"]){
      const reference=await render("Noto Serif",mode,"reference");
      const fallback=await render('Inter, "Noto Serif"',mode,"stack");
      assert.ok(reference.equals(fallback),kind+" "+mode+" should use the intact Noto glyphs");
    }
  }
});

test("a cluster without one common face points to the exact caption font stack",async t=>{
  const root=resolve(new URL("../../../",import.meta.url).pathname);
  const nativeBinary=process.env.KAVIO_NATIVE_BINARY??join(root,"native/target/release/kavio-native");
  if(!existsSync(nativeBinary)) return t.skip("Build Rust first");
  const directory=await mkdtemp(join(tmpdir(),"kavio-native-cluster-error-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const doc=documentWithText({type:"font",family:"Noto Serif",weight:400,style:"normal",
    src:join(root,"native/vendor/filmcraft/assets/fonts/NotoSerif-Regular.ttf")});
  doc.layers=[{id:"words",type:"caption",startFrame:0,durationFrames:30,
    position:{x:0,y:0},size:{width:320,height:90},
    style:{fontFamily:'Inter, "Noto Serif"',fontSize:24,color:"#fff"},
    source:{kind:"inline",cues:[{startFrame:0,endFrame:15,text:"Valid"},{startFrame:15,endFrame:30,text:"\u2160\u0305"}]}}];
  const result=await renderComposition(doc,{preset:"test",renderMode:"native",nativeBinary,outDir:directory});
  assert.equal(result.ok,false);
  const [error]=result.errors;
  assert.equal(error.code,"ASSET_UNSUPPORTED",JSON.stringify(error));
  assert.equal(error.path,"layers.0.style.fontFamily");
  assert.match(error.message,/words caption sample \d+; no declared face covers protected cluster beginning U\+2160/);
  assert.match(error.hint,/entire cluster/);
});
