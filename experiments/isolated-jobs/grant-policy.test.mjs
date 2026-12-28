import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { distributeGrantPolicy, signGrantPolicy, verifyGrantPolicy } from "./grant-policy.mjs";
import { createManagedJobHandler } from "./handler.mjs";
import { openQueue } from "./queue.mjs";
import { credentials } from "./tls-fixture.mjs";

const audience="pilot";
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"grant-test-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const keys=credentials(dir);
  const {publicKey,privateKey}=generateKeyPairSync("ed25519");
  const start=Date.now();
  const grant=(name,tenant="first",actions=["read"])=>({
    certificate:new X509Certificate(keys[name].cert),tenant,actions
  });
  const issue=(generation,grants,options={})=>signGrantPolicy(privateKey,{
    audience,generation,grants,issuedAt:start,expires:start+60000,...options
  });
  return {keys,publicKey,privateKey,start,grant,issue};
}

test("only complete, current, audience-bound grant sets can replace live authority",t=>{
  const {keys,publicKey,privateKey,start,grant,issue}=fixture(t);
  const queue=openQueue(":memory:",async input=>input.media);
  t.after(()=>queue.close());
  const options={publicKey,audience,now:()=>start};
  const api=createManagedJobHandler(queue,options);
  const valid=issue(1,[grant("a")]);
  const ack=api.install(valid);
  assert.equal(ack.ready,true);
  const invalid={code:"INVALID_POLICY"};
  for (const grants of [[grant("a"),grant("a")],[grant("a","bad tenant")],
    [grant("a","first",["admin"])],[grant("a","first",["read","read"])],
    [{...grant("a"),certificate:new X509Certificate(keys.a.ca)}]]) {
    assert.throws(()=>issue(2,grants),invalid);
  }
  assert.throws(()=>issue(2,[],{expires:start+60001}),invalid);
  assert.throws(()=>verifyGrantPolicy(generateKeyPairSync("ed25519").publicKey,audience,valid,start),invalid);
  // Even correctly signed malformed payloads must fail before any state changes.
  const malformed=JSON.parse(valid.payload);
  malformed.generation=2;
  malformed.grants.push({...malformed.grants[0],actions:["admin"]});
  const payload=JSON.stringify(malformed);
  for (const bad of [null,{...valid,payload:valid.payload+" "},{...valid,signature:"!".repeat(88)},
    issue(2,[],{audience:"elsewhere"}),issue(2,[],{issuedAt:start+1}),
    {payload,signature:sign(null,Buffer.from(payload),privateKey).toString("base64")}]) {
    assert.throws(()=>api.install(bad),invalid);
    assert.deepEqual(api.status(),ack);
  }
  const other=createManagedJobHandler(queue,{...options,audience:"other"});
  assert.throws(()=>other.install(issue(3,[],{audience:"other"})),{code:"STALE_POLICY"});
  const replacement=createManagedJobHandler(queue,options);
  replacement.install(issue(2,[]));
  assert.deepEqual(api.status(),{ready:false});
  assert.throws(()=>api.install(valid),{code:"STALE_POLICY"});
});

function probe(t,image) {
  let command=process.execPath,args=[fileURLToPath(new URL("policy-probe.mjs",import.meta.url))];
  if (image) {
    assert.match(image,/^sha256:[a-f0-9]{64}$/);
    // Only trusted test modules are staged. Disposable TLS material travels over stdin.
    const files=["policy-probe","queue","usage","handler","grant-policy"].map(name=>
      [name+".mjs",readFileSync(new URL(name+".mjs",import.meta.url),"utf8")]);
    const bootstrap='import {writeFileSync} from "node:fs"; for(const [name,src] of '+
      JSON.stringify(files)+') writeFileSync("/tmp/"+name,src); await import("/tmp/policy-probe.mjs");';
    command="docker";
    args=["run","--rm","--pull=never","--network=none","--read-only","--user=1000:1000",
      "--cap-drop=ALL","--security-opt=no-new-privileges","--tmpfs=/tmp:rw,noexec,size=16m,mode=1777",
      "-i","--entrypoint=node",image,"--input-type=module","-e",bootstrap];
  }
  const child=spawn(command,args,{stdio:["pipe","pipe","inherit"],timeout:30000});
  const finished=once(child,"close");
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  t.after(async ()=>{
    child.stdin.end();
    assert.equal((await finished)[0],0);
  });
  return async cmd=>{
    child.stdin.write(JSON.stringify(cmd)+"\n");
    const line=await lines.next();
    assert.equal(line.done,false,"supervisor exited early");
    return JSON.parse(line.value);
  };
}

test("independent supervisors enforce refresh, delayed rotation, expiry and restart over mTLS",async t=>{
  const {keys,publicKey,start,grant,issue}=fixture(t);
  const init={start,audience,issuer:publicKey.export({format:"pem",type:"spki"}),
    keys:Object.fromEntries(Object.entries(keys).map(([name,pair])=>[name,
      Object.fromEntries(Object.entries(pair).map(([k,v])=>[k,v.toString()]))]))};
  const first=probe(t),second=probe(t,process.env.KAVIO_JOB_IMAGE);
  const hosts=[await first(init),await second(init)];
  if (process.env.KAVIO_JOB_IMAGE) assert.equal(hosts[1].os,"linux");
  t.diagnostic(JSON.stringify(hosts));
  const grants=[grant("a","first",["read","run"]),grant("b","second")];
  const initial=issue(1,grants,{expires:start+10000});
  const refresh=issue(2,grants,{expires:start+20000});
  const rotate=issue(3,[grant("next")]);
  const revoke=issue(4,[]);
  for (const host of [first,second]) {
    assert.equal((await host({client:"a"})).status,401);
    assert.equal((await host({install:initial})).generation,1);
    assert.equal((await host({client:"a"})).status,200);
    assert.equal((await host({client:"b"})).status,404);
    assert.equal((await host({client:"next"})).status,401);
  }
  assert.equal((await first({client:"a",suffix:"/run",updates:[refresh]})).status,200);
  const ack=await first({install:rotate});
  assert.deepEqual(await first({client:"a"}),{status:401,reused:true});
  assert.equal((await first({client:"next"})).status,200);
  assert.equal((await first({client:"next",suffix:"/output"})).status,403);
  assert.equal((await second({client:"a",time:start+9999})).status,200);
  assert.deepEqual(await second({time:start+10000}),{ready:false});
  assert.equal((await second({client:"a",time:start})).status,401);
  assert.deepEqual(await second({install:initial}),{error:"INVALID_POLICY"});
  const deliver=(host,install)=>(host==="one" ? first : second)({install});
  const rollout=await distributeGrantPolicy(rotate,{publicKey,audience,hosts:["one","two"],deliver,now:()=>start+10000});
  assert.equal(rollout.complete,true);
  assert.equal(rollout.digest,ack.digest);
  assert.deepEqual(await second({}),ack);
  assert.equal((await second({client:"next"})).status,200);
  for (const host of [first,second]) {
    assert.equal((await host({install:revoke})).generation,4);
    assert.equal((await host({client:"next"})).status,401);
    assert.deepEqual(await host({restart:true}),{ready:false});
    assert.deepEqual(await host({install:rotate}),{error:"STALE_POLICY"});
    assert.deepEqual(await host({install:issue(4,grants)}),{error:"STALE_POLICY"});
    assert.equal((await host({install:revoke})).generation,4);
    assert.equal((await host({client:"next"})).status,401);
  }
  await second({install:issue(5,grants)});
  assert.equal((await second({client:"a",suffix:"/run",updates:[issue(6,[]),issue(7,grants)]})).status,401);
  assert.equal((await second({client:"a"})).status,200);
});

test("issuer requires a current matching acknowledgement from every named supervisor",async t=>{
  const {publicKey,start,issue}=fixture(t);
  const envelope=issue(8,[]);
  const {generation,digest,expires}=verifyGrantPolicy(publicKey,audience,envelope,start);
  const ack={ready:true,generation,digest,expires};
  let time=start,aborted=false;
  const options={publicKey,audience,now:()=>time,timeoutMs:30,
    hosts:["ok","wrong","old","down","silent"],
    async deliver(host,update,signal) {
      if (host==="wrong") return {...ack,digest:"0".repeat(64)};
      if (host==="old") return {...ack,generation:generation-1};
      if (host==="down") throw Error("private diagnostic");
      if (host==="silent") return new Promise((resolve,reject)=>{
        signal.addEventListener("abort",()=>{aborted=true;reject(signal.reason);},{once:true});
      });
      return ack;
    }};
  for (const hosts of [[],["one","one"],["bad id"]]) {
    await assert.rejects(distributeGrantPolicy(envelope,{...options,hosts}),{code:"INVALID_POLICY"});
  }
  const report=await distributeGrantPolicy(envelope,options);
  assert.equal(report.complete,false);
  assert.equal(aborted,true);
  assert.deepEqual(report.results.map(r=>r.state),["confirmed","mismatch","mismatch","unavailable","timeout"]);
  assert.ok(!JSON.stringify(report).includes("private diagnostic"));
  const stale=await distributeGrantPolicy(envelope,{...options,hosts:["one","two"],
    deliver(host) { if (host==="two") time=expires; return ack; }});
  assert.equal(stale.complete,false);
  assert.deepEqual(stale.results.map(r=>r.state),["expired","expired"]);
});
