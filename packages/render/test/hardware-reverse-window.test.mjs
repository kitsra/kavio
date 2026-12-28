import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {compileNativeScene,getNativeDecoderError,streamNativeFrames} from "../dist/index.js";

const enabled=process.platform==="darwin" && process.env.KAVIO_VIDEOTOOLBOX_E2E==="1";
const binary=process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url));
const size={width:160,height:90};
const durationFrames=127;
const stride=size.width*size.height*3;
function fixture(src,reverse) {
  return {version:"0.1",composition:{...size,durationFrames,fps:30,background:"#000"},
    assets:{input:{type:"video",src,trimStartFrames:2}},
    layers:[{id:"subject",type:"video",asset:"input",startFrame:0,durationFrames,
      size,position:{x:0,y:0},fit:"contain",offsetFrames:3,reverse}],
    exports:[{name:"sample",format:"mp4",...size}]};
}

test("reverse preflight distinguishes forward prefetch from required zero-copy decode",t=>{
  const scene=compileNativeScene(fixture("/input.mp4",true));
  assert.match(getNativeDecoderError(scene,"software-prefetch"),/forward/);
  scene.layers.push({...compileNativeScene(fixture("/input.mp4",false)).layers[0],id:"forward"});
  assert.equal(getNativeDecoderError(scene,"software-prefetch"),undefined);
  const old=process.env.KAVIO_ZERO_COPY;
  t.after(()=>{if(old===undefined) delete process.env.KAVIO_ZERO_COPY; else process.env.KAVIO_ZERO_COPY=old;});
  process.env.KAVIO_ZERO_COPY="1";
  assert.match(getNativeDecoderError(scene,"videotoolbox"),/zero-copy/);
});

for (const asyncMode of ["0","1"]) test("VideoToolbox reverse crosses a window boundary and supports exact frame ranges, async="+asyncMode,{skip:!enabled},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-vt-window-"));
  const old=process.env.KAVIO_VT_ASYNC;
  t.after(async()=>{
    if(old===undefined) delete process.env.KAVIO_VT_ASYNC; else process.env.KAVIO_VT_ASYNC=old;
    await rm(dir,{recursive:true,force:true});
  });
  process.env.KAVIO_VT_ASYNC=asyncMode;
  const src=join(dir,"input.mp4");
  execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-v","error","-f","lavfi","-i",
    "nullsrc=s=320x180:r=30:d=5,geq=lum='30+mod(N*71,185)':cb=128:cr=128",
    "-c:v","libx264","-bf","0","-g","24","-pix_fmt","yuv420p",src]);
  async function render(reverse,frameWindow){
    const chunks=[];
    const result=await streamNativeFrames({binary,scene:compileNativeScene(fixture(src,reverse)),
      compositor:"cpu",decoder:"videotoolbox",frameWindow,onChunk:async chunk=>chunks.push(chunk)});
    assert.equal(result.native.videoDecoder,"videotoolbox");
    assert.equal(result.native.zeroCopyVideo,undefined);
    return Buffer.concat(chunks);
  }
  const forward=await render(false);
  const reverse=await render(true);
  assert.equal(forward.length,durationFrames*stride);
  assert.equal(reverse.length,forward.length);
  assert.notEqual(forward[0],forward[stride]);
  for(let i=0;i<durationFrames;i++){
    const j=durationFrames-1-i;
    assert.ok(reverse.subarray(i*stride,(i+1)*stride).equals(forward.subarray(j*stride,(j+1)*stride)), "source mismatch at "+i);
  }
  const range=await render(true,[116,124]);
  assert.ok(range.equals(reverse.subarray(116*stride,124*stride)));
});
