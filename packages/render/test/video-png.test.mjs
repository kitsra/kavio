import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {existsSync} from "node:fs";
import {mkdtemp,readFile,readdir,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath} from "node:url";
import {compileNativeScene,renderComposition,streamNativeFrames} from "../dist/index.js";

const ffmpeg = args=>execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg",["-nostdin","-v","error",...args]);
const nativeBinary=process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url));
const pixels = file=>ffmpeg(["-i",file,"-pix_fmt","rgb24","-f","rawvideo","-"]);
const frameBytes = 96*64*3;
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),"kavio-video-png-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const src=join(dir,"input.mp4");
  ffmpeg(["-f","lavfi","-i","nullsrc=s=96x64:r=30,geq=lum='30+24*N':cb=128:cr=128",
    "-frames:v","8","-c:v","libx264","-bf","0","-crf","0",src]);
  const doc={version:"0.1",composition:{width:96,height:64,fps:30,durationFrames:5,background:"#000000"},
    assets:{input:{type:"video",src,trimStartFrames:1}},
    layers:[{id:"film",type:"video",asset:"input",fit:"fill",startFrame:0,durationFrames:5,position:{x:0,y:0},size:{width:96,height:64}},
      {id:"box",type:"shape",shape:"rect",fill:"#ff0000",startFrame:2,durationFrames:2,position:{x:4,y:4},size:{width:30,height:30}}],
    exports:[{name:"poster",format:"png",width:96,height:64,frame:3},{name:"strip",format:"png-sequence",width:96,height:64}]};
  return {dir,doc};
}

for (const mode of ["browser-overlay","cpu","metal"]) {
  test(mode+" still and sequence retain video samples, graphics, timing and ordered hashes",async t=>{
    if (mode!=="browser-overlay" && !existsSync(nativeBinary)) return t.skip("Build Rust first");
    if (mode==="metal" && process.platform!=="darwin") return t.skip("Metal needs macOS");
    const {dir,doc}=await fixture(t);
    const options={outDir:dir,...(mode==="browser-overlay"?{renderMode:mode}:{renderMode:"native",compositor:mode,nativeBinary})};
    const still=await renderComposition(doc,{...options,preset:"poster"});
    assert.ok(still.ok,JSON.stringify(still.errors));
    if (mode!=="browser-overlay") {
      assert.deepEqual(still.native.frameWindow,[3,4]);
      assert.equal(still.native.composites,1);
      assert.equal(still.native.compositor,mode);
    }
    const sequence=await renderComposition(doc,{...options,preset:"strip"});
    assert.ok(sequence.ok,JSON.stringify(sequence.errors));
    assert.equal((await readdir(sequence.outputPath)).length,5);
    const digest=createHash("sha256");
    for(let i=0;i<5;i++){
      const path=join(sequence.outputPath,`frame-0000${i}.png`);
      const bytes=pixels(path);
      digest.update(await readFile(path));
      assert.equal(bytes.length,frameBytes);
      const expected=Math.round((30+24*(i+1)-16)*255/219);
      assert.ok(Math.abs(bytes[0]-expected)<5,JSON.stringify({i,expected,actual:bytes[0]}));
      const mark=3*(96*16+16);
      assert.equal(bytes[mark]>235 && bytes[mark+1]<20,i===2||i===3);
      if (i===3) assert.deepEqual(pixels(still.outputPath),bytes);
    }
    assert.equal(sequence.metadata.checksums[0].value,digest.digest("hex"));
    const repeat=await renderComposition(doc,{...options,preset:"strip"});
    assert.equal(repeat.ok,false);
    assert.equal((await readdir(sequence.outputPath)).length,5);
  });
}

test("native frame windows concatenate to a full RGB export and reject invalid bounds",async t=>{
  if (!existsSync(nativeBinary)) return t.skip("Build Rust first");
  const {doc}=await fixture(t);
  const scene=compileNativeScene(doc);
  async function render(frameWindow,compositor){
    const chunks=[];
    await streamNativeFrames({scene,binary:nativeBinary,compositor,frameWindow,onChunk:async chunk=>chunks.push(chunk)});
    return Buffer.concat(chunks);
  }
  for(const compositor of process.platform==="darwin"?["cpu","metal"]:["cpu"]){
    const all=await render(undefined,compositor);
    assert.equal(all.length,5*frameBytes);
    assert.deepEqual(Buffer.concat([await render([0,2],compositor),await render([2,5],compositor)]),all);
  }
  for(const window of [[-1,2],[0,6],[1.5,2],[3,3],[2,1]]) {
    await assert.rejects(render(window,"cpu"),error=>error.path==="frameWindow");
  }
});

test("transparent browser video PNGs retain gaps and partial-frame alpha",async t=>{
  const {dir,doc}=await fixture(t);
  doc.composition.background="transparent";
  const film=doc.layers[0];
  Object.assign(film,{startFrame:1,durationFrames:2,size:{width:48,height:32}});
  doc.layers=[film];
  const options={outDir:dir,renderMode:"browser-overlay"};
  const strip=await renderComposition(doc,{...options,preset:"strip",outputName:"50% complete"});
  assert.ok(strip.ok,JSON.stringify(strip.errors));
  for (let i=0;i<5;i++){
    const file=join(strip.outputPath,`frame-0000${i}.png`);
    const rgba=ffmpeg(["-i",file,"-pix_fmt","rgba","-f","rawvideo","-"]);
    assert.equal(rgba.at(-1),0);
    assert.equal(rgba[3],i===1||i===2?255:0);
  }
  const native=await renderComposition(doc,{...options,preset:"poster",renderMode:"native",nativeBinary});
  assert.equal(native.ok,false);
  assert.match(native.errors[0].message,/transparent|opaque/i);
});

test("automatic PNG routing respects configured native support and required decoder",async t=>{
  const {doc}=await fixture(t);
  const {selectRenderBackend,getDirectRenderSupport}=await import("../dist/index.js");
  assert.equal(getDirectRenderSupport(doc).ok,false);
  assert.equal(selectRenderBackend(doc,"auto",false).renderMode,"browser-overlay");
  assert.equal(selectRenderBackend(doc,"auto",true).renderMode,"native");
  assert.equal(selectRenderBackend(doc,"auto",false,"videotoolbox").renderMode,"native");
  doc.composition.background="transparent";
  assert.equal(selectRenderBackend(doc,"auto",true).renderMode,"browser-overlay");
});

test("failed streamed sequence removes only the directory it created",async t=>{
  const {dir,doc}=await fixture(t);
  const outputName="aborted";
  const ffmpegRunner={ async run() { throw new Error("encoder stopped"); } };
  const failed=await renderComposition(doc,{outDir:dir,outputName,preset:"strip",renderMode:"browser-overlay",ffmpegRunner});
  assert.equal(failed.ok,false);
  assert.match(failed.errors[0].message,/encoder stopped/);
  assert.equal(existsSync(join(dir,outputName)),false);
  assert.ok(existsSync(doc.assets.input.src));
});

test("automatic PNG export keeps user-provided capture logic",async t=>{
  const {FakeBrowserDriver}=await import("../dist/index.js");
  const {dir,doc}=await fixture(t);
  doc.layers.shift();
  const driver=new FakeBrowserDriver();
  const result=await renderComposition(doc,{driver,outDir:dir,preset:"poster",nativeBinary,renderMode:"auto"});
  assert.ok(result.ok,JSON.stringify(result.errors));
  assert.equal(result.timings.renderMode,"browser-overlay");
  assert.deepEqual(driver.renderedFrames,[3]);
});

test("native checkpoints resume, verify cache bytes and invalidate only affected ranges",async t=>{
  if (!existsSync(nativeBinary)) return t.skip("Build Rust first");
  const {streamCheckpointedNativeFrames}=await import("../dist/index.js");
  const {writeFile}=await import("node:fs/promises");
  const {dir,doc}=await fixture(t);
  const scene=compileNativeScene(doc);
  const directory=join(dir,"cache");
  const run=async (target,extra={})=>{
    const chunks=[],segments=[];
    const stats=await streamCheckpointedNativeFrames({scene:target,binary:nativeBinary,directory,
      segmentFrames:2,onChunk:async chunk=>chunks.push(chunk),onSegment:entry=>segments.push(entry),...extra});
    const reference=[];
    await streamNativeFrames({scene:target,binary:nativeBinary,onChunk:async chunk=>reference.push(chunk)});
    assert.deepEqual(Buffer.concat(chunks),Buffer.concat(reference));
    return {stats,segments};
  };
  const controller=new AbortController();
  await assert.rejects(run(scene,{signal:controller.signal,onSegment:()=>controller.abort()}),error=>error.code==="RENDER_CANCELLED");
  assert.equal((await readdir(directory)).length,1);
  const resumed=await run(scene);
  assert.deepEqual(resumed.segments.map(x=>x.reused),[true,false,false]);
  assert.equal((await run(scene)).stats.hits,3);
  const corrupt=join(directory,resumed.segments[0].key+".rgbz");
  const data=await readFile(corrupt);
  data[130]^=255;
  await writeFile(corrupt,data);
  assert.deepEqual((await run(scene)).segments.map(x=>x.reused),[false,true,true]);
  doc.layers[1].fill="#00ff00";
  const revised=compileNativeScene(doc);
  assert.deepEqual((await run(revised)).segments.map(x=>x.reused),[true,false,true]);
  ffmpeg(["-y","-f","lavfi","-i","color=green:s=96x64:r=30","-frames:v","8","-c:v","libx264",doc.assets.input.src]);
  assert.equal((await run(revised)).stats.misses,3);
  await assert.rejects(run(scene,{maxRawBytes:1}),error=>error.path==="maxRawBytes");
});

test("ordered browser planes preserve graphics below and above moving video across still, sequence and MP4",async t=>{
  const {dir,doc}=await fixture(t);
  const [film,box]=doc.layers;
  Object.assign(film,{z:1,size:{width:48,height:64},keyframes:{x:[{frame:0,value:0},{frame:4,value:48}]}});
  const base={...box,id:"base",z:0,fill:"#0000ff",position:{x:0,y:0},size:{width:96,height:64},startFrame:0,durationFrames:5};
  Object.assign(box,{z:2,position:{x:45,y:10},size:{width:14,height:32}});
  doc.layers=[box,film,base];
  doc.exports.push({name:"movie",format:"mp4",width:96,height:64,crf:12});
  const render=async (preset,mode,outputName)=>{
    const result=await renderComposition(doc,{outDir:dir,renderMode:mode,nativeBinary,preset,outputName});
    assert.ok(result.ok,JSON.stringify(result.errors));
    if(mode==="browser-overlay") {
      assert.equal(result.timings.browserLaunches,1);
      assert.deepEqual(result.timings.browserPlanes,[{beforeVideo:0,layerIds:["base"]},{beforeVideo:1,layerIds:["box"]}]);
    }
    return result.outputPath;
  };
  const still=pixels(await render("poster","browser-overlay","picture.png"));
  const sequence=await render("strip","browser-overlay","planes");
  const browser=pixels(await render("movie","browser-overlay","browser.mp4"));
  assert.equal(browser.length,5*frameBytes);
  const native=existsSync(nativeBinary) ? pixels(await render("movie","native","native.mp4")) : undefined;
  for(let frame=0;frame<5;frame++){
    const image=pixels(join(sequence,`frame-0000${frame}.png`));
    const at=(x,y)=>[...image.subarray((96*y+x)*3,(96*y+x)*3+3)];
    const bg=at(frame<2?90:4,55), video=at(12*frame+20,55), top=at(50,20);
    assert.ok(bg[2]>240 && bg[0]<10,JSON.stringify({frame,bg}));
    assert.ok(Math.max(...video)-Math.min(...video)<6 && video[0]>25,JSON.stringify({frame,video}));
    assert.equal(top[0]>230 && top[1]<20,frame===2||frame===3);
    if(frame===3) assert.deepEqual(still,image);
  }
  if(native){
    const mae=browser.reduce((sum,c,i)=>sum+Math.abs(c-native[i]),0)/browser.length;
    assert.ok(mae<4,"browser/native error "+mae);
  }
});

test("transparent interleaved planes preserve video ordinal, empty gaps and changes from opaque to transparent",async t=>{
  const {dir,doc}=await fixture(t);
  const [film,box]=doc.layers;
  doc.composition.background="transparent";
  const first={...film,id:"left",z:1,startFrame:1,durationFrames:3,size:{width:48,height:64}};
  const second={...film,id:"right",z:3,startFrame:2,durationFrames:2,position:{x:48,y:0},size:{width:48,height:64}};
  const bottom={...box,id:"bottom",z:0,startFrame:1,durationFrames:2,size:{width:96,height:64},position:{x:0,y:0},fill:"#0000ff"};
  const middle={...box,id:"middle",z:2,startFrame:1,durationFrames:3,size:{width:96,height:20},position:{x:0,y:10}};
  const front={...box,id:"front",z:4,startFrame:2,durationFrames:1,size:{width:20,height:64},position:{x:60,y:0},fill:"#00ff00"};
  doc.layers=[front,first,bottom,second,middle];
  const result=await renderComposition(doc,{outDir:dir,preset:"strip",renderMode:"browser-overlay"});
  assert.ok(result.ok,JSON.stringify(result.errors));
  const images=Array.from({length:5},(_,i)=>ffmpeg(["-i",join(result.outputPath,`frame-0000${i}.png`),"-pix_fmt","rgba","-f","rawvideo","-"]));
  const pixel=(i,x,y)=>[...images[i].subarray((96*y+x)*4,(96*y+x)*4+4)];
  for(const i of [0,4]) assert.ok(images[i].every((v,k)=>k%4!==3||v===0));
  assert.ok(pixel(1,85,50)[2]>230);
  assert.ok(pixel(2,20,20)[0]>230);
  assert.ok(pixel(2,70,20)[1]>230);
  for(const i of [2,3]){
    const [r,g,b,a]=pixel(i,88,20);
    assert.ok(a===255 && r>25 && Math.max(r,g,b)-Math.min(r,g,b)<5);
  }
  assert.ok(pixel(3,70,20)[1]<200);
});

test("browser plane limits reject excessive interleaving before capture",async t=>{
  const {doc}=await fixture(t);
  const {assembleRenderCommand}=await import("../dist/index.js");
  const [video,shape]=doc.layers;
  doc.layers=Array.from({length:9},(_,i)=>[{...shape,id:"s"+i},{...video,id:"v"+i}]).flat();
  assert.throws(()=>assembleRenderCommand({view:doc,preset:doc.exports[1]}),error=>error.path==="layers"&&/eight graphics/.test(error.message));
});

test("checkpoint replay cancels stalled consumers and validates deadlines before opening media",async t=>{
  if (!existsSync(nativeBinary)) return t.skip("Build Rust first");
  const {streamCheckpointedNativeFrames}=await import("../dist/index.js");
  const {dir,doc}=await fixture(t);
  const scene=compileNativeScene(doc);
  const options={scene,binary:nativeBinary,directory:join(dir,"cache"),onChunk:async()=>{}};
  for(const timeoutMs of [0,NaN,1.5,2147483648]){
    await assert.rejects(streamCheckpointedNativeFrames({...options,timeoutMs}),e=>e.path==="timeoutMs");
    await assert.rejects(streamNativeFrames({...options,timeoutMs}),e=>e.path==="timeoutMs");
  }
  await streamCheckpointedNativeFrames(options);
  const abort=new AbortController();
  const segments=[];
  const stalled={...options,onSegment:s=>segments.push(s),onChunk:()=>new Promise(()=>{})};
  await assert.rejects(streamCheckpointedNativeFrames({...stalled,signal:abort.signal,
    onChunk:()=>{abort.abort();return new Promise(()=>{});}}),e=>e.code==="RENDER_CANCELLED");
  await assert.rejects(streamCheckpointedNativeFrames({...stalled,timeoutMs:500}),e=>e.code==="RENDER_TIMEOUT");
  assert.deepEqual(segments,[]);
  assert.equal((await streamCheckpointedNativeFrames(options)).hits,1);
});

test("native image masks follow video frames and changing matte bytes invalidates only active segments",async t=>{
  if (!existsSync(nativeBinary)) return t.skip("Build Rust first");
  const {streamCheckpointedNativeFrames}=await import("../dist/index.js");
  const {dir,doc}=await fixture(t);
  const matte=join(dir,"matte.png");
  const paint=color=>ffmpeg(["-y","-f","lavfi","-i","color="+color+":s=96x64","-frames:v","1","-pix_fmt","rgba",matte]);
  paint("white");
  doc.assets.matte={type:"image",src:matte};
  doc.layers=doc.layers.slice(0,1);
  Object.assign(doc.layers[0],{startFrame:2,durationFrames:2,mask:{source:{kind:"asset",asset:"matte",mode:"luminance"}}});
  const scene=compileNativeScene(doc);
  const run=async()=>{
    const chunks=[],reuse=[];
    await streamCheckpointedNativeFrames({scene,binary:nativeBinary,directory:join(dir,"matte-cache"),
      segmentFrames:2,onChunk:async chunk=>chunks.push(chunk),onSegment:entry=>reuse.push(entry.reused)});
    return {rgb:Buffer.concat(chunks),reuse};
  };
  const full=await run();
  assert.ok(full.rgb[2*frameBytes]>0 && full.rgb[3*frameBytes]>full.rgb[2*frameBytes]);
  assert.deepEqual((await run()).reuse,[true,true,true]);
  paint("black");
  const clear=await run();
  assert.deepEqual(clear.reuse,[true,false,true]);
  assert.equal(clear.rgb.length,frameBytes*5);
  assert.ok(clear.rgb.every(value=>value===0));
  if(process.platform==="darwin") {
    const result=await renderComposition(doc,{preset:"poster",outDir:dir,renderMode:"native",nativeBinary,compositor:"metal"});
    assert.ok(result.ok,JSON.stringify(result.errors));
    assert.equal(result.native.compositor,"metal");
    assert.ok(pixels(result.outputPath).every(value=>value===0));
  }
});
