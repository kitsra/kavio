import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ff, fixtures, tasks, verify } from "./cuts.mjs";

test("20 distinct decision lists use only valid source frames", () => {
  assert.deepEqual(tasks.map(t=>t.id),Array.from({length:20},(_,i)=>String(i+11)));
  assert.equal(new Set(tasks.map(t=>JSON.stringify(t.ranges))).size,20);
  for (const {ranges} of tasks) for (const [source,start,length] of ranges) {
    assert.ok([0,1,2].includes(source) && start >= 0 && length > 0 && start + length <= 48);
  }
});

test("decode catches slips, extra frames, missing audio and wrong speaker", t => {
  const dir = mkdtempSync(join(tmpdir(),"cuts-test-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  fixtures(dir);
  const a = join(dir,"0.mp4"), b = join(dir,"1.mp4");
  assert.equal(verify(a,[[0,0,48]]),48);
  assert.throws(()=>verify(a,[[0,1,47]]),/wrong picture at frame 0/);
  assert.throws(()=>verify(a,[[0,0,47]]),/picture duration/);
  const silent = join(dir,"silent.mp4"), wrong = join(dir,"wrong.mp4");
  ff("-i",a,"-an","-c","copy",silent);
  assert.throws(()=>verify(silent,[[0,0,48]]),assert.AssertionError);
  ff("-i",a,"-i",b,"-map","0:v","-map","1:a","-c","copy",wrong);
  assert.throws(()=>verify(wrong,[[0,0,48]]),/wrong or missing audio at frame 0/);
});

test("clock detects a one-frame audio slip within the correct recording and offset timestamps", t => {
  const dir = mkdtempSync(join(tmpdir(),"cuts-clock-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const checks = {audioClock:true};
  fixtures(dir,checks);
  const a = join(dir,"0.mp4"), ranges = [[0,0,48]];
  assert.equal(verify(a,ranges,false,checks),48);

  const shifted = join(dir,"shifted.mp4");
  ff("-i",a,"-filter_complex",
    "[0:a]asplit=2[x][y];[x]atrim=start_sample=2000:end_sample=96000,asetpts=PTS-STARTPTS[tail];"+
    "[y]atrim=end_sample=2000,asetpts=PTS-STARTPTS[head];[tail][head]concat=n=2:v=0:a=1[out]",
    "-map","0:v","-map","[out]","-c:v","copy","-c:a","aac",shifted);
  assert.equal(verify(shifted,ranges),48);
  assert.throws(()=>verify(shifted,ranges,false,checks),/wrong audio marker at frame 0/);

  const delayed = join(dir,"delayed.mp4");
  ff("-i",a,"-itsoffset","0.125","-i",a,"-map","0:v","-map","1:a","-c","copy",delayed);
  assert.throws(()=>verify(delayed,ranges,false,checks),/audio timestamp at 0/);

  const offset = join(dir,"offset.mp4");
  ff("-i",a,"-c","copy","-output_ts_offset","0.125",offset);
  assert.throws(()=>verify(offset,ranges,false,checks),/video timestamp at 0/);
});
