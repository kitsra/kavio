import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { exportSubtitles, importSubtitles } from "../../packages/render/dist/index.js";

// A self round trip can hide matching writer and reader errors. Check the
// demuxer's timestamps independently, then decode through a different format.
for (const fps of [24,30,60]) for (const format of ["srt","vtt","ass"]) {
  test("FFmpeg reads "+format+" captions at "+fps+" fps",async t=>{
    const dir=await mkdtemp(join(tmpdir(),"kavio-caption-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const path=join(dir,"input."+format);
    const cues=[
      {startFrame:1,endFrame:fps-1,text:"Fáilte, Éire\n東京"},
      {startFrame:fps-1,endFrame:fps,text:"One frame"},
      {startFrame:fps*60-1,endFrame:fps*60+2,text:"دقيقة"},
      {startFrame:fps*3600+1,endFrame:fps*3601+1,text:"End"}
    ];
    const result=exportSubtitles(cues,format,fps);
    assert.deepEqual(result.warnings.map(item=>item.code),format==="ass"?["ASS_TIME_ROUNDED"]:[]);
    await writeFile(path,result.text);
    const {packets}=JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","s:0",
      "-show_entries","packet=pts_time,duration_time","-of","json",path]));
    assert.equal(packets.length,cues.length);
    for (const [i,{pts_time,duration_time}] of packets.entries()) {
      assert.equal(Math.round(Number(pts_time)*fps),cues[i].startFrame);
      assert.equal(Math.round((Number(pts_time)+Number(duration_time))*fps),cues[i].endFrame);
    }
    const to=format==="srt"?"vtt":"srt";
    const text=execFileSync("ffmpeg",["-nostdin","-v","error","-xerror","-i",path,
      "-map","0:s:0","-f",to==="vtt"?"webvtt":"srt","-"],{encoding:"utf8"});
    assert.deepEqual(importSubtitles(text,to,fps).cues,cues);
  });
}
