// Local two-tenant measurement. No paths, job IDs, credentials or media on stdout.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtures,verify } from "../../benchmarks/agent-editing/cuts.mjs";
import { reconcile } from "./reconcile.mjs";
import { openQueue } from "./queue.mjs";
import { dockerWorker } from "./docker.mjs";

const image=process.env.KAVIO_JOB_IMAGE;
const worker=dockerWorker(image);
const dir=mkdtempSync(join(tmpdir(),"kavio-job-profile-"));
const path=join(dir,"jobs.db");
const policy={receiptRetentionMs:60000,maxReceipts:2,microsPerSecond:10,microsPerGiBHour:100,microsPerGiBRead:200};
let queue;
try {
  fixtures(dir,{audioClock:true});
  queue=openQueue(path,worker,policy);
  const ranges=[[18,12],[0,9]];
  const capacity={};
  function record(stage) {
    const stats=queue.capacity();
    assert.equal(stats.databaseBytes,statSync(path).size);
    assert.ok(stats.databaseBytes<=stats.databaseLimitBytes);
    capacity[stage]=stats;
  }
  record("empty");
  const jobs=[0,1].map(n=>{
    const media=readFileSync(join(dir,n+".mp4"));
    const tenant=queue.tenantScope("test-"+n);
    const {id}=tenant.submit("once",{media,ranges});
    return {tenant,id,n,media};
  });
  // Capture the cohort separately before any worker runs. Simulate a
  // provider statement with fixed prices independent of observed runtime.
  const admissions=jobs.map(({id,n})=>({id,tenant:"test-"+n}));
  const journal=join(dir,"admissions.json");
  writeFileSync(journal,JSON.stringify(admissions),{flag:"wx",mode:0o600});
  const statement=admissions.map((entry,i)=>({...entry,providerMicros:[10,20][i]}));
  record("submitted");
  const pending=jobs.map(({tenant,id})=>tenant.run(id));
  record("running");
  const results=await Promise.allSettled(pending);
  assert.equal(capacity.running.active,2);
  assert.ok(results.every(item=>item.status==="fulfilled" && item.value.state==="completed"));
  record("completed");
  const usage=jobs.map(({tenant,id,n,media})=>{
    assert.throws(()=>jobs[1-n].tenant.download(id),{code:"NOT_FOUND"});
    assert.equal(tenant.read(id).usage.outputReadBytes,0);
    const bytes=tenant.download(id);
    const file=join(dir,"render-"+n+".mp4");
    writeFileSync(file,bytes);
    const frames=verify(file,ranges.map(([start,length])=>[n,start,length]),false,{audioClock:true});
    const row=tenant.submit("once",{media,ranges});
    assert.equal(row.id,id);
    assert.equal(row.attempts,1);
    assert.equal(row.usage.inputBytes,media.length);
    assert.equal(row.usage.outputReadBytes,bytes.length);
    assert.equal(row.usage.outputReads,1);
    assert.equal(row.usage.partial,false);
    return {frames,workerMs:row.workerMs,outputBytes:row.outputBytes,...row.usage,
      costMicros:row.costMicros,estimatedMicros:row.estimatedMicros};
  });
  assert.equal(capacity.completed.retainedBytes,usage.reduce((sum,r)=>sum+r.outputBytes,0));
  assert.deepEqual(queue.pendingReceipts(),[]);
  for (const {tenant,id} of jobs) tenant.purge(id);
  const receipts=queue.pendingReceipts();
  assert.equal(receipts.length,2);
  const finalUsage=jobs.map(({id,n})=>{
    const row=receipts.find(r=>r.id===id);
    assert.equal(row.tenant,"test-"+n);
    assert.equal(row.reason,"purged");
    assert.equal(row.state,"completed");
    assert.equal(row.usage.partial,false);
    assert.equal(row.workerMs,usage[n].workerMs);
    assert.equal(row.usage.outputReadBytes,usage[n].outputReadBytes);
    assert.ok(row.usage.retainedByteMs>=usage[n].retainedByteMs);
    return {workerMs:row.workerMs,...row.usage,costMicros:row.costMicros,estimatedMicros:row.estimatedMicros};
  });
  record("purged");
  assert.equal(capacity.purged.retainedBytes,0);
  assert.equal(capacity.purged.reservedBytes,0);
  const released=queue.reclaim();
  record("reclaimed");
  assert.ok(released>0);
  assert.equal(capacity.purged.databaseBytes-capacity.reclaimed.databaseBytes,released);
  queue.close();
  queue=openQueue(path,worker,policy);
  record("reopened");
  assert.equal(capacity.reopened.jobs,0);
  assert.equal(capacity.reopened.databaseBytes,capacity.reclaimed.databaseBytes);
  const replay=queue.pendingReceipts();
  assert.deepEqual(replay,receipts);
  const expected=JSON.parse(readFileSync(journal,"utf8"));
  const syntheticSettlement=reconcile([...receipts,...replay],statement,expected);
  assert.equal(syntheticSettlement.complete,true);
  assert.equal(syntheticSettlement.replayed,2);
  assert.equal(syntheticSettlement.providerMicros,30);
  assert.equal(syntheticSettlement.estimatedMicros,finalUsage.reduce((sum,row)=>sum+row.estimatedMicros,0));
  const lost=reconcile(replay.filter(r=>r.id===expected[0].id),statement.slice(0,1),expected);
  assert.equal(lost.complete,false);
  assert.equal(lost.missingCosts,1);
  assert.equal(lost.missingReceipts,1);
  for (const {id} of jobs) {
    assert.equal(queue.acknowledgeReceipt(id),true);
    assert.equal(queue.acknowledgeReceipt(id),false);
  }
  queue.close();
  queue=openQueue(path,worker,policy);
  assert.deepEqual(queue.pendingReceipts(),[]);
  console.log(JSON.stringify({version:2,image,platform:process.platform,arch:process.arch,node:process.version,
    workload:"Two parallel 320x180 synthetic 24 fps MP4 jobs. Both outputs checked for picture, recording tone, audio frame marker and decoded timestamps.",
    assumptions:"Illustrative rates per worker second, retained GiB-hour and GiB read. No currency, egress or CPU utilization measurement.",
    policy,capacity,usage,finalUsage,syntheticSettlement,syntheticMissingJob:lost,receiptsReplayed:receipts.length,pendingAfterAcknowledgement:0},null,2));
} finally {
  queue?.close();
  rmSync(dir,{recursive:true,force:true});
}
