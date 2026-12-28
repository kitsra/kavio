import { createServer, request } from "node:https";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { openQueue } from "./queue.mjs";
import { createManagedJobHandler } from "./handler.mjs";
import { signGrantPolicy } from "./grant-policy.mjs";
import { credentials } from "./tls-fixture.mjs";
import { createGrantDelivery, createGrantListener } from "./grant-transport.mjs";
import { drill, supervisor } from "./grant-drill.mjs";

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),"kavio-grant-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const keys=credentials(dir,{fleet:true});
  const pem=k=>Object.fromEntries(Object.entries(k).map(([field,b])=>[field,b.toString()]));
  const {publicKey,privateKey}=generateKeyPairSync("ed25519");
  const publicPem=publicKey.export({format:"pem",type:"spki"});
  const privatePem=privateKey.export({format:"pem",type:"pkcs8"});
  const clients={publicPem,privatePem,issuer:pem(keys.issuer),replacement:pem(keys.replacement),a:pem(keys.a),next:pem(keys.next)};
  const servers=[keys.server,keys.second].map(k=>({publicPem,server:pem(k),issuerCert:clients.issuer.cert}));
  return {clients,servers};
}

test("pinned grant transport rotates and revokes across two HTTPS supervisors",async t=>{
  const {clients,servers}=setup(t);
  const nodes=[],rotations=[];
  for(const config of servers) {
    const {close,rotateIssuer,...node}=await supervisor(config);
    rotations.push(()=>rotateIssuer(clients.issuer.cert,clients.replacement.cert));
    t.after(close);
    nodes.push({...node,serverCert:config.server.cert,hostname:"127.0.0.1"});
  }
  assert.throws(()=>createGrantDelivery({...clients.issuer,targets:new Map([["a",nodes[0]],["b",nodes[0]]])}));
  const channel=createGrantDelivery({...clients.issuer,targets:new Map([["a",nodes[0]]])});
  await assert.rejects(channel.deliver("a",{},AbortSignal.abort()));
  await assert.rejects(channel.deliver("unknown",{}));
  await assert.rejects(channel.deliver("a",{payload:"x".repeat(1100000)}));
  t.diagnostic(JSON.stringify(await drill({...clients,nodes},i=>rotations[i]())));
});

const image=process.env.KAVIO_GRANT_DRILL_IMAGE;
// Each guest gets only its own disposable credentials over stdin. No host
// mounts, published ports, external routes or shared signing-key volume.
const bootstrap=`
import {writeFileSync} from "node:fs";
import {createInterface} from "node:readline";
const lines=createInterface({input:process.stdin})[Symbol.asyncIterator]();
const read=async()=>JSON.parse((await lines.next()).value);
const {files,role,config}=await read();
for(const [file,source] of files) writeFileSync("/tmp/"+file,source);
const {supervisor,drill}=await import("/tmp/grant-drill.mjs");
if(role==="issuer") {
  const result=await drill(config,async index=>{
    console.log(JSON.stringify({rotate:index}));
    if(await read()!==index) throw Error("Rotation was not acknowledged");
  });
  console.log(JSON.stringify(result));
} else {
  const node=await supervisor(config,"0.0.0.0");
  console.log(JSON.stringify(node));
  node.rotateIssuer(config.issuerCert,await read());
  console.log(JSON.stringify({rotated:true}));
}
`;
test("issuer and two supervisors complete the rollout on an internal Docker network",
  {skip:!image,timeout:60000},async t=>{
  assert.match(image,/^sha256:[a-f0-9]{64}$/);
  const {clients,servers}=setup(t);
  const network="kavio-grants-"+randomUUID();
  const docker=(...args)=>execFileSync("docker",args,{timeout:10000,stdio:"pipe"});
  const files=["grant-drill","grant-issuer","grant-transport","grant-policy","handler","queue","usage"].map(name=>
    [name+".mjs",readFileSync(new URL(name+".mjs",import.meta.url),"utf8")]);
  const names=[],rotations=[];
  async function guest(role,config) {
    const name=network+"-"+role;
    names.push(name);
    const child=spawn("docker",["run","--rm","--pull=never","--name",name,"--network",network,
      "--network-alias",role,"--read-only","--cap-drop=ALL","--security-opt=no-new-privileges",
      "--user=1000:1000","--tmpfs=/tmp:rw,noexec,size=16m,mode=1777","-i","--entrypoint=node",
      image,"--input-type=module","-e",bootstrap],{stdio:["pipe","pipe","inherit"],timeout:45000});
    const done=once(child,"close");
    const output=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    const send=value=>child.stdin.write(JSON.stringify(value)+"\n");
    const receive=async()=>{
      const line=await output.next();
      if(line.done) throw Error("Grant guest stopped before reporting");
      return JSON.parse(line.value);
    };
    send({role,files,config});
    if(role!=="issuer") {
      rotations.push(async()=>{
        send(clients.replacement.cert);
        assert.deepEqual(await receive(),{rotated:true});
        child.stdin.end();
      });
      return receive();
    }
    for (const index of [0,1]) {
      assert.deepEqual(await receive(),{rotate:index});
      await rotations[index]();
      send(index);
    }
    child.stdin.end();
    const report=await receive();
    assert.equal((await done)[0],0);
    return report;
  }
  docker("network","create","--internal",network);
  try {
    const nodes=[];
    for(const [index,config] of servers.entries()) {
      const hostname=index?"second":"host";
      const result=await guest(hostname,config);
      nodes.push({...result,hostname,serverCert:config.server.cert});
    }
    const report=await guest("issuer",{...clients,nodes});
    assert.deepEqual(report.revoked,[401,401]);
    t.diagnostic(JSON.stringify(report));
  } finally {
    for(const name of names) {
      try { docker("rm","-f",name); } catch { /* --rm removed exited guests */ }
    }
    docker("network","rm",network);
  }
});

test("control listener refuses a job identity and malformed requests before installation",async t=>{
  const {clients,servers}=setup(t);
  const {server,issuerCert}=servers[0];
  let installs=0;
  const listener=createGrantListener({install:()=>{installs++;return {ready:false};}},{...server,issuerCert});
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  t.after(()=>{listener.closeAllConnections();listener.close();});
  function put({credentials=clients.issuer,path="/v1/service-grants",body="{}",extra={}}={}) {
    return new Promise((resolve,reject)=>{
      const req=request({...credentials,hostname:"127.0.0.1",port:listener.address().port,agent:false,
        method:"PUT",path,headers:{"content-length":Buffer.byteLength(body),"content-type":"application/json",...extra},
        signal:AbortSignal.timeout(3000)},res=>{
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error",reject);
      req.end(body);
    });
  }
  assert.equal(await put({credentials:clients.a,extra:{"x-client-cert":"issuer"}}),403);
  assert.equal(await put({path:"/jobs"}),404);
  assert.equal(await put({body:"{"}),400);
  assert.equal(await put({extra:{"content-type":"text/plain"}}),400);
  assert.equal(await put({extra:{"content-encoding":"gzip"}}),400);
  assert.equal(await put({extra:{"content-length":1100000}}),400);
  assert.equal(installs,0);
  assert.equal(await put(),200);
  assert.equal(installs,1);
});

test("issuer refuses redirects and oversized acknowledgements and aborts a pending request",async t=>{
  const {clients,servers}=setup(t);
  const {server}=servers[0];
  let requests=0;
  const listener=createServer({...server,requestCert:true,rejectUnauthorized:true},(req,res)=>{
    req.resume();
    requests++;
    if (requests===1) res.writeHead(307,{location:"/other"}).end();
    if (requests===2) res.writeHead(200,{"content-type":"application/json","content-length":1025}).end(" ".repeat(1025));
    // The third request deliberately receives no response.
  });
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  t.after(()=>{listener.closeAllConnections();listener.close();});
  const target={hostname:"127.0.0.1",port:listener.address().port,serverCert:server.cert};
  const {deliver}=createGrantDelivery({...clients.issuer,targets:new Map([["a",target]])});
  await assert.rejects(deliver("a",{}));
  assert.equal(requests,1);
  await assert.rejects(deliver("a",{}));
  const pending=once(listener,"request",{signal:AbortSignal.timeout(3000)});
  const controller=new AbortController();
  const rejected=assert.rejects(deliver("a",{},controller.signal));
  await pending;
  controller.abort();
  await rejected;
  assert.equal(requests,3);
});

test("issuer rotation rejects stale pins and interrupts an authorized upload before install",async t=>{
  const {clients,servers}=setup(t);
  const {server,issuerCert}=servers[0];
  const next=clients.replacement.cert;
  let installs=0;
  const listener=createGrantListener({install:()=>({count:++installs})},{...server,issuerCert});
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  t.after(()=>{listener.closeAllConnections();listener.close();});
  const target={hostname:"127.0.0.1",port:listener.address().port,serverCert:server.cert};
  const send=credentials=>createGrantDelivery({...credentials,targets:new Map([["a",target]])}).deliver("a",{});
  for (const invalid of [issuerCert,server.cert,server.ca,"invalid"]) {
    assert.throws(()=>listener.rotateIssuer(issuerCert,invalid));
  }
  assert.throws(()=>listener.rotateIssuer(clients.a.cert,next));
  assert.deepEqual(await send(clients.issuer),{count:1});
  await assert.rejects(send(clients.replacement));

  const signal=AbortSignal.timeout(5000);
  const received=once(listener,"request",{signal});
  const req=request({...clients.issuer,hostname:target.hostname,port:target.port,agent:false,
    signal,method:"PUT",path:"/v1/service-grants",
    headers:{"content-length":2,"content-type":"application/json"}});
  const response=once(req,"response");
  req.write("{");
  await received;
  listener.rotateIssuer(issuerCert,next);
  req.end("}");
  const [res]=await response;
  res.resume();
  assert.equal(res.statusCode,403);
  assert.throws(()=>listener.rotateIssuer(issuerCert,clients.a.cert));
  assert.throws(()=>listener.rotateIssuer(next,issuerCert));
  await assert.rejects(send(clients.issuer));
  assert.deepEqual(await send(clients.replacement),{count:2});
});

test("managed listener rejects old startup pins and retired issuers after a supervisor crash",async t=>{
  const {clients,servers}=setup(t);
  const {server,issuerCert,publicPem}=servers[0];
  const next=clients.replacement.cert;
  const dir=mkdtempSync(join(tmpdir(),"kavio-pin-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"queue.sqlite");
  const initial=openQueue(file,()=>{});
  try {
    const handler=audience=>createManagedJobHandler(initial,{publicKey:createPublicKey(publicPem),audience});
    assert.throws(()=>createGrantListener(handler("pilot"),{...server,issuerCert}),{code:"ISSUER_PIN"});
    const issuedAt=Date.now();
    const snapshot=signGrantPolicy(createPrivateKey(clients.privatePem),{
      audience:"pilot",generation:1,issuedAt,expires:issuedAt+30000,grants:[]});
    assert.equal(handler("pilot").install(snapshot).ready,true);
    assert.throws(()=>createGrantListener(handler("other"),{...server,issuerCert,initializePin:true}),{code:"ISSUER_PIN"});
  } finally { initial.close(); }
  const child=spawnSync(process.execPath,["--input-type=module","-e",`
    import {readFileSync} from "node:fs";
    import {createPublicKey} from "node:crypto";
    import {openQueue} from "./queue.mjs";
    import {createManagedJobHandler} from "./handler.mjs";
    import {createGrantListener} from "./grant-transport.mjs";
    const {file,server,publicPem,issuerCert,next}=JSON.parse(readFileSync(0));
    const api=createManagedJobHandler(openQueue(file,()=>{}),{publicKey:createPublicKey(publicPem),audience:"pilot"});
    const listener=createGrantListener(api,{...server,issuerCert,initializePin:true});
    listener.rotateIssuer(issuerCert,next);
    process.kill(process.pid,"SIGKILL");
  `],{cwd:new URL(".",import.meta.url),input:JSON.stringify({file,server,publicPem,issuerCert,next}),timeout:5000});
  assert.equal(child.signal,"SIGKILL",child.stderr.toString());
  const queue=openQueue(file,()=>{});
  t.after(()=>queue.close());
  const api=audience=>createManagedJobHandler(queue,{publicKey:createPublicKey(publicPem),audience});
  const service=api("pilot");
  const open=(issuerCert,initializePin=false,handler=service)=>createGrantListener(handler,{...server,issuerCert,initializePin});
  assert.throws(()=>open(issuerCert),{code:"ISSUER_PIN"});
  assert.throws(()=>open(issuerCert,true),{code:"ISSUER_PIN"});
  assert.throws(()=>open(next,false,api("other")),{code:"ISSUER_PIN"});
  const listener=open(next);
  assert.throws(()=>listener.rotateIssuer(next,issuerCert),{code:"ISSUER_PIN"});
  assert.deepEqual(service.status(),{ready:false});
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  t.after(()=>{listener.closeAllConnections();listener.close();});
  const target={hostname:"127.0.0.1",port:listener.address().port,serverCert:server.cert};
  const issuedAt=Date.now();
  const envelope=signGrantPolicy(createPrivateKey(clients.privatePem),{
    audience:"pilot",generation:1,issuedAt,expires:issuedAt+30000,grants:[]});
  assert.throws(()=>service.install(envelope),{code:"STALE_POLICY"});
  const newer=signGrantPolicy(createPrivateKey(clients.privatePem),{
    audience:"pilot",generation:2,issuedAt,expires:issuedAt+30000,grants:[]});
  const deliver=client=>createGrantDelivery({...client,targets:new Map([["a",target]])}).deliver("a",newer);
  await assert.rejects(deliver(clients.issuer));
  assert.deepEqual(service.status(),{ready:false});
  assert.equal((await deliver(clients.replacement)).ready,true);
  const other=open(next);
  other.rotateIssuer(next,clients.a.cert);
  await assert.rejects(deliver(clients.replacement));
  assert.throws(()=>listener.rotateIssuer(next,clients.next.cert),{code:"ISSUER_PIN"});
});

test("issuer audience survives restart before the first grant arrives",t=>{
  const dir=mkdtempSync(join(tmpdir(),"kavio-pin-first-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const open=()=>openQueue(join(dir,"queue.sqlite"),()=>{});
  const queue=open();
  const pin="AA:".repeat(31)+"AA";
  queue.bindIssuer("pilot",pin,true);
  queue.close();
  const restarted=open();
  t.after(()=>restarted.close());
  const policy={generation:1,digest:"0".repeat(64)};
  assert.throws(()=>restarted.acceptPolicy({...policy,audience:"other"}),{code:"STALE_POLICY"});
  assert.equal(restarted.bindIssuer("pilot",pin).active(),true);
  assert.equal(restarted.acceptPolicy({...policy,audience:"pilot"})(),true);
});
