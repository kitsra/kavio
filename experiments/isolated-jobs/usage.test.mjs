import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openQueue } from "./queue.mjs";
import { createJobHandler } from "./handler.mjs";

const MiB=1024**2;
const input = (length=4)=>({media:Buffer.alloc(length,1),ranges:[[0,2]]});
const echo=async({media})=>media;
function file(t) {
  const dir=mkdtempSync(join(tmpdir(),"kavio-meter-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,"jobs.db");
}

test("estimate uses actual input and output lifetimes, successful reads and original rates across restart",async t=>{
  const path=file(t);
  let time=0;
  const policy={now:()=>time,retentionMs:7200000,microsPerSecond:20,microsPerGiBHour:1024,microsPerGiBRead:1024};
  let queue=openQueue(path,async()=>{time+=250;return Buffer.alloc(2*MiB);},policy);
  const a=queue.tenantScope("a");
  const {id}=a.submit("once",input(MiB));
  assert.equal(queue.capacity().retainedBytes,MiB);
  assert.equal(queue.capacity().reservedBytes,32*MiB);
  time=3599750;
  assert.equal(a.submit("once",input(MiB)).usage.inputBytes,MiB);
  const done=await a.run(id);
  assert.deepEqual(done.costMicros,{worker:5,storage:1,outputReads:0});
  assert.equal(done.estimatedMicros,6);
  assert.equal(queue.capacity().reservedBytes,2*MiB);
  assert.equal(queue.capacity().retainedBytes,2*MiB);
  assert.throws(()=>queue.tenantScope("b").download(id),{code:"NOT_FOUND"});
  assert.equal(a.read(id).usage.outputReads,0);
  assert.equal(a.download(id).length,2*MiB);
  queue.close();
  queue=openQueue(path,echo,{now:()=>time});
  const owner=queue.tenantScope("a");
  time=5400000;
  assert.equal(owner.download(id).length,2*MiB);
  const status=await owner.run(id);
  assert.equal(status.attempts,1);
  assert.deepEqual(status.usage,{partial:false,inputBytes:MiB,retainedByteMs:7200000*MiB,
    outputReads:2,outputReadBytes:4*MiB,microsPerGiBHour:1024,microsPerGiBRead:1024});
  assert.deepEqual(status.costMicros,{worker:5,storage:2,outputReads:4});
  assert.equal(status.estimatedMicros,11);
  time=7200000;
  assert.equal(queue.sweep(),1);
  assert.equal(queue.capacity().retainedBytes,0);
  assert.ok(queue.capacity().reusableBytes>0);
  queue.close();
  const db=new DatabaseSync(path);
  assert.equal(db.prepare("SELECT count(*) AS n FROM usage").get().n,0);
  db.close();
});

test("cancelled and failed jobs stop charging when the input is released",async()=>{
  let time=0;
  const queue=openQueue(":memory:",async()=>{time+=100;throw Error("failed");},{now:()=>time});
  const a=queue.tenantScope("a");
  const job=a.submit("first",input());
  time=50;
  assert.equal((await a.run(job.id)).usage.retainedByteMs,600);
  time=300;
  const retry=await a.run(job.id);
  assert.equal(retry.workerMs,200);
  assert.equal(retry.usage.retainedByteMs,1600);
  const cancelled=a.submit("second",input());
  time=420;
  a.cancel(cancelled.id);
  time=1000;
  assert.equal(a.read(cancelled.id).usage.retainedByteMs,80);
  assert.equal(a.read(job.id).usage.retainedByteMs,1600);
  assert.equal(queue.capacity().retainedBytes,0);
  a.purge(cancelled.id);
  assert.equal(a.submit("second",input()).usage.retainedByteMs,0);
  queue.close();
});

test("the SQLite file ceiling rejects large writes, rolls back and preserves prior tenant results",async t=>{
  const path=file(t);
  const limit=256*1024;
  const queue=openQueue(path,echo,{maxDatabaseBytes:limit+3});
  const a=queue.tenantScope("a"), b=queue.tenantScope("b");
  assert.equal(queue.capacity().databaseLimitBytes,limit);
  const job=a.submit("first",input(64*1024));
  await a.run(job.id);
  assert.throws(()=>b.submit("large",input(MiB)),{code:"DATABASE_LIMIT"});
  assert.equal(queue.capacity().jobs,1);
  assert.equal(queue.capacity().databaseBytes,statSync(path).size);
  assert.ok(statSync(path).size<=limit);
  assert.deepEqual(a.download(job.id),input(64*1024).media);
  assert.equal(b.submit("large",input()).state,"queued");
  queue.close();
  assert.throws(()=>openQueue(path,echo,{maxDatabaseBytes:65536}),{code:"DATABASE_LIMIT"});
  const reopened=openQueue(path,echo,{maxDatabaseBytes:limit});
  assert.equal(reopened.capacity().jobs,2);
  assert.throws(()=>reopened.tenantScope("c").submit("large",input(MiB)),{code:"DATABASE_LIMIT"});
  reopened.close();
});

test("a full output write returns 503, hides the output and releases the active slot for retry",async t=>{
  let attempt=0;
  const queue=openQueue(file(t),async()=>Buffer.alloc(++attempt===1?MiB:4),{maxDatabaseBytes:128*1024});
  t.after(()=>queue.close());
  const api=createJobHandler(queue);
  const auth="Bearer "+api.issue("a");
  const post=(route,body)=>api.handle(new Request("https://local.invalid/jobs"+route,{method:"POST",
    headers:{authorization:auth,"content-type":"video/mp4","x-kavio-ranges":"[[0,2]]","idempotency-key":"once"},body}));
  const {id}=await (await post("",input().media)).json();
  const fail=await post("/"+id+"/run");
  assert.equal(fail.status,503);
  assert.deepEqual(await fail.json(),{error:"DATABASE_LIMIT"});
  assert.equal(queue.capacity().active,0);
  const a=queue.tenantScope("a");
  assert.equal(a.read(id).state,"failed");
  assert.throws(()=>a.download(id),{code:"NO_OUTPUT"});
  const retried=await (await post("/"+id+"/run")).json();
  assert.equal(retried.state,"completed");
  assert.equal(retried.attempts,2);
  assert.equal(a.download(id).length,4);
});

test("legacy rows are explicitly partial, unknown storage time is never invented",async t=>{
  const path=file(t);
  let queue=openQueue(path,echo);
  const a=queue.tenantScope("a");
  const {id}=a.submit("once",input());
  await a.run(id);
  queue.close();
  const db=new DatabaseSync(path);
  db.exec("DROP TABLE usage; PRAGMA auto_vacuum=NONE; VACUUM");
  db.close();
  queue=openQueue(path,echo,{microsPerGiBRead:1024});
  assert.equal(queue.capacity().incrementalReclaim,false);
  assert.equal(queue.reclaim(),0);
  const owner=queue.tenantScope("a");
  assert.deepEqual(owner.download(id),input().media);
  const row=owner.read(id);
  assert.equal(row.usage.partial,true);
  assert.equal(row.usage.inputBytes,null);
  assert.equal(row.usage.retainedByteMs,0);
  assert.equal(row.usage.outputReads,1);
  assert.equal(row.costMicros.outputReads,0);
  queue.close();
});

test("live supervisor ownership excludes recovery by a second process until close",async t=>{
  const {spawnSync}=await import("node:child_process");
  const path=file(t);
  const gate=Promise.withResolvers();
  let queue=openQueue(path,async({media})=>{await gate.promise;return media;});
  const owner=queue.tenantScope("a");
  const {id}=owner.submit("first",input());
  const pending=owner.run(id);
  const child=spawnSync(process.execPath,["--input-type=module","-e",`
    import {openQueue} from "${new URL("queue.mjs",import.meta.url)}";
    try { openQueue(process.argv[1],async()=>{}).close(); }
    catch (error) { console.log(error.code); }
  `,path],{encoding:"utf8",timeout:5000});
  assert.equal(child.status,0,child.stderr);
  assert.equal(child.stdout.trim(),"SUPERVISOR_BUSY");
  assert.throws(()=>openQueue(path,echo),{code:"SUPERVISOR_BUSY"});
  assert.equal(owner.read(id).state,"running");
  assert.throws(()=>queue.reclaim(),{code:"BUSY"});
  gate.resolve();
  assert.equal((await pending).state,"completed");
  queue.close();
  queue=openQueue(path,echo);
  assert.equal(queue.tenantScope("a").read(id).usage.partial,false);
  queue.close();
});

test("bounded idle reclamation shrinks the main file and preserves another tenant's output",async t=>{
  const path=file(t);
  const queue=openQueue(path,echo);
  t.after(()=>queue.close());
  const a=queue.tenantScope("a"),b=queue.tenantScope("b");
  const old=a.submit("old",input(2*MiB));
  const live=b.submit("live",input(128*1024));
  await b.run(live.id);
  a.purge(old.id);
  const before=statSync(path).size;
  assert.ok(queue.capacity().incrementalReclaim);
  const first=queue.reclaim();
  assert.ok(first>0 && first<2*MiB);
  assert.equal(statSync(path).size,before-first);
  for (let i=0;i<32 && queue.capacity().reusableBytes;i++) assert.ok(queue.reclaim()>0);
  assert.equal(queue.capacity().reusableBytes,0);
  assert.equal(queue.reclaim(),0);
  assert.deepEqual(b.download(live.id),input(128*1024).media);
});

test("periodic expiry returns idle storage without an incoming request",async t=>{
  let time=0;
  const path=file(t);
  const queue=openQueue(path,echo,{now:()=>time,retentionMs:25});
  t.after(()=>queue.close());
  const initial=statSync(path).size;
  queue.tenantScope("a").submit("once",input(256*1024));
  assert.ok(statSync(path).size>initial);
  time=25;
  for (let i=0;i<100 && statSync(path).size>initial;i++)
    await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(statSync(path).size,initial);
  assert.equal(queue.capacity().jobs,0);
});

test("receipt delivery is opt-in, supervisor-only and replayable until acknowledged",async t=>{
  let time=100;
  const path=file(t);
  const policy={now:()=>time,receiptRetentionMs:5000,maxReceipts:1,microsPerGiBHour:100,microsPerGiBRead:200};
  let queue=openQueue(path,echo,policy);
  const a=queue.tenantScope("a");
  assert.equal(a.pendingReceipts,undefined);
  const media=Buffer.from("private media payload");
  const {id}=a.submit("secret-token",{media,ranges:[[0,2]]});
  assert.equal(queue.acknowledgeReceipt(id),false);
  assert.deepEqual(queue.pendingReceipts(),[]);
  await a.run(id);
  a.download(id);
  time+=10;
  const final=a.read(id);
  assert.throws(()=>queue.tenantScope("b").purge(id),{code:"NOT_FOUND"});
  a.purge(id);
  assert.equal(queue.capacity().retainedBytes,0);
  assert.throws(()=>a.submit("next",input()),{code:"GLOBAL_QUOTA"});
  const [receipt]=queue.pendingReceipts();
  assert.deepEqual(receipt,{version:1,tenant:"a",...final,closedAt:110,deadline:5110,reason:"purged"});
  assert.doesNotMatch(JSON.stringify(receipt),/secret-token|private media payload|hash|spec/);
  queue.close();
  queue=openQueue(path,echo,{now:()=>time});
  assert.deepEqual(queue.pendingReceipts(),[receipt]);
  assert.equal(queue.acknowledgeReceipt(id),true);
  assert.equal(queue.acknowledgeReceipt(id),false);
  const b=queue.tenantScope("b");
  b.purge(b.submit("next",input()).id);
  assert.deepEqual(queue.pendingReceipts(),[]);
  queue.close();
});

test("receipt deadline starts at logical expiry even after downtime and interrupted attempts remain partial",t=>{
  const path=file(t);
  let time=10;
  const policy={now:()=>time,retentionMs:1000,receiptRetentionMs:2000};
  let queue=openQueue(path,echo,policy);
  const {id}=queue.tenantScope("a").submit("once",input());
  queue.close();
  const db=new DatabaseSync(path);
  db.exec("UPDATE jobs SET state='running',attempts=1");
  db.close();
  time=2500;
  queue=openQueue(path,echo,{now:()=>time});
  const [receipt]=queue.pendingReceipts();
  assert.equal(receipt.id,id);
  assert.equal(receipt.reason,"expired");
  assert.equal(receipt.usage.retainedByteMs,4000);
  assert.equal(receipt.usage.partial,true);
  assert.equal(receipt.deadline,3010);
  assert.equal(queue.capacity().jobs,0);
  time=3010;
  assert.deepEqual(queue.pendingReceipts(),[]);
  queue.close();
  const check=new DatabaseSync(path);
  assert.equal(check.prepare("SELECT count(*) AS n FROM usage_receipts").get().n,0);
  check.close();
});

test("late output is discarded, worker settlement counts once and storage stops at expiry",async()=>{
  let time=0;
  const gate=Promise.withResolvers();
  const queue=openQueue(":memory:",async()=>gate.promise,{now:()=>time,retentionMs:1000,receiptRetentionMs:5000});
  const owner=queue.tenantScope("a");
  const {id}=owner.submit("one",input());
  const pending=owner.run(id);
  time=1000;
  assert.deepEqual(queue.pendingReceipts(),[]);
  time=1100;
  gate.resolve(Buffer.from("late"));
  await assert.rejects(pending,{code:"NOT_FOUND"});
  const [receipt]=queue.pendingReceipts();
  assert.equal(receipt.workerMs,1100);
  assert.equal(receipt.state,"cancelled");
  assert.equal(receipt.outputBytes,null);
  assert.equal(receipt.usage.retainedByteMs,4000);
  assert.equal(receipt.costMicros.worker,11);
  assert.equal(queue.sweep(),0);
  assert.deepEqual(queue.pendingReceipts(),[receipt]);
  queue.close();
});

test("receipt reservation rolls back at database capacity and purge is atomic with finalization",t=>{
  const path=file(t);
  const policy={receiptRetentionMs:10000,maxDatabaseBytes:128*1024,maxReceipts:1};
  let queue=openQueue(path,echo,policy);
  const a=queue.tenantScope("a");
  assert.throws(()=>a.submit("big",input(MiB)),{code:"DATABASE_LIMIT"});
  const {id}=a.submit("one",input());
  queue.close();
  const db=new DatabaseSync(path);
  db.exec("CREATE TRIGGER stop_delete BEFORE DELETE ON jobs BEGIN SELECT RAISE(ABORT,'interrupted'); END");
  db.close();
  queue=openQueue(path,echo,policy);
  assert.throws(()=>queue.tenantScope("a").purge(id),/interrupted/);
  assert.deepEqual(queue.pendingReceipts(),[]);
  assert.equal(queue.capacity().retainedBytes,4);
  queue.close();
  const restore=new DatabaseSync(path);
  restore.exec("DROP TRIGGER stop_delete");
  restore.close();
  queue=openQueue(path,echo,policy);
  queue.tenantScope("a").purge(id);
  assert.equal(queue.pendingReceipts().length,1);
  assert.equal(queue.capacity().jobs,0);
  queue.close();
});

test("receipt capacity returns after the deadline and does not change token replay or old job policy",t=>{
  const path=file(t);
  let time=0;
  let queue=openQueue(path,echo,{now:()=>time});
  const old=queue.tenantScope("a").submit("old",input());
  queue.close();
  queue=openQueue(path,echo,{now:()=>time,receiptRetentionMs:500,maxReceipts:1});
  const a=queue.tenantScope("a");
  a.purge(old.id);
  const {id}=a.submit("one",input());
  assert.equal(a.submit("one",input()).id,id);
  a.purge(id);
  time=499;
  assert.throws(()=>a.submit("new",input()),{code:"GLOBAL_QUOTA"});
  time=500;
  assert.notEqual(a.submit("new",input()).id,id);
  assert.deepEqual(queue.pendingReceipts(),[]);
  queue.close();
  for (const receiptRetentionMs of [-1,0.5,86400001])
    assert.throws(()=>openQueue(path,echo,{receiptRetentionMs}),{code:"RECEIPT_RETENTION_LIMIT"});
  for (const maxReceipts of [0,4097,Infinity])
    assert.throws(()=>openQueue(path,echo,{maxReceipts}),{code:"RECEIPT_LIMIT"});
});

test("SIGKILL between receipt delivery and acknowledgement replays the same estimate only once in reconciliation",async t=>{
  const {spawnSync}=await import("node:child_process");
  const {reconcile}=await import("./reconcile.mjs");
  const path=file(t);
  const child=spawnSync(process.execPath,["--input-type=module","-e",`
    import {openQueue} from "${new URL("queue.mjs",import.meta.url)}";
    import {writeSync} from "node:fs";
    let at=100;
    const queue=openQueue(process.argv[1],async({media})=>{at+=500;return media;},
      {now:()=>at,receiptRetentionMs:60000});
    const owner=queue.tenantScope("alpha");
    const {id}=owner.submit("once",{media:Buffer.from("take"),ranges:[[0,1]]});
    await owner.run(id);
    owner.download(id);
    owner.purge(id);
    writeSync(1,JSON.stringify(queue.pendingReceipts()));
    process.kill(process.pid,"SIGKILL");
  `,path],{encoding:"utf8",timeout:5000});
  assert.equal(child.signal,"SIGKILL",child.stderr);
  const first=JSON.parse(child.stdout);
  const queue=openQueue(path,echo,{now:()=>700});
  t.after(()=>queue.close());
  const second=queue.pendingReceipts();
  assert.deepEqual(second,first);
  assert.equal(queue.capacity().jobs,0);
  const {id,tenant}=first[0];
  const statement=[{id,tenant,providerMicros:7}];
  assert.deepEqual(reconcile([...first,...second],statement,[{id,tenant}]),{
    complete:true,matched:1,partial:0,missingCosts:0,missingReceipts:0,unexpectedReceipts:0,unexpectedCosts:0,replayed:1,
    estimatedMicros:5,providerMicros:7,differenceMicros:2,absoluteErrorMicros:2
  });
  assert.equal(queue.acknowledgeReceipt(id),true);
  assert.deepEqual(queue.pendingReceipts(),[]);
});

test("cost comparison excludes incomplete rows, detects drift without netting and rejects ambiguity",async()=>{
  const {reconcile}=await import("./reconcile.mjs");
  const queue=openQueue(":memory:",echo,{receiptRetentionMs:5000});
  for (const tenant of ["a","b"]) {
    const owner=queue.tenantScope(tenant);
    owner.purge(owner.submit("once",input()).id);
  }
  const [a,b]=queue.pendingReceipts();
  queue.close();
  const cost={id:a.id,tenant:a.tenant,providerMicros:7};
  const other={id:b.id,tenant:b.tenant,providerMicros:3};
  const changed={...a,costMicros:{...a.costMicros,worker:10},estimatedMicros:10};
  const admissions=[a,b].map(({id,tenant})=>({id,tenant}));
  const result=reconcile([changed,b],[cost,other],admissions);
  assert.equal(result.differenceMicros,0);
  assert.equal(result.absoluteErrorMicros,6);
  assert.equal(reconcile([],[],[]).complete,false);
  const partial={...a,usage:{...a.usage,partial:true}};
  assert.deepEqual(reconcile([partial,b],[cost],admissions),{complete:false,matched:0,partial:1,missingCosts:1,missingReceipts:0,
    unexpectedReceipts:0,unexpectedCosts:0,replayed:0,estimatedMicros:0,providerMicros:0,differenceMicros:0,absoluteErrorMicros:0});
  assert.equal(reconcile([a],[cost,other],[admissions[0]]).unexpectedCosts,1);
  assert.equal(reconcile([a,b],[cost],[admissions[0]]).unexpectedReceipts,1);
  const lost=reconcile([a],[cost],admissions);
  assert.equal(lost.complete,false);
  assert.equal(lost.missingReceipts,1);
  assert.equal(lost.missingCosts,1);
  assert.throws(()=>reconcile([a],[cost]),{code:"INVALID_BATCH"});
  assert.throws(()=>reconcile([a],[cost],[a,a]),{code:"INVALID_ADMISSION"});
  assert.throws(()=>reconcile([a,changed],[cost],admissions),{code:"CONFLICTING_RECEIPT"});
  assert.throws(()=>reconcile([a],[cost,cost],admissions),{code:"DUPLICATE_COST"});
  assert.throws(()=>reconcile([a],[{...cost,tenant:"other"}],admissions),{code:"TENANT_MISMATCH"});
  assert.throws(()=>reconcile([a],[{...cost,providerMicros:-1}],admissions),{code:"INVALID_STATEMENT"});
  assert.throws(()=>reconcile([a,b],[{...cost,providerMicros:Number.MAX_SAFE_INTEGER},other],admissions),{code:"TOTAL_OVERFLOW"});
});

test("admission pressure leaves room to finalize every accepted job and drain multiple receipt pages",t=>{
  const queue=openQueue(file(t),echo,{receiptRetentionMs:86400000,maxDatabaseBytes:512*1024,
    maxJobs:4096,maxRetainedBytes:2**40});
  t.after(()=>queue.close());
  const jobs=new Map();
  for (let i=0;i<1000;i++) {
    const owner=queue.tenantScope(String(i).padStart(80,"a"));
    try { jobs.set(owner.submit("x",input(500)).id,owner); }
    catch (error) { assert.equal(error.code,"DATABASE_LIMIT"); break; }
  }
  assert.ok(jobs.size>100 && jobs.size<1000);
  for (const [id,owner] of jobs) owner.purge(id);
  assert.equal(queue.capacity().jobs,0);
  while (jobs.size) {
    const batch=queue.pendingReceipts();
    assert.equal(batch.length,Math.min(100,jobs.size));
    for (const {id} of batch) {
      assert.ok(jobs.delete(id));
      assert.ok(queue.acknowledgeReceipt(id));
    }
  }
  assert.deepEqual(queue.pendingReceipts(),[]);
});
