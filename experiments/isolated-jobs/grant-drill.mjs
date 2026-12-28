// Disposable supervisors and issuer for the network integration test.
import assert from "node:assert/strict";
import { createPublicKey, createPrivateKey, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:https";
import { openQueue } from "./queue.mjs";
import { createManagedJobHandler } from "./handler.mjs";
import { createGrantListener, createGrantDelivery } from "./grant-transport.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openGrantIssuer } from "./grant-issuer.mjs";
import { distributeGrantPolicy } from "./grant-policy.mjs";

const audience="drill";
export async function supervisor({server,issuerCert,publicPem},address="127.0.0.1") {
  const queue=openQueue(":memory:",async input=>input.media);
  const job=queue.tenantScope("first").submit("grant-drill",{media:Buffer.from("source"),ranges:[[0,1]]});
  const api=createManagedJobHandler(queue,{publicKey:createPublicKey(publicPem),audience});
  const control=createGrantListener(api,{...server,issuerCert,initializePin:true});
  const jobs=createServer({...server,requestCert:true,rejectUnauthorized:true},async (req,res)=>{
    const result=await api.handle(new Request("https://local.invalid"+req.url),req.socket);
    res.writeHead(result.status);
    res.end();
  });
  const close=()=>{
    for (const listener of [control,jobs]) {
      listener.closeAllConnections();
      listener.close();
    }
    queue.close();
  };
  try {
    for(const listener of [control,jobs]) {
      listener.listen(0,address);
      await once(listener,"listening");
    }
    return {port:control.address().port,jobPort:jobs.address().port,id:job.id,close,rotateIssuer:control.rotateIssuer};
  } catch(error) { close(); throw error; }
}

export async function drill({nodes,issuer,replacement,a,next,privatePem,publicPem},rotateIssuer) {
  const publicKey=createPublicKey(publicPem);
  const privateKey=createPrivateKey(privatePem);
  const dir=mkdtempSync(join(tmpdir(),"grant-replay-"));
  const reopen=initialize=>openGrantIssuer(join(dir,"issuer.sqlite"),{privateKey,audience,initialize});
  let journal;
  try {
    journal=reopen(true);
    return await rollout({nodes,issuer,replacement,rotateIssuer,a,next,publicKey,
      issue:options=>journal.issue(options),
      recover:()=>{
        journal.close();
        journal=undefined;
        journal=reopen(false);
        return journal.current().envelope;
      }});
  } finally { journal?.close(); rmSync(dir,{recursive:true,force:true}); }
}

async function rollout({nodes,issuer,replacement,rotateIssuer,a,next,publicKey,issue:commit,recover}) {
  const delivery=(credentials=issuer,peers=nodes)=>createGrantDelivery({...credentials,
    targets:new Map(peers.map((peer,i)=>["worker"+i,peer]))});
  const channel=delivery();
  const send=(snapshot,adapter=channel)=>distributeGrantPolicy(snapshot,{publicKey,audience,...adapter});
  const issuedAt=Date.now();
  const issue=(generation,client)=>commit({expectedGeneration:generation-1,
    expires:issuedAt+60000,grants:client?[{tenant:"first",actions:["read"],
      certificate:new X509Certificate(client.cert)}]:[]});
  const read=client=>Promise.all(nodes.map(({hostname,jobPort,id})=>new Promise((resolve,reject)=>{
    const req=request({...client,hostname,port:jobPort,path:"/jobs/"+id,agent:false,
      signal:AbortSignal.timeout(5000)},res=>{
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error",reject);
    req.end();
  })));
  const denied=[401,401],allowed=[200,200];
  assert.deepEqual(await read(a),denied);
  const original=issue(1,a);
  const first=await send(original);
  assert.equal(first.complete,true);
  assert.deepEqual(await read(a),allowed);
  assert.deepEqual(await read(next),denied);
  const rotate=issue(2,next);
  // A job client with a valid CA chain cannot install even valid signed bytes.
  assert.deepEqual((await send(rotate,delivery(a))).results.map(r=>r.state),["unavailable","unavailable"]);
  const swapped=nodes.map((node,i)=>({...node,serverCert:nodes[1-i].serverCert}));
  assert.equal((await send(rotate,delivery(issuer,swapped))).complete,false);
  assert.deepEqual(await read(a),allowed);
  await assert.rejects(channel.deliver("worker0",{...rotate,payload:rotate.payload+" "}));
  assert.deepEqual(await read(a),allowed);
  assert.equal((await send(rotate)).complete,true);
  assert.deepEqual(await read(a),denied);
  assert.deepEqual(await read(next),allowed);
  assert.equal((await send(original)).complete,false);
  assert.deepEqual(await read(next),allowed);
  // Redeliver one unchanged generation. Only transport identity varies.
  const fresh=delivery(replacement);
  const probe=async()=>({
    original:(await send(rotate)).results.map(r=>r.state),
    replacement:(await send(rotate,fresh)).results.map(r=>r.state)
  });
  const before=await probe();
  const yes="confirmed",no="unavailable";
  assert.deepEqual(before,{original:[yes,yes],replacement:[no,no]});
  await rotateIssuer(0);
  const during=await probe();
  assert.deepEqual(during,{original:[no,yes],replacement:[yes,no]});
  await rotateIssuer(1);
  const after=await probe();
  assert.deepEqual(after,{original:[no,no],replacement:[yes,yes]});
  assert.deepEqual(await read(next),allowed);
  const remove=issue(3);
  assert.equal((await send(remove)).complete,false);
  assert.deepEqual(await read(next),allowed);
  const partial=await send(remove,delivery(replacement,[nodes[0],{...nodes[1],port:1}]));
  assert.equal(partial.complete,false);
  assert.deepEqual(partial.results.map(r=>r.state),["confirmed","unavailable"]);
  const disconnected=await read(next);
  assert.deepEqual(disconnected,[401,200]);
  const recovered=recover();
  assert.deepEqual(recovered,remove);
  const retry=await send(recovered,fresh);
  assert.equal(retry.complete,true);
  const revoked=await read(next);
  assert.deepEqual(revoked,denied);
  return {version:process.version,platform:process.platform,arch:process.arch,
    generations:[first.generation,JSON.parse(rotate.payload).generation,retry.generation],
    issuerRotation:{before,during,after},replayedAfterReopen:true,partial:partial.results,disconnected,revoked,elapsedMs:Date.now()-issuedAt};
}
