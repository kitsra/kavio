import test from "node:test";
import assert from "node:assert/strict";
import { credentials } from "./tls-fixture.mjs";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Agent, createServer, request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fixtures,verify } from "../../benchmarks/agent-editing/cuts.mjs";
import { dockerWorker } from "./docker.mjs";
import { createMtlsJobHandler } from "./handler.mjs";
import { openQueue } from "./queue.mjs";

test("mTLS binds permissions to each leaf across requests, uploads and render attempts",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"kavio-tls-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const keys=credentials(dir);
  const a=new X509Certificate(keys.a.cert), b=new X509Certificate(keys.b.cert);
  const docker=process.env.KAVIO_JOB_IMAGE && dockerWorker(process.env.KAVIO_JOB_IMAGE);
  if (docker) fixtures(dir,{audioClock:true});
  let onRun, onUpload, time=Date.now();
  const queue=openQueue(":memory:",async (input,signal)=>{
    onRun?.();
    return docker ? docker(input,signal) : input.media;
  });
  t.after(()=>queue.close());
  const api=createMtlsJobHandler(queue,{now:()=>time});
  const server=createServer({...keys.server,requestCert:true,rejectUnauthorized:true},async (req,res)=>{
    const upload=req.url==="/jobs" && req.method==="POST";
    const pending=api.handle(new Request("https://local.invalid"+req.url,{
      method:req.method,headers:req.headers,duplex:"half",body:upload ? Readable.toWeb(req) : undefined
    }),req.socket);
    if (upload) onUpload?.();
    const response=await pending;
    res.writeHead(response.status,Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close();});
  const agent=new Agent({keepAlive:true});
  t.after(()=>agent.destroy());
  const media=docker ? readFileSync(join(dir,"0.mp4")) : Buffer.from("source");
  function send(client,method,path="",extra={}) {
    const body=method==="POST" && !path ? media : undefined;
    const headers={...(body && {"content-type":"video/mp4","x-kavio-ranges":"[[18,12],[0,9]]",
      "idempotency-key":"once"}),...extra};
    return new Promise((resolve,reject)=>{
      const req=request({...client,agent,host:"127.0.0.1",port:server.address().port,
        method,path:"/jobs"+path,headers},res=>{
        const chunks=[];
        res.on("data",chunk=>chunks.push(chunk));
        res.on("end",()=>resolve({status:res.statusCode,body:Buffer.concat(chunks)}));
        res.on("error",reject);
      });
      req.on("error",reject);
      req.end(body);
    });
  }
  const all=["submit","read","run","cancel","output","purge"];
  await assert.rejects(send({ca:keys.a.ca},"POST"),/certificate required|socket hang up|reset/i);
  assert.throws(()=>api.grant(a,"first",["admin"]));
  assert.throws(()=>api.grant(new X509Certificate(keys.a.ca),"first",all));
  assert.equal((await send(keys.a,"POST","",{"x-client-cert":b.fingerprint256})).status,401);
  api.grant(a,"first",all);
  api.grant(b,"second",all);
  assert.equal((await send(keys.a,"POST","",{authorization:"Bearer bogus"})).status,401);
  onUpload=()=>api.grant(a,"second",all);
  assert.equal((await send(keys.a,"POST")).status,401);
  onUpload=undefined;
  api.grant(a,"first",all);
  const job=JSON.parse((await send(keys.a,"POST")).body);
  assert.equal(job.state,"queued");
  const path="/"+job.id;
  api.grant(a,"first",["read"]);
  assert.equal((await send(keys.a,"GET",path)).status,200);
  for (const [method,suffix] of [["POST",""],["POST",path+"/run"],["POST",path+"/cancel"],
    ["DELETE",path],["GET",path+"/output"]]) {
    assert.equal((await send(keys.a,method,suffix)).status,403);
    if (suffix) assert.equal((await send(keys.b,method,suffix)).status,404);
  }
  api.grant(a,"first",["run"]);
  assert.equal((await send(keys.a,"GET",path)).status,403);
  onRun=()=>api.revoke(a);
  assert.equal((await send(keys.a,"POST",path+"/run")).status,401);
  assert.equal((await send(keys.a,"GET",path)).status,401);
  assert.equal((await send(keys.b,"GET",path+"/output")).status,404);
  api.grant(a,"first",["output"],100);
  const output=await send(keys.a,"GET",path+"/output");
  assert.equal(output.status,200);
  if (docker) {
    const file=join(dir,"out.mp4");
    writeFileSync(file,output.body);
    assert.equal(verify(file,[[0,18,12],[0,0,9]],false,{audioClock:true}),21);
  } else assert.deepEqual(output.body,media);
  time+=100;
  assert.equal((await send(keys.a,"GET",path+"/output")).status,401);
  api.grant(a,"first",["purge"]);
  assert.equal((await send(keys.a,"DELETE",path)).status,204);
});

test("two supervisors rotate independently on reused TLS connections without renewing authority",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"kavio-rotation-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const keys=credentials(dir);
  const [old,next,other]=[keys.a,keys.next,keys.b].map(k=>new X509Certificate(k.cert));
  let time=Date.now();
  const agent=new Agent({keepAlive:true,maxSockets:1});
  t.after(()=>agent.destroy());
  async function listener() {
    const queue=openQueue(":memory:",async input=>input.media);
    t.after(()=>queue.close());
    const api=createMtlsJobHandler(queue,{now:()=>time});
    const {id}=queue.tenantScope("first").submit("rotation",{ranges:[[0,1]],media:Buffer.from("source")});
    api.grant(old,"first",["read"],1000);
    api.grant(other,"second",["read"]);
    const server=createServer({...keys.server,requestCert:true,rejectUnauthorized:true},async (req,res)=>{
      const result=await api.handle(new Request("https://local.invalid"+req.url),req.socket);
      res.writeHead(result.status);
      res.end(Buffer.from(await result.arrayBuffer()));
    });
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    t.after(()=>{server.closeAllConnections();server.close();});
    function check(client,status,suffix="",reuse=false) {
      return new Promise((resolve,reject)=>{
        const req=request({...client,agent,host:"127.0.0.1",port:server.address().port,
          path:"/jobs/"+id+suffix},res=>{
          res.on("error",reject);
          res.on("end",()=>resolve({status:res.statusCode,reused:req.reusedSocket}));
          res.resume();
        });
        req.on("error",reject);
        req.end();
      }).then(result=>{
        assert.equal(result.status,status);
        if (reuse) assert.equal(result.reused,true);
      });
    }
    return {api,check};
  }
  const first=await listener(), second=await listener();
  for (const {api,check} of [first,second]) {
    assert.throws(()=>api.rotate(old,old));
    assert.throws(()=>api.rotate(old,other));
    assert.throws(()=>api.rotate(old,new X509Certificate(keys.a.ca)));
    await check(keys.a,200);
    await check(keys.next,401);
    await check(keys.b,404);
  }
  time+=600;
  first.api.rotate(old,next);
  await first.check(keys.a,401,"",true);
  await first.check(keys.next,200,"",true);
  await second.check(keys.a,200,"",true);
  await second.check(keys.next,401,"",true);
  second.api.rotate(old,next);
  for (const {api,check} of [first,second]) {
    assert.throws(()=>api.rotate(old,next));
    await check(keys.a,401,"",true);
    await check(keys.next,200,"",true);
    await check(keys.next,403,"/output");
    await check(keys.b,404);
  }
  first.api.revoke(next);
  await first.check(keys.next,401,"",true);
  await second.check(keys.next,200,"",true);
  time+=400;
  await second.check(keys.next,401,"",true);
  assert.throws(()=>second.api.rotate(next,old));
});
