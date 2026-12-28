import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openQueue } from "./queue.mjs";
import { createJobHandler } from "./handler.mjs";

const input = {media:Buffer.from("take"),ranges:[[0,1]]};

test("restart after SIGKILL preserves cancellation and allows an unrelated interrupted job to retry", async t=>{
  const dir=mkdtempSync(join(tmpdir(),"kavio-cancel-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,"queue.db");
  // Kill during the abort callback, before the cancel call can return.
  // A second tenant's interrupted render is a retryable control.
  const child=spawnSync(process.execPath,["--input-type=module","-e",`
    import {openQueue} from "${new URL("queue.mjs",import.meta.url)}";
    let at=100;
    const queue=openQueue(process.argv[1],(_,signal)=>new Promise(()=>{
      signal.addEventListener("abort",()=>process.kill(process.pid,"SIGKILL"),{once:true});
    }),{now:()=>at});
    const input={media:Buffer.from("take"),ranges:[[0,1]]};
    const owner=queue.tenantScope("owner"), other=queue.tenantScope("other");
    const id=owner.submit("once",input).id;
    owner.run(id);
    other.run(other.submit("once",input).id);
    at=150;
    owner.cancel(id);
  `,path],{encoding:"utf8",timeout:5000});
  assert.equal(child.signal,"SIGKILL",child.stderr);
  let executions=0;
  const queue=openQueue(path,async({media})=>{executions++; return media;},{now:()=>1000});
  t.after(()=>queue.close());
  const owner=queue.tenantScope("owner"), other=queue.tenantScope("other");
  const cancelled=owner.submit("once",input);
  assert.equal(cancelled.state,"cancelled");
  assert.equal(cancelled.usage.partial,true);
  assert.equal(cancelled.usage.retainedByteMs,200);
  assert.equal(queue.capacity().retainedBytes,input.media.length);
  assert.equal((await owner.run(cancelled.id)).state,"cancelled");
  assert.throws(()=>owner.download(cancelled.id),{code:"NO_OUTPUT"});
  assert.equal(executions,0);
  const retry=other.submit("once",input);
  assert.equal(retry.state,"failed");
  assert.equal((await other.run(retry.id)).attempts,2);
  assert.deepEqual(other.download(retry.id),input.media);
  assert.equal(executions,1);
});

test("HTTP cancellation releases stored media once while the worker is draining",async t=>{
  let at=100;
  const gate=Promise.withResolvers();
  const queue=openQueue(":memory:",async()=>gate.promise,{now:()=>at});
  const owner=queue.tenantScope("a");
  const {id}=owner.submit("once",input);
  const pending=owner.run(id);
  t.after(async()=>{ gate.resolve(Buffer.from("late")); await pending; queue.close(); });
  const api=createJobHandler(queue);
  const auth="Bearer "+api.issue("a");
  const cancel=()=>api.handle(new Request("https://local.invalid/jobs/"+id+"/cancel",
    {method:"POST",headers:{authorization:auth}}));
  at=110;
  assert.equal((await (await cancel()).json()).state,"running");
  assert.equal(queue.capacity().retainedBytes,0);
  assert.equal(queue.capacity().reservedBytes,0);
  assert.equal(queue.capacity().active,1);
  assert.throws(()=>owner.purge(id),{code:"BUSY"});
  await assert.rejects(owner.run(owner.submit("next",input).id),{code:"BUSY"});
  at=120;
  assert.equal((await (await cancel()).json()).usage.retainedByteMs,40);
  at=130;
  gate.resolve(Buffer.from("late"));
  const result=await pending;
  assert.equal(result.state,"cancelled");
  assert.equal(result.workerMs,30);
  assert.equal(result.usage.retainedByteMs,40);
  assert.equal(result.usage.partial,false);
  assert.throws(()=>owner.download(id),{code:"NO_OUTPUT"});
});

test("cancellation during timeout cleanup wins over a retryable worker failure",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const gate=Promise.withResolvers();
  let signal;
  const queue=openQueue(":memory:",async(_,s)=>{signal=s;return gate.promise;});
  const owner=queue.tenantScope("a");
  const {id}=owner.submit("once",input);
  const pending=owner.run(id);
  t.mock.timers.tick(60000);
  assert.equal(signal.reason,"timeout");
  owner.cancel(id);
  gate.reject(Error("worker stopped"));
  assert.equal((await pending).state,"cancelled");
  assert.equal((await owner.run(id)).attempts,1);
  assert.equal(queue.capacity().retainedBytes,0);
  queue.close();
});

test("expiry during cancellation keeps the token reserved until late output is discarded",async()=>{
  let now=0;
  const gate=Promise.withResolvers();
  const queue=openQueue(":memory:",async()=>gate.promise,{now:()=>now,retentionMs:1000});
  const owner=queue.tenantScope("a");
  const {id}=owner.submit("once",input);
  const pending=owner.run(id);
  owner.cancel(id);
  now=1000;
  assert.equal(queue.sweep(),0);
  assert.throws(()=>owner.read(id),{code:"NOT_FOUND"});
  assert.throws(()=>owner.submit("once",input),{code:"NOT_FOUND"});
  gate.resolve(Buffer.from("late"));
  await assert.rejects(pending,{code:"NOT_FOUND"});
  assert.equal(queue.capacity().jobs,0);
  assert.notEqual(owner.submit("once",input).id,id);
  queue.close();
});
