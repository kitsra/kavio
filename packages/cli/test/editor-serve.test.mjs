import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { request } from "node:http";
import { serveReview } from "../editor/serve-review.mjs";

const project={version:2,width:160,height:90,duration:2,fps:30,waveform:[],words:[],
  sources:[{source:"a #1.webm",offset:0,duration:1,audio:false},{source:"b.mp4",offset:1,duration:1,audio:true}],
  scenes:[{id:"s",sourceIndex:0,start:0,end:1},{id:"t",sourceIndex:1,start:1,end:2}]};

test("CLI serves only declared editor recordings on a private range-capable loopback URL", {timeout:15000},async t=>{
  const root=await mkdtemp(join(tmpdir(),"kavio-review-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,"edit.json");
  await writeFile(file,JSON.stringify(project));
  await writeFile(file+".words.json","existing");
  for (const [i,item] of project.sources.entries()) await writeFile(join(root,item.source),"video"+i);
  const child=spawn(process.execPath,[fileURLToPath(new URL("../../../bin/kavio.js",import.meta.url)),
    "edit-review",file,"--serve","--json"],{stdio:["ignore","pipe","pipe"]});
  t.after(()=>child.kill());
  let error="";
  child.stderr.on("data",b=>error+=b);
  let result, output="";
  for await (const chunk of child.stdout) {
    output+=chunk;
    try { result=JSON.parse(output); break; } catch {}
  }
  assert.equal(result?.ok,true,error+output);
  const {url}=result;
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/);
  const page=await fetch(url);
  assert.equal(page.status,200);
  assert.match(page.headers.get("content-security-policy"),/frame-ancestors 'none'/);
  const html=await page.text();
  assert.ok(html.includes(JSON.stringify(project)));
  assert.ok(!html.includes(root));
  assert.ok(html.includes(new URL(url).pathname+"media/1"));
  const media=url+"media/1";
  const range=await fetch(media,{headers:{range:"bytes=3-5"}});
  assert.equal(range.status,206);
  assert.equal(range.headers.get("content-range"),"bytes 3-5/6");
  assert.equal(await range.text(),"eo1");
  const head=await fetch(url+"media/0",{method:"HEAD"});
  assert.equal(head.headers.get("content-type"),"video/webm");
  assert.equal(await head.text(),"");
  for(const path of ["/","/media/0","media/2","edit.json","media/1?file=edit.json"])
    assert.equal((await fetch(new URL(path,url))).status,404);
  assert.equal((await fetch(media,{method:"POST"})).status,405);
  assert.equal((await fetch(media,{headers:{origin:"https://other.invalid"}})).status,403);
  assert.equal(await new Promise((resolve,reject)=>{
    request(url,{headers:{host:"other.invalid"}},res=>{res.resume();resolve(res.statusCode);}).on("error",reject).end();
  }),403);
  await rename(join(root,"b.mp4"),join(root,"old.mp4"));
  await writeFile(join(root,"b.mp4"),"unrelated");
  assert.equal((await fetch(media)).status,404);
  await assert.rejects(serveReview(project,[file,file]),/regular local audio or video/);
});
