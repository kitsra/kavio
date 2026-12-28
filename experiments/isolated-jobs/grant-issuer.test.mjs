import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { openGrantIssuer } from "./grant-issuer.mjs";

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"kavio-issuer-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"issuer.sqlite");
  let time=100;
  const {privateKey}=generateKeyPairSync("ed25519");
  const open=options=>openGrantIssuer(file,{audience:"pilot",privateKey,now:()=>time,...options});
  return {file,privateKey,open,set:value=>time=value};
}

test("issuer resumes exact bytes, fences stale writers and preserves the expired generation",t=>{
  const {open,set}=fixture(t);
  assert.throws(()=>open());
  const issuer=open({initialize:true});
  assert.deepEqual(issuer.current(),{generation:0,envelope:null});
  const first={expectedGeneration:0,grants:[],expires:200};
  const envelope=issuer.issue(first);
  assert.throws(()=>open(),/locked/);
  assert.throws(()=>issuer.issue(first),{code:"ISSUER_STATE"});
  assert.throws(()=>issuer.issue({...first,expectedGeneration:1,expires:99999}),{code:"INVALID_POLICY"});
  issuer.close();
  assert.throws(()=>open({initialize:true}),{code:"ISSUER_STATE"});
  assert.throws(()=>open({audience:"other"}),{code:"ISSUER_STATE"});
  assert.throws(()=>open(generateKeyPairSync("ed25519")),{code:"ISSUER_STATE"});
  const recovered=open();
  t.after(()=>recovered.close());
  assert.deepEqual(recovered.current(),{generation:1,envelope});
  set(200);
  assert.deepEqual(recovered.current(),{generation:1,envelope:null});
  set(150);
  assert.equal(recovered.current().envelope,null);
  recovered.issue({expectedGeneration:1,grants:[],expires:300});
  assert.equal(recovered.current().generation,2);
});

test("issuer refuses a changed generation even after the snapshot expires",t=>{
  const {open,set,file}=fixture(t);
  const issuer=open({initialize:true});
  issuer.issue({expectedGeneration:0,grants:[],expires:200});
  issuer.close();
  const db=new DatabaseSync(file);
  db.exec("UPDATE issuer SET generation=12");
  db.close();
  set(201);
  assert.throws(()=>open(),{code:"ISSUER_STATE"});
});

test("issuer killed after committing and before delivery recovers the same signed update",{timeout:10000},async t=>{
  const {file,privateKey,open}=fixture(t);
  const source=`
    import { createPrivateKey } from "node:crypto";
    import { openGrantIssuer } from ${JSON.stringify(new URL("./grant-issuer.mjs",import.meta.url).href)};
    const chunks=[];
    for await(const chunk of process.stdin) chunks.push(chunk);
    const issuer=openGrantIssuer(process.argv[1],{audience:"pilot",initialize:true,
      privateKey:createPrivateKey(Buffer.concat(chunks)),now:()=>100});
    console.log(JSON.stringify(issuer.issue({expectedGeneration:0,grants:[],expires:200})));
    setInterval(()=>{},1000);
  `;
  const child=spawn(process.execPath,["--input-type=module","-e",source,file],
    {stdio:["pipe","pipe","inherit"],timeout:5000});
  t.after(()=>child.kill("SIGKILL"));
  const stopped=once(child,"close");
  child.stdin.end(privateKey.export({format:"pem",type:"pkcs8"}));
  let output="";
  for await (const chunk of child.stdout) {
    output+=chunk;
    if(output.includes("\n")) child.kill("SIGKILL");
  }
  assert.equal((await stopped)[1],"SIGKILL");
  const journal=open();
  t.after(()=>journal.close());
  assert.deepEqual(journal.current(),{generation:1,envelope:JSON.parse(output)});
  assert.throws(()=>journal.issue({expectedGeneration:0,grants:[],expires:200}),{code:"ISSUER_STATE"});
});
