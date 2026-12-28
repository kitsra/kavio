import { createJobHandler } from "./handler.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openQueue } from "./queue.mjs";
import { dockerWorker } from "./docker.mjs";
import { fixtures,verify } from "../../benchmarks/agent-editing/cuts.mjs";

const input = {media:Buffer.from("one"),ranges:[[0,48]]};
function directory(t) {
  const dir = mkdtempSync(join(tmpdir(),"job-test-"));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  return dir;
}

test("tenant isolation, per-tenant limits, idempotency, billing and expiry across restart",async t=>{
  let time = 0, calls = 0;
  const path = join(directory(t),"jobs.db");
  const worker = async ({media})=>{calls++; time+=250; return media;};
  const policy = {now:()=>time,retentionMs:1000,microsPerSecond:20};
  let queue = openQueue(path,worker,policy);
  const a = queue.tenantScope("a"), b = queue.tenantScope("b");
  const job = a.submit("same",input);
  assert.equal(a.submit("same",input).id,job.id);
  assert.throws(()=>a.submit("same",{...input,media:Buffer.from("changed")}),{code:"TOKEN_CONFLICT"});
  assert.notEqual(b.submit("same",input).id,job.id);
  for (const method of ["read","cancel","download"]) assert.throws(()=>b[method](job.id),{code:"NOT_FOUND"});
  await assert.rejects(b.run(job.id),{code:"NOT_FOUND"});
  assert.equal((await a.run(job.id)).estimatedMicros,5);
  assert.throws(()=>b.download(job.id),{code:"NOT_FOUND"});
  for (const token of ["two","three","four"]) a.submit(token,input);
  assert.throws(()=>a.submit("five",input),{code:"TENANT_QUOTA"});
  b.submit("five",input);
  queue.close();
  queue = openQueue(path,worker,policy);
  const owner = queue.tenantScope("a");
  assert.equal((await owner.run(job.id)).state,"completed");
  assert.equal(calls,1);
  assert.deepEqual(owner.download(job.id),input.media);
  time = 2000;
  assert.equal(queue.sweep(),6);
  assert.throws(()=>owner.read(job.id),{code:"NOT_FOUND"});
  queue.close();
});

test("in-flight cancellation discards late results, bounds concurrency and supports queued cancel",async()=>{
  const queue = openQueue(":memory:",async (_,signal)=>{
    await new Promise(resolve=>signal.addEventListener("abort",resolve,{once:true}));
    return Buffer.from("late");
  });
  const a = queue.tenantScope("a"), b = queue.tenantScope("b"), c = queue.tenantScope("c");
  const {id} = a.submit("first",input);
  const queued = a.submit("second",input);
  const pending = a.run(id);
  await assert.rejects(a.run(queued.id),{code:"BUSY"});
  const other = b.submit("other",input), second = b.run(other.id);
  await assert.rejects(c.run(c.submit("third",input).id),{code:"BUSY"});
  a.cancel(id);
  b.cancel(other.id);
  assert.equal((await pending).state,"cancelled");
  assert.equal((await second).state,"cancelled");
  assert.equal(a.cancel(queued.id).state,"cancelled");
  assert.throws(()=>a.download(id),{code:"NO_OUTPUT"});
  queue.close();
});

test("retry uses the same recording and job, has a fixed limit and suppresses worker errors",async()=>{
  let calls = 0;
  const queue = openQueue(":memory:",async ({media})=>{
    if (++calls !== 2) throw Error("private diagnostic");
    return media;
  });
  const a = queue.tenantScope("a");
  const {id} = a.submit("first",input);
  const failed = await a.run(id);
  assert.equal(failed.state,"failed");
  assert.ok(!JSON.stringify(failed).includes("private"));
  assert.equal((await a.run(id)).attempts,2);
  assert.deepEqual(a.download(id),input.media);
  const second = a.submit("second",input);
  await a.run(second.id);
  await a.run(second.id);
  await assert.rejects(a.run(second.id),{code:"RETRY_LIMIT"});
  for (const ranges of [[[-1,2]],[[0,721]],[[14400,1]],[[0,0]],[[1,1.5]]])
    assert.throws(()=>a.submit("bad",{...input,ranges}));
  queue.close();
});

test("two isolated Kavio renders decode to the requested recording and frame ranges",
  {skip:!process.env.KAVIO_JOB_IMAGE},async t=>{
    const dir = directory(t);
    fixtures(dir,{audioClock:true});
    const worker = dockerWorker(process.env.KAVIO_JOB_IMAGE);
    const queue = openQueue(join(dir,"jobs.db"),async (...args)=>{
      try { return await worker(...args); }
      catch (error) { console.error(String(error.stderr ?? error.message).slice(-1000)); throw error; }
    });
    const api = createJobHandler(queue);
    const keys = [api.issue("tenant-0"),api.issue("tenant-1")];
    const results = await Promise.all([0,1].map(async source=>{
      const ranges = [[18,12],[0,9]];
      const send = (method,path,key=keys[source],body)=>api.handle(new Request("https://local.invalid/jobs"+path,{
        method,body,headers:{authorization:"Bearer "+key,...(body && {"content-type":"video/mp4",
          "x-kavio-ranges":JSON.stringify(ranges),"idempotency-key":"render"})}
      }));
      const {id} = await (await send("POST","",keys[source],readFileSync(join(dir,source+".mp4")))).json();
      const job = await (await send("POST","/"+id+"/run")).json();
      assert.equal(job.state,"completed");
      const output = "/"+id+"/output";
      assert.equal((await send("GET",output,keys[1-source])).status,404);
      const file = join(dir,"result-"+source+".mp4");
      writeFileSync(file,Buffer.from(await (await send("GET",output)).arrayBuffer()));
      return verify(file,ranges.map(([start,length])=>[source,start,length]),false,{audioClock:true});
    }));
    assert.deepEqual(results,[21,21]);
    queue.close();
  });

test("hard supervisor interruption leaves exactly one retry after reopening",async t=>{
  const dir = directory(t);
  const path = join(dir,"crash.db");
  const {spawnSync} = await import("node:child_process");
  const child = spawnSync(process.execPath,["--input-type=module","-e",`
    import {openQueue} from "${new URL("queue.mjs",import.meta.url)}";
    const q = openQueue(process.argv[1],async ()=>process.exit(42));
    const a = q.tenantScope("a");
    await a.run(a.submit("once",{media:Buffer.from("one"),ranges:[[0,48]]}).id);
  `,path]);
  assert.equal(child.status,42);
  const reopened = openQueue(path,async({media})=>media);
  const tenant = reopened.tenantScope("a");
  const prior = tenant.submit("once",input);
  assert.equal(prior.state,"failed");
  assert.equal(prior.usage.partial,true);
  assert.equal((await tenant.run(prior.id)).attempts,2);
  assert.deepEqual(tenant.download(prior.id),input.media);
  reopened.close();
});

test("global admission reserves output, preserves retries and releases storage on purge",async t=>{
  const path = join(directory(t),"quota.db");
  const policy = {maxRetainedBytes:32*1024*1024+input.media.length,maxJobs:2};
  let queue = openQueue(path,async({media})=>media,policy);
  const a = queue.tenantScope("a"), b = queue.tenantScope("b");
  const first = a.submit("once",input);
  assert.throws(()=>b.submit("once",input),{code:"GLOBAL_QUOTA"});
  assert.equal(a.submit("once",input).id,first.id);
  await a.run(first.id);
  const second = b.submit("once",input);
  assert.throws(()=>b.purge(first.id),{code:"NOT_FOUND"});
  b.cancel(second.id);
  queue.close();
  queue = openQueue(path,async({media})=>media,policy);
  const owner = queue.tenantScope("a");
  assert.throws(()=>owner.submit("new",input),{code:"GLOBAL_QUOTA"});
  assert.deepEqual(owner.download(first.id),input.media);
  owner.purge(first.id);
  assert.throws(()=>owner.download(first.id),{code:"NOT_FOUND"});
  assert.notEqual(owner.submit("once",input).id,first.id);
  queue.close();
  assert.throws(()=>openQueue(":memory:",async()=>{}, {maxJobs:0}),{code:"JOB_LIMIT"});
  assert.throws(()=>openQueue(":memory:",async()=>{}, {maxRetainedBytes:1}),{code:"STORAGE_LIMIT"});
});

test("expiry hides active rows, aborts work and discards late output before token reuse",async()=>{
  let time=0, signal;
  const queue = openQueue(":memory:",async(_,s)=>{
    signal=s;
    await new Promise(resolve=>s.addEventListener("abort",resolve,{once:true}));
    return Buffer.from("late");
  },{now:()=>time,retentionMs:1000,maxJobs:1});
  const owner = queue.tenantScope("a");
  const {id} = owner.submit("once",input);
  const pending = owner.run(id);
  assert.throws(()=>owner.purge(id),{code:"BUSY"});
  time=1000;
  assert.throws(()=>owner.read(id),{code:"NOT_FOUND"});
  assert.equal(signal.reason,"expired");
  await assert.rejects(pending,{code:"NOT_FOUND"});
  assert.throws(()=>owner.download(id),{code:"NOT_FOUND"});
  assert.notEqual(owner.submit("once",input).id,id);
  queue.close();
});

test("the guest rejects playlists, off-rate media, local timestamp slips and cuts beyond the last frame",
  {skip:!process.env.KAVIO_JOB_IMAGE},async t=>{
    const dir=directory(t);
    const {ff}=await import("../../benchmarks/agent-editing/cuts.mjs");
    const worker=dockerWorker(process.env.KAVIO_JOB_IMAGE);
    let rejectedTiming=false;
    const queue=openQueue(":memory:",async(...args)=>{
      try { return await worker(...args); }
      catch (error) {
        rejectedTiming=String(error.stderr ?? error.message).includes("Expected constant 24 fps presentation timestamps");
        throw error;
      }
    });
    t.after(()=>queue.close());
    const owner=queue.tenantScope("a");
    const inputs=[Buffer.from("#EXTM3U\n#EXTINF:2,\nmissing.mp4\n")];
    for (const rate of [30,24]) {
      const file=join(dir,rate+".mp4");
      ff("-f","lavfi","-i","testsrc2=s=320x180:r="+rate+":d=1","-c:v","libx264",file);
      inputs.push(readFileSync(file));
    }
    // Shift one frame by a quarter frame late enough to evade rate sampling.
    const shifted=join(dir,"shifted.mp4");
    ff("-f","lavfi","-i","color=red:s=64x64:r=24:d=20","-vf",
      "settb=1/12288,setpts='PTS+if(eq(N,325),128,0)'","-fps_mode","passthrough",
      "-enc_time_base","1:12288","-c:v","libx264","-bf","0",shifted);
    const {execFileSync}=await import("node:child_process");
    const {streams:[video],packets}=JSON.parse(execFileSync("ffprobe",["-v","error","-show_entries",
      "stream=r_frame_rate,avg_frame_rate,time_base:packet=pts","-of","json",shifted]));
    assert.deepEqual([video.r_frame_rate,video.avg_frame_rate],["24/1","24/1"]);
    assert.equal(packets[325].pts-packets[324].pts,640);
    inputs.push(readFileSync(shifted));
    for (const [i,media] of inputs.entries()) {
      const job=owner.submit("reject-"+i,{media,ranges:[[0,i===2?25:12]]});
      assert.equal((await owner.run(job.id)).state,"failed");
      assert.equal(rejectedTiming,i===3);
      assert.throws(()=>owner.download(job.id),{code:"NO_OUTPUT"});
      owner.purge(job.id);
    }
    const clean=join(dir,"constant.mp4");
    ff("-f","lavfi","-i","color=red:s=64x64:r=24:d=20","-fps_mode","passthrough",
      "-enc_time_base","1:12288","-c:v","libx264","-bf","0",clean);
    const control=owner.submit("constant",{media:readFileSync(clean),ranges:[[320,12]]});
    assert.equal((await owner.run(control.id)).state,"completed");
  });

test("the Docker worker renders without a writable host staging directory",
  {skip:!process.env.KAVIO_JOB_IMAGE},async t=>{
    const dir=directory(t);
    fixtures(dir,{audioClock:true});
    const file=join(dir,"0.mp4");
    const {spawnSync}=await import("node:child_process");
    // A regular file in place of TMPDIR makes any attempt to stage a
    // worker directory fail, even for an account with elevated privileges.
    const child=spawnSync(process.execPath,["--input-type=module","-e",`
      import {dockerWorker} from "${new URL("docker.mjs",import.meta.url)}";
      import {readFileSync} from "node:fs";
      const worker=dockerWorker(process.env.KAVIO_JOB_IMAGE);
      const input={media:readFileSync(0),ranges:[[18,12],[0,9]]};
      process.stdout.write(await worker(input,new AbortController().signal));
    `],{env:{...process.env,TMPDIR:file},input:readFileSync(file),timeout:75000,maxBuffer:32*1024*1024});
    assert.equal(child.status,0,child.stderr.toString().slice(-1000));
    const output=join(dir,"out.mp4");
    writeFileSync(output,child.stdout);
    assert.equal(verify(output,[[0,18,12],[0,0,9]],false,{audioClock:true}),21);
  });
