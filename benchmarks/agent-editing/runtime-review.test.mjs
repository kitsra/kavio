import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checksum } from "../../packages/render/editor/identity.mjs";
import { beginReview, reviewCosts } from "./runtime-review.mjs";
import { checkPilot, pilotReferences, samplePictures } from "./runtime-reference.mjs";

async function temp(t) {
  const root=await mkdtemp(join(tmpdir(),"kavio-review-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test("reference picks the preceding VFR picture using rational timestamps",()=>{
  const values=[7,21,35,49];
  const frames=Buffer.concat(values.map(n=>Buffer.alloc(576,n)));
  const pts=[119,120,125,133];
  const log="config in time_base: 1/100, frame_rate: 0/0\n"+
    pts.map((p,i)=>"[Parsed_showinfo_1] n: "+i+" pts: "+p+" pts_time: ignored").join("\n");
  const sampled=samplePictures(frames,log,30);
  assert.deepEqual([0,1,2,3,4].map(i=>sampled[i*576]),[21,21,35,35,49]);
  assert.throws(()=>samplePictures(frames,log,0),/No source picture/);
  assert.throws(()=>samplePictures(frames,log.replace("pts: 125","pts: 118"),30),/Nonmonotonic/);
  assert.throws(()=>samplePictures(frames.subarray(576),log,30),/Missing decoded/);
});

test("source check rejects a changed frame, swapped lanes and equal-energy wrong audio",
  {skip:process.env.KAVIO_EDITOR_E2E!=="1"},async t=>{
  const dir=await temp(t);
  const input=join(dir,"input.mkv");
  const ff=(...args)=>execFileSync("ffmpeg",["-nostdin","-v","error",...args]);
  ff("-f","lavfi","-i","testsrc2=s=160x90:r=25:d=3","-f","lavfi","-i",
    "aevalsrc=0.25*sin(2*PI*400*t)|0.1*sin(2*PI*700*t):s=48000:d=3",
    "-c:v","libx264","-c:a","pcm_s16le",input);
  const refs=pilotReferences(input,[0,1,2],true);
  const video=Buffer.concat(refs.map(r=>r.video));
  const result=checkPilot(refs,video,input,false);
  assert.equal(result.frames,75);
  assert.equal(result.channels[0].windows,150);
  const changed=Buffer.from(video);
  changed.fill(0,25*576,26*576);
  assert.throws(()=>checkPilot(refs,changed,input,false),/frame 25/);
  for(const [kind,filter] of [["envelope","pan=stereo|c0=c1|c1=c0"],["waveform","volume=-1"]]) {
    const path=join(dir,kind+".wav");
    ff("-i",input,"-vn","-af",filter,path);
    assert.throws(()=>checkPilot(refs,video,path,false),new RegExp(kind));
  }
});

async function cohort(t) {
  const root=await temp(t),dir=join(root,"attempts");
  await mkdir(dir);
  const verified={};
  for(const name of ["cold.mp4","revision.mp4"]) {
    await writeFile(join(root,name),"fixture "+name);
    verified[name]=await checksum(join(root,name));
  }
  async function add(name,passed=true) {
    const path=join(dir,name);
    const finish=await beginReview(path);
    const steps=passed?["ingest","inspect","cold","repeat","apply","revision"]:["ingest","inspect","cold"];
    const runs=steps.map(name=>({name,elapsedMs:1000}));
    await finish({report:{runs,sceneRenderer:"auto",fps:25},root,passed,stage:"cold",verified});
    const file=join(path,"review.json");
    const initial=JSON.parse(await readFile(file,"utf8"));
    return async (decision,extra={})=>writeFile(file,JSON.stringify({...initial,decision,currency:"EUR",
      machineMicrosPerHour:3600000,storageMicros:10,transferMicros:20,providerMicros:30,
      reviewLaborMicros:500,...extra}));
  }
  return {dir,add};
}

test("cost includes failed and rejected CLI time and reports reviewer costs separately",async t=>{
  const {dir,add}=await cohort(t);
  const decide=await add("one");
  await assert.rejects(reviewCosts(dir),/human decision/);
  await decide("rejected");
  await (await add("two",false))("failed");
  assert.equal((await reviewCosts(dir)).perAcceptedMicros,null);
  await (await add("three"))("accepted");
  assert.deepEqual(await reviewCosts(dir),{currency:"EUR",attempts:3,accepted:1,rejected:1,failed:1,
    machineMs:15000,machineMicros:15000,reviewLaborMicros:1500,operatingMicros:15180,perAcceptedMicros:15180});
  assert.equal((await stat(join(dir,"one","revision.mp4"))).mode&0o777,0o600);
  await assert.rejects(add("one"),{code:"EEXIST"});
  await writeFile(join(dir,"three","revision.mp4"),"changed");
  await assert.rejects(reviewCosts(dir),/export has changed/);
});

test("invalid or duplicate reviews cannot inflate adoption or reduce reported cost",async t=>{
  const {dir,add}=await cohort(t);
  const first=await add("one"),second=await add("two",false);
  await first("accepted");
  await second("accepted");
  await assert.rejects(reviewCosts(dir));
  await second("failed",{currency:"USD"});
  await assert.rejects(reviewCosts(dir),/Mixed currencies/);
  await second("failed",{transferMicros:-1});
  await assert.rejects(reviewCosts(dir),/charges/);
  await second("failed");
  await cp(join(dir,"one"),join(dir,"copy"),{recursive:true});
  await assert.rejects(reviewCosts(dir),/Duplicate/);
  await rm(join(dir,"copy"),{recursive:true});
  await beginReview(join(dir,"incomplete"));
  await assert.rejects(reviewCosts(dir),{code:"ENOENT"});
});

test("pilot CLI retains only requested exports, counts failed renders and keeps paths out of reports",
  {skip:process.env.KAVIO_EDITOR_E2E!=="1",timeout:90000},async t=>{
  const root=await temp(t);
  const input=join(root,"private-recording.mp4");
  execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc2=s=1920x1080:r=30:d=4",
    "-itsoffset","0.32","-f","lavfi","-i","sine=f=337:sample_rate=44100:duration=3.5",
    "-vf","select='if(between(t,1,3),not(mod(n,3)),1)'","-fps_mode","vfr","-c:v","libx264",
    "-preset","ultrafast","-bf","0","-c:a","aac",input]);
  const run=(dir,...options)=>execFileSync(process.execPath,[fileURLToPath(new URL("./runtime.mjs",import.meta.url)),
    ...options,"--review-dir",join(root,dir),input],{encoding:"utf8",timeout:40000,stdio:"pipe",
      env:{...process.env,KAVIO_CHROMIUM_PATH:join(root,"absent")}});
  const output=run("success");
  const report=JSON.parse(output);
  const read=(dir,file)=>readFile(join(root,dir,file),"utf8").then(JSON.parse);
  const good=await read("success","attempt.json");
  assert.ok(good.passed);
  assert.deepEqual(good.runs,report.runs);
  assert.deepEqual(report.runs.filter(r=>r.sourceCheck).map(r=>r.sourceCheck.frames),[75,75,70]);
  assert.equal(good.sourceDigest,await checksum(input));
  assert.ok(!output.includes(root) && !output.includes(good.sourceDigest));
  for (const [name,digest] of Object.entries(good.digests)) {
    assert.equal(digest,await checksum(join(root,"success",name)));
    assert.ok(!output.includes(digest));
  }
  assert.equal((await read("success","review.json")).decision,"pending");
  assert.throws(()=>run("failure","--browser-overlay"),error=>{
    assert.match(error.stderr,/failed at cold/);
    assert.ok(!error.stderr.includes(input));
    return true;
  });
  const bad=await read("failure","attempt.json");
  assert.equal(bad.passed,false);
  assert.equal(bad.failedStage,"cold");
  assert.ok(bad.runs.at(-1).elapsedMs>0);
  assert.equal(bad.machineMs,bad.runs.reduce((n,r)=>n+r.elapsedMs,0));
  await assert.rejects(stat(join(root,"failure","revision.mp4")),{code:"ENOENT"});
});
