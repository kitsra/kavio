import assert from "node:assert/strict";
import test from "node:test";
import { createCatalog } from "../dist/catalog.js";
import { planRender, renderHandler } from "../dist/handlers.js";
import { createFakeFfmpegRunner } from "../../render/dist/index.js";

const document = {
  version: "0.1", composition: { width: 320, height: 180, fps: 30, durationFrames: 30, background: "#102030" }, assets: {},
  layers: [{ id: "rect", type: "shape", shape: "rect", fill: "#ff0000", startFrame: 0, durationFrames: 30, size: { width: 320, height: 180 } }],
  exports: [{ name: "test", format: "mp4", width: 320, height: 180 }]
};

test("native render planning exposes raw RGB input without launching binaries", () => {
  const result = planRender({ document, renderMode: "native" });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(result.data.jobs[0].ffmpegArgs.includes("rawvideo"));
  assert.ok(result.data.jobs[0].ffmpegArgs.includes("rgb24"));
  assert.ok(!result.data.jobs[0].ffmpegArgs.includes("overlay-%05d.png"));
});

test("MCP tools expose the same renderer choices", () => {
  for (const name of ["render", "plan_render"]) {
    assert.deepEqual(createCatalog().tools.find(t => t.name === name).inputSchema.properties.renderMode.enum, ["auto", "browser-overlay", "ffmpeg-direct", "native"]);
  }
});

test("MCP rejects unknown render modes before any work", async () => {
  const result = await renderHandler({ document, renderMode: "typo" });
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].path, "renderMode");
  assert.equal(result.errors[0].code, "MCP_INPUT_INVALID");
});

test("unsupported native content fails before the render runner executes", async () => {
  const doc = structuredClone(document); delete doc.layers[0].size;
  const runner = createFakeFfmpegRunner();
  const result = await renderHandler({ document: doc, renderMode: "native" }, { ffmpegRunner: runner });
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, "ASSET_UNSUPPORTED");
  assert.equal(runner.calls.length, 0);
});

test("native planning and execution enforce the same cumulative surface budget", async () => {
  const doc = structuredClone(document);
  doc.layers = Array.from({ length: 9 }, (_, i) => ({
    ...document.layers[0], id: "rect" + i, size: { width: 3840, height: 2160 }
  }));
  const input = { document: doc, renderMode: "native" };
  const runner = createFakeFfmpegRunner();
  for (const result of [planRender(input), await renderHandler(input, { ffmpegRunner: runner })]) {
    assert.equal(result.ok, false);
    assert.match(result.errors[0].message, /surfaces exceed 256 MiB/);
  }
  assert.equal(runner.calls.length, 0);
  doc.layers.pop();
  assert.equal(planRender(input).ok, true);
});

test("encoder is checked in both MCP entry points and explicitly selected for HEVC", async () => {
  for (const result of [planRender({ document, encoder: "other" }), await renderHandler({ document, encoder: "other" })]) {
    assert.equal(result.errors[0].path, "encoder");
  }
  const doc = structuredClone(document);
  doc.exports[0].codec = "hevc";
  const plan = planRender({ document: doc, encoder: "videotoolbox", renderMode: "native" });
  if (process.platform !== "darwin") return assert.equal(plan.ok, false);
  assert.ok(plan.ok, JSON.stringify(plan));
  assert.ok(plan.data.jobs[0].ffmpegArgs.includes("hevc_videotoolbox"));
});

test("explicit VideoToolbox decode fails closed for graphics-only plans", async () => {
  const request = { document, renderMode: "native", decoder: "videotoolbox" };
  for (const result of [planRender(request), await renderHandler(request)]) {
    assert.equal(result.ok, false);
    assert.equal(result.errors[0].path, "decoder");
  }
});

test("proxy tool refuses paths outside renders and remote sources", async () => {
  const tool = createCatalog().tools.find(t => t.name === "create_video_proxy");
  for (const input of [{ source: "/tmp/local.mp4", filename: "../escape.mp4" }, { source: "https://example.org/a", filename: "proxy.mp4" }]) {
    const result = await tool.handler(input);
    assert.equal(result.ok, false);
    assert.equal(result.errors[0].code, "MCP_INPUT_INVALID");
  }
});

test("strict and preferred Metal policies survive planning and reject mismatched modes", async () => {
  for (const compositor of ["cpu", "prefer-metal", ...(process.platform === "darwin" ? ["metal"] : [])]) {
    const plan = planRender({ document, renderMode: "native", compositor });
    assert.ok(plan.ok, JSON.stringify(plan));
    assert.equal(plan.data.jobs[0].compositor, compositor);
  }
  for (const request of [{ document, compositor: "metal" }, { document, renderMode: "native", compositor: "gpu" }]) {
    for (const result of [planRender(request), await renderHandler(request)]) {
      assert.equal(result.ok, false);
      assert.equal(result.errors[0].path, "compositor");
    }
  }
  const layers = Array.from({ length: 33 }, (_, i) => ({ ...document.layers[0], id: "box" + i }));
  const request = { document: { ...document, layers }, renderMode: "native", compositor: "metal" };
  const runner = createFakeFfmpegRunner();
  for (const result of [planRender(request), await renderHandler(request, { ffmpegRunner: runner })]) {
    assert.equal(result.ok, false);
    assert.equal(result.errors[0].path, "compositor");
  }
  assert.equal(runner.calls.length, 0);
});

test("software prefetch requires forward video and reserves its extra surface in planning and execution", async () => {
  for (const name of ["render", "plan_render"]) {
    assert.ok(createCatalog().tools.find(t => t.name === name).inputSchema.properties.decoder.enum.includes("software-prefetch"));
  }
  const doc = structuredClone(document);
  const input = { document: doc, renderMode: "native", decoder: "software-prefetch" };
  assert.equal(planRender(input).errors[0].path, "decoder");
  doc.assets.clip = { type: "video", src: "/tmp/kavio-prefetch-local.mp4" };
  const layer = { type: "video", asset: "clip", startFrame: 0, durationFrames: 30, size: { width: 3840, height: 2160 }, fit: "fill" };
  doc.layers = [{ ...layer, id: "clip", reverse: true }];
  assert.match(planRender(input).errors[0].message, /forward video/);
  doc.layers = Array.from({ length: 5 }, (_, i) => ({ ...layer, id: "clip" + i }));
  const runner = createFakeFfmpegRunner();
  for (const result of [planRender(input), await renderHandler(input, { ffmpegRunner: runner })]) {
    assert.equal(result.errors[0].path, "decoder");
    assert.match(result.errors[0].message, /256 MiB/);
  }
  assert.equal(runner.calls.length, 0);
  doc.layers.pop();
  assert.equal(planRender(input).ok, true);
});

test("MCP execution follows the direct plan by default and reports the selected backend", async t => {
  const {rm} = await import("node:fs/promises");
  const outDir = "mcp-selection-" + process.pid + "-" + Date.now();
  t.after(() => rm("renders/" + outDir, {recursive:true,force:true}));
  const plan = planRender({document});
  assert.equal(plan.data.jobs[0].renderMode,"ffmpeg-direct");
  const result = await renderHandler({document,outDir}, {ffmpegRunner:createFakeFfmpegRunner()});
  assert.ok(result.ok, JSON.stringify(result.errors));
  const output = result.data.outputs[0];
  assert.equal(output.timings.backendReason,plan.data.jobs[0].reason);
  assert.equal(output.renderMode,plan.data.jobs[0].renderMode);
  assert.equal(output.timings.requestedRenderMode,"auto");
  assert.equal(output.timings.browserLaunches ?? 0,0);
});

test("auto planning respects a required decoder on a direct-eligible clip", () => {
  const doc = {...document,assets:{v:{type:"video",src:"/tmp/clip.mp4"}},
    layers:[{id:"v",type:"video",asset:"v",size:{width:320,height:180},startFrame:0,durationFrames:30}]};
  assert.equal(planRender({document:doc}).data.jobs[0].renderMode,"ffmpeg-direct");
  const input = {document:doc, decoder:"software-prefetch"};
  const result = planRender(input);
  assert.ok(result.ok,JSON.stringify(result.errors));
  assert.equal(result.data.jobs[0].renderMode,"native");
  assert.match(result.data.jobs[0].reason,/software-prefetch/);
  assert.equal(planRender({...input,renderMode:"ffmpeg-direct"}).errors[0].path,"decoder");
});

test("MCP admits buffered hardware reverse with subject crop on macOS and refuses explicit zero-copy", async t => {
  const prior=process.env.KAVIO_ZERO_COPY;
  t.after(()=>{
    if (prior===undefined) delete process.env.KAVIO_ZERO_COPY;
    else process.env.KAVIO_ZERO_COPY=prior;
  });
  delete process.env.KAVIO_ZERO_COPY;
  const doc = structuredClone(document);
  doc.assets.clip = {type:"video",src:"/tmp/kavio-crop-preflight.mp4"};
  doc.layers = [{id:"base",type:"video",asset:"clip",startFrame:0,durationFrames:30,
    fit:"cover",crop:{mode:"subject",x:0.25,y:0.5},size:{width:320,height:180}}];
  const request = {document:doc,renderMode:"native",decoder:"videotoolbox"};
  const plan=planRender(request);
  if (process.platform==="darwin") assert.ok(plan.ok,JSON.stringify(plan.errors));
  else assert.match(plan.errors[0].message,/macOS/);
  const runner = createFakeFfmpegRunner();
  doc.layers[0].reverse=true;
  const buffered=planRender(request);
  if (process.platform==="darwin") assert.ok(buffered.ok,JSON.stringify(buffered.errors));
  else assert.match(buffered.errors[0].message,/macOS/);
  process.env.KAVIO_ZERO_COPY="1";
  for (const result of [planRender(request),await renderHandler(request,{ffmpegRunner:runner})]) {
    assert.equal(result.ok,false);
    assert.equal(result.errors[0].path,"decoder");
    assert.match(result.errors[0].message,/reverse.*zero-copy/i);
  }
  assert.equal(runner.calls.length,0);
  delete process.env.KAVIO_ZERO_COPY;
  delete doc.layers[0].reverse;
  assert.equal(planRender({...request,decoder:"software-prefetch"}).ok,true);
});

test("proxy ladder destinations are exclusive and confined to a simple directory under renders",async()=>{
  const tool = createCatalog().tools.find(t=>t.name==="create_video_proxy");
  assert.equal(tool.inputSchema.properties.maxEdges.maxItems,6);
  for (const options of [{directory:"../bad"},{directory:"nested/path"},{directory:"safe",filename:"out.mp4"},
      {directory:"safe",maxEdge:640},{maxEdges:[640],filename:"out.mp4"},{directory:"safe",maxEdges:["640"]}]) {
    const result = await tool.handler({source:"/tmp/clip.mov",...options});
    assert.equal(result.ok,false);
    assert.equal(result.errors[0].code,"MCP_INPUT_INVALID");
  }
});

test("long-form native deadline is shared by planning and rendering without wrapping unsafe timer values",async()=>{
  for (const nativeTimeoutMs of [0,-1,1.5,"1000",2147483648]) {
    const input={document,renderMode:"native",nativeTimeoutMs};
    for (const result of [planRender(input),await renderHandler(input)]) {
      assert.equal(result.errors[0].path,"nativeTimeoutMs");
    }
  }
  for(const nativeTimeoutMs of [undefined,900000]){
    const result=planRender({document,renderMode:"native",nativeTimeoutMs});
    assert.equal(result.data.jobs[0].nativeTimeoutMs,nativeTimeoutMs??120000);
  }
  assert.equal(planRender({document,renderMode:"browser-overlay",nativeTimeoutMs:1000}).ok,false);
});

test("MCP creates an adaptive proxy manifest and will not replace a prior directory", async t=>{
  const {execFileSync}=await import("node:child_process");
  const {mkdtemp,readFile,rm}=await import("node:fs/promises");
  const {join,resolve}=await import("node:path");
  const {tmpdir}=await import("node:os");
  const root=await mkdtemp(join(tmpdir(),"kavio-mcp-variants-"));
  const directory="ladder-"+process.pid+"-"+Date.now();
  t.after(()=>rm(root,{recursive:true,force:true}));
  const source=join(root,"master.mp4");
  execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc2=s=160x90:r=24:d=0.25","-c:v","libx264",source]);
  const tool=createCatalog().tools.find(t=>t.name==="create_video_proxy");
  assert.deepEqual(tool.inputSchema.properties.format.enum, ["mp4","webm"]);
  for (const bad of [{inputColor:"unknown",directory}, {format:"mov",directory}, {filename:"../copy.webm"}, {filename:"copy.webm",format:"mp4"}]) {
    const rejected = await tool.handler({source,...bad});
    assert.equal(rejected.errors[0].code, "MCP_INPUT_INVALID");
  }
  const proxy = await tool.handler({source, filename:directory+".webm", maxEdge:80});
  assert.ok(proxy.ok, JSON.stringify(proxy));
  t.after(() => rm(proxy.data.output, {force:true}));
  const probe = execFileSync("ffprobe", ["-v","error","-select_streams","v:0","-show_entries",
    "stream=codec_name,width","-of","csv=p=0",proxy.data.output], {encoding:"utf8"});
  assert.equal(probe.trim(),"vp8,80");
  const ladder = await tool.handler({source,directory:directory+"-webm",format:"webm",inputColor:"srgb-bt601",maxEdges:[80,160]});
  assert.ok(ladder.ok, JSON.stringify(ladder));
  t.after(() => rm(ladder.data.output, {recursive:true,force:true}));
  assert.deepEqual(ladder.data.variants.map(item => item.src), ["proxy-80.webm","proxy-160.webm"]);
  const request={source,directory,maxEdges:[80,160]};
  const result=await tool.handler(request);
  assert.ok(result.ok,JSON.stringify(result));
  assert.equal(result.data.output,resolve("renders",directory));
  t.after(()=>rm(result.data.output,{recursive:true,force:true}));
  const contents=await readFile(result.data.manifest,"utf8");
  assert.deepEqual(JSON.parse(contents).map(item=>item.width),[80,160]);
  assert.equal((await tool.handler(request)).ok,false);
  assert.equal(await readFile(result.data.manifest,"utf8"),contents);
});

test("PNG planning distinguishes direct capture, video assembly and native frame windows", () => {
  const doc = structuredClone(document);
  doc.exports = [{ ...doc.exports[0], format: "png", frame: 17 }];
  const plan = renderMode => {
    const result = planRender({ document: doc, renderMode });
    assert.ok(result.ok, JSON.stringify(result));
    return result.data.jobs[0];
  };
  assert.deepEqual(plan("browser-overlay").ffmpegArgs, []);
  const still = plan("native");
  assert.deepEqual(still.frameWindow, [17, 18]);
  assert.ok(still.ffmpegArgs.includes("rawvideo"));
  doc.assets.movie = { type: "video", src: "/tmp/movie.mp4" };
  doc.layers.unshift({ ...doc.layers[0], id: "footage", type: "video", asset: "movie" });
  delete doc.layers[0].shape;
  delete doc.layers[0].fill;
  const overlay = plan("browser-overlay");
  assert.ok(overlay.ffmpegArgs.includes("image2pipe"));
  assert.match(overlay.ffmpegArgs.join(" "), /trim=start_frame=17:end_frame=18/);
  doc.exports[0].format = "png-sequence";
  delete doc.exports[0].frame;
  const strip = plan("native");
  assert.equal(strip.frameWindow, undefined);
  assert.equal(strip.ffmpegArgs.at(-1), strip.outputName.replace(/\.zip$/i, "") + "/frame-%05d.png");
});

test("inspection reports per-export backend eligibility after applying each preset", async () => {
  const { inspectComposition } = await import("../dist/handlers.js");
  const { inspectRenderBackends } = await import("../../render/dist/index.js");
  const doc = structuredClone(document);
  doc.exports.push({ name:"still", format:"png", width:160, height:90 },
    { name:"alpha", format:"png", width:160, height:90, background:"transparent" });
  const result = inspectComposition({ document:doc });
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.data.renderBackends, inspectRenderBackends(doc, {nativeConfigured:Boolean(process.env.KAVIO_NATIVE_BINARY)}));
  const { presets } = inspectRenderBackends(doc, {nativeConfigured:true});
  assert.equal(presets[1].width,160);
  assert.equal(presets[1].automatic.renderMode,"native");
  assert.equal(presets[2].automatic.renderMode,"browser-overlay");
  assert.equal(presets[2].native.ok,false);
  assert.equal(doc.composition.width,320);
});

test("native checkpoint planning and execution share limits and reuse the output cache",async t=>{
  const {existsSync}=await import("node:fs");
  const {rm,mkdtemp,mkdir}=await import("node:fs/promises");
  const {basename}=await import("node:path");
  const input={document,renderMode:"native",nativeCheckpoints:true};
  const plan=planRender(input);
  assert.ok(plan.ok,JSON.stringify(plan));
  assert.equal(plan.data.jobs[0].nativeCheckpoints,true);
  for (const invalid of [{compositor:"metal"},{decoder:"videotoolbox"},{hybridStatic:true},{renderMode:"auto"},{nativeCheckpoints:"yes"}]) {
    const rejected=planRender({...input,...invalid});
    assert.equal(rejected.ok,false);
    assert.equal(rejected.errors[0].path,invalid.decoder ? "decoder" : "nativeCheckpoints");
  }
  if(!existsSync(process.env.KAVIO_NATIVE_BINARY ?? new URL("../../../native/target/release/kavio-native",import.meta.url))) return t.skip("Build Rust first");
  await mkdir("renders",{recursive:true});
  const dir=await mkdtemp("renders/native-ranges-");
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for (const expected of [0,1]) {
    const result=await renderHandler({...input,outDir:basename(dir)});
    assert.ok(result.ok,JSON.stringify(result.errors));
    assert.equal(result.data.outputs[0].native.checkpoints.hits,expected);
    assert.equal(result.data.outputs[0].native.checkpoints.misses,1-expected);
  }
});

test("MCP plans interleaved graphics in frame-major order and avoids direct overlay flattening",()=>{
  const doc=structuredClone(document);
  doc.assets.v={type:"video",src:"/tmp/film.mp4"};
  doc.layers.push({type:"video",id:"film",asset:"v",fit:"fill",startFrame:0,durationFrames:30,size:{width:320,height:180}},
    {...doc.layers[0],id:"title",size:{width:40,height:30}});
  const plan=planRender({document:doc,renderMode:"browser-overlay"});
  assert.ok(plan.ok,JSON.stringify(plan.errors));
  const job=plan.data.jobs[0];
  assert.deepEqual(job.browserPlanes,[{beforeVideo:0,layerIds:["rect"]},{beforeVideo:1,layerIds:["title"]}]);
  assert.ok(job.ffmpegArgs.includes("image2pipe"));
  assert.match(job.ffmpegArgs.join(" "),/split=2/);
});

test("native planning shares fragment animation eligibility and limits with the renderer",()=>{
  function plan(textMotion) {
    const layer={id:"title",type:"text",text:"Title card",startFrame:0,durationFrames:30,
      style:{fontFamily:"Inter",fontSize:24,color:"#fff"},size:{width:320,height:180},textMotion};
    return planRender({document:{...document,layers:[layer]},renderMode:"native"});
  }
  for(const type of ["cascade","trackingIn","highlightSweep"]) {
    const result=plan({type,split:"word",durationFrames:8,origin:"center"});
    assert.ok(result.ok,JSON.stringify(result));
    assert.equal(result.data.jobs[0].renderMode,"native");
  }
  for(const [motion,reason] of [[{type:"trackingIn",amount:20000},/16,384 pixels/],
    [{type:"highlightSweep",color:"red"},/hex color/]]) {
    const result=plan(motion);
    assert.equal(result.ok,false);
    assert.match(result.errors[0].message,reason);
  }
});

test("MCP renders image masks natively and captures only browser-only artwork",()=>{
  const doc=structuredClone(document);
  doc.assets.matte={type:"image",src:"/matte.png"};
  doc.layers[0].mask={invert:true,source:{kind:"asset",asset:"matte",mode:"luminance"}};
  const request={document:doc,renderMode:"native"};
  const cpu=planRender({...request,compositor:"cpu",hybridStatic:true});
  assert.ok(cpu.ok,JSON.stringify(cpu.errors));
  assert.deepEqual(cpu.data.jobs[0].browserLayers,[]);
  if(process.platform==="darwin") {
    const strict=planRender({...request,compositor:"metal"});
    assert.ok(strict.ok,JSON.stringify(strict.errors));
    const native=planRender({...request,compositor:"metal",hybridStatic:true});
    assert.deepEqual(native.data.jobs[0].browserLayers,[]);
    doc.layers[0].fill="red";
    const hybrid=planRender({...request,compositor:"metal",hybridStatic:true});
    assert.ok(hybrid.ok,JSON.stringify(hybrid.errors));
    assert.deepEqual(hybrid.data.jobs[0].browserLayers,["rect"]);
  }
});

test("forced shared loops plan a video copy and reject ineligible transport before rendering",{
  skip:process.platform!=="darwin"
},t=>{
  const previous=process.env.KAVIO_ZERO_COPY;
  t.after(()=>{if(previous===undefined)delete process.env.KAVIO_ZERO_COPY;else process.env.KAVIO_ZERO_COPY=previous;});
  process.env.KAVIO_ZERO_COPY="1";
  const doc=structuredClone(document);
  doc.assets.clip={type:"video",src:"/tmp/source.mp4",loop:true,trimEndFrames:10};
  doc.layers=[{id:"picture",type:"video",asset:"clip",startFrame:0,durationFrames:30,size:{width:320,height:180}}];
  const options={document:doc,renderMode:"native",compositor:"metal",encoder:"videotoolbox",decoder:"videotoolbox"};
  const result=planRender(options);
  assert.ok(result.ok,JSON.stringify(result.errors));
  const job=result.data.jobs[0];
  assert.equal(job.zeroCopyVideoRequired,true);
  assert.equal(job.ffmpegArgs[job.ffmpegArgs.indexOf("-c:v")+1],"copy");
  assert.ok(!job.ffmpegArgs.includes("rawvideo"));
  for (const patch of [{encoder:"software"},{compositor:"cpu"}]) {
    const bad=planRender({...options,...patch});
    assert.equal(bad.ok,false);
    assert.match(bad.errors[0].message,/zero-copy/i);
  }
  doc.assets.clip.trimEndFrames=121;
  assert.match(planRender(options).errors[0].message,/120/);
});
