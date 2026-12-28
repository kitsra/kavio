import test from "node:test";
import assert from "node:assert/strict";
import { openQueue } from "./queue.mjs";
import { createJobHandler } from "./handler.mjs";

function setup(t,worker=async({media})=>media,options) {
  const queue=openQueue(":memory:",worker);
  t.after(()=>queue.close());
  const api=createJobHandler(queue,options);
  const a=api.issue("a"), b=api.issue("b");
  function send(key,method,path,body,extra={}) {
    const headers={authorization:"Bearer "+key,...(body && {
      "content-type":"video/mp4","x-kavio-ranges":"[[0,5]]","idempotency-key":"once"
    }),...extra};
    return api.handle(new Request("https://local.invalid/jobs"+path,{method,headers,body,duplex:"half"}));
  }
  return {...api,send,a,b};
}

test("authenticated requests scope every operation and never return tenant or credential data",async t=>{
  const {send,a,b,issue,revoke}=setup(t);
  const submit=await send(a,"POST","","source");
  assert.equal(submit.status,200);
  assert.match(submit.headers.get("cache-control"),/no-store/);
  const job=await submit.json();
  const path="/"+job.id;
  assert.equal(job.state,"queued");
  for (const field of ["tenant","token","media","hash","spec"]) assert.ok(!(field in job));
  assert.equal((await (await send(a,"POST","","source")).json()).id,job.id);
  assert.equal((await send(a,"POST","","changed")).status,409);
  assert.equal((await send(a,"POST","?tenant=b","source")).status,400);
  assert.equal((await send(a,"POST","","source",{"x-tenant-id":"b"})).status,400);
  for (const [method,suffix] of [["GET",""],["POST","/run"],["POST","/cancel"],["GET","/output"],["DELETE",""]]) {
    const response=await send(b,method,path+suffix);
    assert.equal(response.status,404);
    assert.deepEqual(await response.json(),{error:"NOT_FOUND"});
  }
  assert.equal((await (await send(a,"POST",path+"/run")).json()).state,"completed");
  assert.equal((await send(b,"GET",path+"/output")).status,404);
  assert.equal(await (await send(a,"GET",path+"/output")).text(),"source");
  revoke(a);
  assert.equal((await send(a,"GET",path)).status,401);
  assert.equal((await send("unknown","GET",path)).status,401);
  const replacement=issue("a");
  assert.equal((await send(replacement,"DELETE",path)).status,204);
  assert.equal((await send(replacement,"GET",path)).status,404);
});

test("bounded uploads recheck revocation after streaming and release capacity on errors",async t=>{
  const {send,a,b,revoke,issue}=setup(t,undefined,{maxUploads:1});
  let stream;
  const body=new ReadableStream({start(controller){stream=controller;}});
  const pending=send(a,"POST","",body);
  assert.equal((await send(b,"POST","","source")).status,409);
  revoke(a);
  stream.enqueue(Buffer.from("source"));
  stream.close();
  assert.equal((await pending).status,401);
  assert.equal((await send(issue("a"),"POST","","different")).status,200);
  assert.equal((await send(b,"POST","","x",{"content-length":"16777217"})).status,413);
  assert.equal((await send(b,"POST","","x",{"content-length":"5"})).status,400);
  assert.equal((await send(b,"POST","","x",{"x-kavio-ranges":"{"})).status,400);
  const large=new ReadableStream({start(c){c.enqueue(Buffer.alloc(16*1024*1024));c.enqueue(Buffer.of(0));c.close();}});
  assert.equal((await send(b,"POST","",large)).status,413);
  const path="/"+(await (await send(b,"POST","","x")).json()).id;
  assert.equal((await (await send(b,"POST",path+"/cancel")).json()).state,"cancelled");
});

test("expired sessions cannot receive worker results or renew themselves",async t=>{
  let time=0;
  const {send,issue}=setup(t,async({media})=>{time+=100;return media;},{now:()=>time});
  const key=issue("first",100);
  const path="/"+(await (await send(key,"POST","","abc")).json()).id;
  assert.equal((await send(key,"POST",path+"/run")).status,401);
  assert.equal((await send(key,"GET",path+"/output")).status,401);
  assert.equal(await (await send(issue("first"),"GET",path+"/output")).text(),"abc");
});

test("a stalled upload times out and releases its slot",async t=>{
  const {send,a}=setup(t,undefined,{maxUploads:1,uploadTimeoutMs:20});
  let cancelled=false;
  const stream=new ReadableStream({cancel(){cancelled=true;}});
  assert.equal((await send(a,"POST","",stream)).status,408);
  assert.equal(cancelled,true);
  assert.equal((await send(a,"POST","","source")).status,200);
});
