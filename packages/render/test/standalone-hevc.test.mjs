import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { renderComposition } from "../dist/index.js";

const enabled = process.platform === "darwin" && process.env.KAVIO_VIDEOTOOLBOX_E2E === "1";
const ffmpeg = process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg";
const binary = process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native", import.meta.url));

test("standalone VideoToolbox accepts Main HEVC, preserves the cut and rejects Main 10", {skip:!enabled}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-hevc-"));
  const previous=process.env.KAVIO_VT_ASYNC;
  t.after(async()=>{
    if(previous===undefined) delete process.env.KAVIO_VT_ASYNC;
    else process.env.KAVIO_VT_ASYNC=previous;
    await rm(dir,{recursive:true,force:true});
  });
  const fixtures=["bt709","main10","smpte2084","unknown","iec61966-2-1"].map(tag=>{
    const pix=tag==="main10"?"yuv420p10le":"yuv420p";
    const transfer=tag==="main10"?"bt709":tag;
    const file=join(dir,tag+".mp4");
    execFileSync(ffmpeg,["-v","error","-f","lavfi","-i","color=red:s=320x180:r=30:d=0.2",
      "-f","lavfi","-i","color=blue:s=320x180:r=30:d=0.2","-filter_complex",`[0:v][1:v]concat=n=2:v=1:a=0,setparams=color_primaries=bt709:color_trc=${transfer}:colorspace=bt709`,
      "-color_primaries","bt709","-colorspace","bt709","-color_trc",transfer,"-c:v","libx265","-tag:v","hvc1","-pix_fmt",pix,"-bf","0","-x265-params","pools=1:frame-threads=1:log-level=error",file]);
    const [stream]=JSON.parse(execFileSync(process.env.KAVIO_FFPROBE_PATH??"ffprobe",["-v","error","-show_streams","-of","json",file])).streams;
    assert.equal(stream.profile,pix==="yuv420p"?"Main":"Main 10");
    assert.equal(stream.pix_fmt,pix);
    assert.equal(stream.color_transfer??"unknown",transfer);
    assert.equal(stream.has_b_frames,0);
    assert.equal(stream.avg_frame_rate,"30/1");
    return file;
  });
  const [main,high,hdr,untagged,srgb]=fixtures;
  const size={width:160,height:90};
  const doc={version:"0.1",composition:{...size,fps:30,durationFrames:12,background:"#000"},
    assets:{clip:{type:"video",src:main}},layers:[{id:"clip",type:"video",asset:"clip",size,fit:"fill",
      position:{x:0,y:0},startFrame:0,durationFrames:12}],audio:[],exports:[{name:"test",format:"mp4",...size,fps:30}]};
  let reference;
  for(const asyncMode of [false,true]) {
    const helper=join(dirname(binary),asyncMode?"kavio-vt-async":"kavio-vt-decode");
    const run=input=>spawnSync(helper,["--input",input,"--width","320","--height","180","--fps","30",
      ...(asyncMode?["--async","--rgba"]:[])],{timeout:30000,maxBuffer:4*320*180*13});
    const raw=run(main);
    assert.equal(raw.status,0,raw.stderr.toString());
    const diagnostics=JSON.parse(raw.stderr.toString().trim().split("\n").at(-1));
    assert.equal(diagnostics.hardware,true);
    assert.equal(diagnostics.frames,12);
    assert.equal(raw.stdout.length,4*320*180*12);
    if(reference) assert.ok(raw.stdout.equals(reference));
    reference=raw.stdout;
    const tagged=run(srgb);
    assert.equal(tagged.status,0,tagged.stderr.toString());
    assert.equal(tagged.stdout.length,raw.stdout.length);
    const rejected=run(high);
    assert.notEqual(rejected.status,0);
    assert.equal(rejected.stdout.length,0);
    assert.match(rejected.stderr.toString(),/8-bit|Main 10|bit depth/i);
    for (const invalid of [hdr,untagged]) {
      const bad=run(invalid);
      assert.notEqual(bad.status,0);
      assert.equal(bad.stdout.length,0);
      assert.match(bad.stderr.toString(),/SDR color metadata/);
    }
    process.env.KAVIO_VT_ASYNC=asyncMode?"1":"0";
    const result=await renderComposition(doc,{renderMode:"native",compositor:"cpu",decoder:"videotoolbox",
      nativeBinary:binary,outDir:dir,outputName:"hevc-"+asyncMode+".mp4",preset:"test"});
    assert.ok(result.ok,JSON.stringify(result.errors));
    assert.equal(result.native.videoDecoder,"videotoolbox");
    const badDoc={...doc,assets:{clip:{type:"video",src:high}}};
    const outputName="reject-main10-"+asyncMode+".mp4";
    const failed=await renderComposition(badDoc,{renderMode:"native",compositor:"cpu",decoder:"videotoolbox",
      nativeBinary:binary,outDir:dir,outputName,preset:"test"});
    assert.equal(failed.ok,false);
    assert.match(failed.errors[0].message,/8-bit|Main 10|bit depth/i);
    await assert.rejects(access(join(dir,outputName)),{code:"ENOENT"});
    const rgb=execFileSync(ffmpeg,["-v","error","-i",result.outputPath,"-vf","scale=1:1","-f","rawvideo","-pix_fmt","rgb24","-"]);
    assert.equal(rgb.length,36);
    for(let i=0;i<12;i++) assert.ok(rgb[3*i+(i<6?0:2)]>220,"unexpected color on frame "+i);
  }
});
