import {test} from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,dirname} from "node:path";
import {fileURLToPath} from "node:url";

const enabled=process.platform==="darwin" && process.env.KAVIO_VIDEOTOOLBOX_E2E==="1";
const helpers=dirname(process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url)));
for(const [w,h,n] of [[322,178,11],[128,2304,6],[2160,1080,4]]) {
  test(`async ${w}x${h} RGBA exactly matches synchronous decode and preserves BGRA verification`,{skip:!enabled},async t=>{
    const dir=await mkdtemp(join(tmpdir(),"kavio-readback-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const path=join(dir,"input.mp4");
    execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-nostdin","-v","error","-f","lavfi","-i",
      `testsrc2=s=${w}x${h}:r=30`,"-frames:v",String(n),"-c:v","libx264","-bf","0","-pix_fmt","yuv420p",path]);
    const args=["--input",path,"--width",String(w),"--height",String(h),"--fps","30"];
    const bytes=4*w*h*n;
    const run=(name,...flags)=>execFileSync(join(helpers,name),[...args,...flags],
      {maxBuffer:bytes+4096,timeout:30000,stdio:["ignore","pipe","pipe"]});
    const sync=run("kavio-vt-decode");
    assert.equal(sync.length,bytes);
    const rgba=run("kavio-vt-async","--async","--rgba");
    assert.ok(rgba.equals(sync),"RGBA readback diverged from synchronous VideoToolbox");
    const verify=run("kavio-vt-async","--async","--verify");
    for(let i=0;i<sync.length;i+=4) {
      const r=sync[i];sync[i]=sync[i+2];sync[i+2]=r;
    }
    assert.ok(verify.equals(sync),"verification must remain BGRA");
  });
}

test("upconversion reuses the active readback and downconversion skips unused GPU work",{skip:!enabled},async t=>{
  const {spawnSync}=await import("node:child_process");
  const dir=await mkdtemp(join(tmpdir(),"kavio-vt-cadence-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,"input.mp4");
  execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-v","error","-f","lavfi","-i",
    "testsrc2=s=320x180:r=12:d=1","-c:v","libx264","-bf","0","-pix_fmt","yuv420p",path]);
  const frameBytes=320*180*4;
  for(const fps of [6,30]) {
    const args=["--input",path,"--width","320","--height","180","--fps",String(fps)];
    const options={maxBuffer:frameBytes*fps+4096,timeout:30000};
    const reference=execFileSync(join(helpers,"kavio-vt-decode"),args,options);
    assert.equal(reference.length,frameBytes*fps);
    const start=fps-3;
    const tail=["--first-frame",String(start)];
    const expected=reference.subarray(start*frameBytes);
    assert.ok(expected.equals(execFileSync(join(helpers,"kavio-vt-decode"),[...args,...tail],options)));
    for (const helper of ["kavio-vt-decode","kavio-vt-async"]) {
      const flags=helper==="kavio-vt-async"?["--async","--rgba"]:[];
      const bytes=execFileSync(join(helpers,helper),[...args,...flags,"--window-header",...tail],options);
      assert.equal(bytes.subarray(0,4).toString(),"KVW1");
      assert.equal(bytes.readUInt32BE(4),start);
      assert.ok(bytes.subarray(8).equals(expected));
      for (const invalid of ["-1","1.5","216001","1x",""]) {
        const failed=spawnSync(join(helpers,helper),[...args,"--first-frame",invalid],options);
        assert.notEqual(failed.status,0);
        assert.match(failed.stderr.toString(),/invalid --first-frame/);
      }
    }
    for(const flags of [[],["--async"]]) {
      const result=spawnSync(join(helpers,"kavio-vt-async"),[...args,...flags,"--rgba"],options);
      assert.equal(result.status,0,result.stderr.toString());
      const stats=JSON.parse(result.stderr.toString().trim().split("\n").at(-1));
      assert.equal(stats.sourceFrames,12);
      assert.equal(stats.frames,fps);
      assert.equal(stats.depth,flags.length?4:1);
      assert.equal(stats.gpu_readbacks,Math.min(fps,12));
      const window=spawnSync(join(helpers,"kavio-vt-async"),[...args,...flags,"--rgba",...tail],options);
      assert.equal(window.status,0,window.stderr.toString());
      const counts=JSON.parse(window.stderr.toString().trim().split("\n").at(-1));
      assert.equal(counts.frames,3);
      assert.equal(counts.gpu_readbacks,fps===6?3:2);
      assert.ok(expected.equals(window.stdout));
      assert.ok(reference.equals(result.stdout));
    }
  }
});
