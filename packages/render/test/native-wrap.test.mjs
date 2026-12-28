import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {compileNativeScene, getNativeRenderSupport, renderComposition, streamNativeFrames} from "../dist/index.js";

const binary = process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native", import.meta.url));
function fixture(kind, align, text, wrap, width = 300) {
  const cue = {startFrame:0,endFrame:2,text};
  const content = kind === "caption" ? {type:"caption",source:{kind:"inline", cues:[cue]}}
    : {type:"text",text,...(kind==="typeOn" && {textMotion:{type:"typeOn", split:"line", staggerFrames:1}})};
  return {version:"0.1",composition:{width:320,height:128,durationFrames:2,fps:30,background:"#000"},assets:{},
    layers:[{...content,id:"label",startFrame:0,durationFrames:2,position:{x:0,y:0},anchor:"top-left",size:{width,height:128},
      style:{fontFamily:"Inter",fontSize:24,lineHeight:1.3,align,color:"#fff",padding:6,wrap}}],
    exports:[{name:"test",format:"mp4",width:320,height:128,fps:30}]};
}
async function pixels(doc, compositor="cpu") {
  const chunks=[];
  await streamNativeFrames({scene:compileNativeScene(doc),binary,compositor,onChunk:async chunk=>chunks.push(chunk)});
  return Buffer.concat(chunks);
}

test("no-wrap is explicit in the native scene and zero line limit is unrestricted",()=>{
  const doc=fixture("text","right","A",false);
  doc.layers[0].style.maxLines=0;
  assert.equal(compileNativeScene(doc).layers[0].content.wrap,false);
  doc.layers[0].style.maxLines=1;
  assert.equal(compileNativeScene(doc).layers[0].content.max_lines,1);
  delete doc.layers[0].style.maxLines;
  delete doc.layers[0].style.wrap;
  assert.ok(!("wrap" in compileNativeScene(doc).layers[0].content));
});

test("explicit breaks keep padded alignment and no-wrap refuses an overfull line", {skip:!existsSync(binary)},async()=>{
  for (const kind of ["text","caption","typeOn"]) {
    for(const align of ["left","center","right"]) {
      const expected=await pixels(fixture(kind,align,"First line\nTwo",true));
      assert.ok(expected.some(value=>value!==0));
      const actual=await pixels(fixture(kind,align,"First line\nTwo",false));
      assert.ok(expected.equals(actual),kind+" "+align+" should preserve alignment");
    }
    const wide=fixture(kind,"center","First line two",false,114);
    await assert.rejects(pixels(wide),error=>/fit|overflow|exceed|wrap/i.test(error.message ?? JSON.stringify(error)));
    wide.layers[0].style.wrap=true;
    assert.ok((await pixels(wide)).some(value=>value!==0));
  }
});

test("caption breaks are shared with the browser and preserve UTF-8 highlight ranges", () => {
  const doc = fixture("caption", "left", "café  au lait\r\nmore", true);
  const layer = doc.layers[0];
  Object.assign(layer.style, {maxCharsPerLine: 7, maxLines: 2, highlight: {mode: "line", color: "#0f0"}});
  const plan = () => compileNativeScene(doc).layers[0].content;
  assert.equal(plan().max_chars_per_line, 7);
  assert.equal(plan().max_lines, 2);
  assert.equal(plan().captions[0].text, "café au\nlait");
  assert.deepEqual(plan().captions[0].highlights, [[0, Buffer.byteLength("café au\nlait")]]);
  layer.style.highlight.mode = "word";
  Object.assign(layer.source.cues[0], {text:"café noir", words:[
    {text:"café",startFrame:0,endFrame:1}, {text:"noir",startFrame:1,endFrame:2}
  ]});
  assert.deepEqual(plan().captions.map(({text,highlights}) => [text,highlights]),
    [["café noir", [[0,5]]], ["café noir", [[6,10]]]]);
  for (const [field, value] of [["maxCharsPerLine",0], ["maxLines",-1], ["maxLines",1.3]]) {
    const invalid = structuredClone(doc);
    invalid.layers[0].style[field] = value;
    assert.equal(getNativeRenderSupport(invalid).path, "layers.0.style." + field);
  }
});

test("native text clamps automatic wraps and plain captions truncate hard breaks", {skip:!existsSync(binary)}, async () => {
  const caption = fixture("caption","left","First\nSecond",true);
  caption.layers[0].style.maxLines = 1;
  assert.deepEqual(await pixels(caption),await pixels(fixture("caption","left","First",true)));
  const text = fixture("text","left","First second",true,110);
  const all = await pixels(text);
  text.layers[0].style.maxLines = 1;
  const one = await pixels(text);
  if (process.platform === "darwin") assert.ok(one.equals(await pixels(text,"metal")));
  const frameSize = 320*128*3;
  const inkBelow = data => data.subarray(320*3*39,frameSize).some(v => v > 0);
  assert.ok(inkBelow(all));
  assert.ok(!inkBelow(one));
  assert.ok(one.some(v => v > 0));
  assert.deepEqual(one, await pixels(fixture("text","left","First…",true,110)));
});

function timedCaption() {
  const doc = fixture("caption","left","café noir",true);
  doc.assets.face = {type:"font",family:"Inter",src:fileURLToPath(new URL("../../../native/vendor/filmcraft/assets/fonts/Inter-Regular.ttf",import.meta.url))};
  const layer = doc.layers[0];
  layer.source.cues[0].words = [{text:"café",startFrame:0,endFrame:1},{text:"noir",startFrame:1,endFrame:2}];
  Object.assign(layer.style,{maxCharsPerLine:6,maxLines:2,highlight:{mode:"word",color:"#00ff00"}});
  return doc;
}

test("character width moves the second timed word to the next row without shifting its cue", {skip:!existsSync(binary)}, async () => {
  const doc = timedCaption();
  const layer = doc.layers[0];
  const greenRows = (pixels, frame) => {
    const rows = new Set();
    for (let i=0; i<320*128; i++) {
      const offset = (frame*320*128+i)*3;
      if (pixels[offset+1] > pixels[offset]+80) rows.add(Math.floor(i/320));
    }
    assert.ok(rows.size > 3);
    return [...rows];
  };
  const wrapped = await pixels(doc);
  if (process.platform === "darwin") assert.ok(wrapped.equals(await pixels(doc,"metal")));
  assert.ok(Math.max(...greenRows(wrapped,0)) < Math.min(...greenRows(wrapped,1)));
  delete layer.style.maxCharsPerLine;
  const wide = await pixels(doc);
  assert.ok(Math.max(...greenRows(wide,0)) >= Math.min(...greenRows(wide,1)));
});

test("Chromium and native keep the highlighted word on the same caption row", {skip:!existsSync(binary)}, async t => {
  const dir = await mkdtemp(join(tmpdir(),"caption-rows-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const doc = timedCaption();
  for (const frame of [0,1]) {
    doc.exports = [{name:"still",format:"png",width:320,height:128,frame}];
    const centers = [];
    for (const renderMode of ["browser-overlay","native"]) {
      const result = await renderComposition(doc,{renderMode,nativeBinary:binary,outDir:dir,preset:"still",outputName:renderMode+frame+".png"});
      assert.ok(result.ok,JSON.stringify(result.errors));
      const rgb = execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg",["-v","error","-i",result.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-"]);
      const rows = [];
      for (let i=0; i<rgb.length; i+=3) if (rgb[i+1] > rgb[i]+80) rows.push(Math.floor(i/960));
      assert.ok(rows.length > 10,renderMode);
      centers.push(rows.reduce((a,b)=>a+b,0)/rows.length);
    }
    assert.ok(centers.every(y => Math.floor((y-6)/31.2) === frame),JSON.stringify(centers));
    assert.ok(Math.abs(centers[0]-centers[1]) < 3,JSON.stringify(centers));
  }
});
