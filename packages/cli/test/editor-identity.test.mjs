import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { editIdentity, inspectEdit, applyEdits } from "@kitsra/kavio-render/editor";
import { runCli } from "./helpers/run-cli.mjs";

const source = { source: "private.bin", audio: true, duration: 2 };
const word = { word: "confidential", start: 0.1, end: 0.4 };
const common = { width: 640, height: 360, fps: 30, duration: 2, words: [word, word] };
const scene = { id: "one", start: 0, end: 2 };
const v1 = { ...common, ...source, version: 1, scenes: [scene] };
const v2 = { ...common, version: 2, sources: [{ ...source, offset: 0 }], scenes: [{ ...scene, sourceIndex: 0 }] };

test("identity survives v1 to v2 migration, correction, repeated scenes and relocation", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "kavio-identity-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const file = join(cwd, source.source);
  const copy = join(cwd, "copy.bin");
  await writeFile(file, "abc");
  await writeFile(copy, "abc");
  await writeFile(join(cwd, "edit.json"), JSON.stringify(v1));
  const baseline = await editIdentity(v1, [file]);
  assert.equal(baseline.assets[0].sha256, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.notEqual(baseline.words[0].id, baseline.words[1].id);
  const cli = await runCli(["edit-identity", "edit.json", "--json"], { cwd });
  assert.equal(cli.status, 0, cli.stderr + cli.stdout);
  assert.doesNotMatch(cli.stdout, /private|confidential/);
  assert.deepEqual(JSON.parse(cli.stdout).words, baseline.words);
  const next = applyEdits(v2, { baseRevision: inspectEdit(v2).revision, operations: [
    { op: "correct_word", index: 0, word: "fixed" }, { op: "duplicate_scene", id: "one" },
  ] });
  const result = await editIdentity(next, [copy]);
  assert.notEqual(result.revision, baseline.revision);
  assert.deepEqual(result.words, baseline.words);
  const repeated = { ...v2, duration: 4, sources: [...v2.sources, { ...source, offset: 2 }],
    words: [...v2.words, { ...word, start: 2.1, end: 2.4 }] };
  const shared = await editIdentity(repeated, [file, copy]);
  assert.equal(shared.assets[1].occurrence, 1);
  assert.equal(shared.words[2].sourceIndex, 1);
  assert.equal(new Set(shared.words.map(w => w.id)).size, 3);
  await writeFile(copy, "xyz");
  const changed = await editIdentity(repeated, [file, copy]);
  assert.equal(changed.revision, shared.revision);
  assert.deepEqual(changed.words.slice(0, 2), baseline.words);
  assert.notEqual(changed.words[2].id, shared.words[2].id);
  await assert.rejects(editIdentity({ ...repeated, words: [{ ...word, end: 2.1 }] }, [file, copy]), /outside/);
  await assert.rejects(editIdentity(repeated, [file]), /one media path/);
});

test("ordered source digest pins repeated recordings independently of edits and paths",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-source-order-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const a=join(dir,"a"),b=join(dir,"b"),copy=join(dir,"copy");
  await writeFile(a,"a"); await writeFile(copy,"a"); await writeFile(b,"b");
  const baseline=await editIdentity(v1,[a]);
  assert.match(baseline.sourceDigest,/^[a-f0-9]{64}$/);
  assert.equal((await editIdentity(v2,[copy])).sourceDigest,baseline.sourceDigest);
  const two={...v2,duration:4,sources:[...v2.sources,{...source,offset:2}]};
  const digest=async paths=>(await editIdentity(two,paths)).sourceDigest;
  assert.notEqual(await digest([a,b]),await digest([b,a]));
  assert.notEqual(await digest([a,a]),baseline.sourceDigest);
  assert.equal(await digest([a,a]),await digest([a,copy]));
});

test("pinned export uses private bytes across a live file swap, refuses a stale cache hit and cleans snapshots",{
  skip: process.env.KAVIO_EDITOR_E2E!=="1",
},async t=>{
  const {execFileSync}=await import("node:child_process");
  const {mkdir,readdir,readFile}=await import("node:fs/promises");
  const {setTimeout:wait}=await import("node:timers/promises");
  const {renderEdit}=await import("@kitsra/kavio-render/editor");
  const dir=await mkdtemp(join(tmpdir(),"kavio-source-swap-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cache=join(dir,"cache"),lock=join(cache,".writer.lock");
  const take=join(dir,"take.mp4"),other=join(dir,"other.mp4");
  const ff=(...args)=>execFileSync("ffmpeg",["-nostdin","-v","error",...args]);
  for(const [color,path] of [["black",take],["white",other]])
    ff("-f","lavfi","-i","color="+color+":s=160x90:r=30:d=2","-c:v","libx264",path);
  const project={...v1,source:"take.mp4",width:160,height:90,audio:false,words:[],captions:false};
  const original=await readFile(take);
  const {sourceDigest,revision}=await editIdentity(project,[take]);
  const render=(name,digest=sourceDigest)=>renderEdit(project,[take],cache,join(dir,name+".mp4"),
    false,true,"software",undefined,"auto",digest);
  const snapshots=async()=> (await readdir(dir)).filter(n=>n.startsWith(".kavio-sources-"));
  await assert.rejects(render("bad","invalid"),{code:"INVALID_EDIT"});
  await assert.rejects(render("wrong","0".repeat(64)),{code:"SOURCE_MISMATCH"});
  assert.deepEqual((await readdir(dir)).sort(),["other.mp4","take.mp4"]);
  await mkdir(cache);
  await writeFile(lock,"test");
  const pending=render("approved");
  try {
    let ready=false;
    for(let i=0;i<200 && !ready;i++){
      const [folder]=await snapshots();
      if(folder) ready=await readFile(join(dir,folder,"0.mp4")).then(bytes=>bytes.equals(original),()=>false);
      if(!ready) await wait(10);
    }
    assert.ok(ready);
    await writeFile(take,await readFile(other));
  } finally { await rm(lock); }
  const first=await pending;
  assert.equal(first.sourceDigest,sourceDigest);
  const pixels=ff("-i",first.output,"-vf","scale=1:1","-pix_fmt","gray","-f","rawvideo","-");
  assert.equal(pixels.length,60);
  assert.ok(pixels.every(sample=>sample<=5));
  assert.equal(inspectEdit(project).revision,revision);
  await assert.rejects(render("stale"),{code:"SOURCE_MISMATCH"});
  await writeFile(join(dir,"edit.json"),JSON.stringify(project));
  const result=await runCli(["edit-render","edit.json","--json","--revision",revision,
    "--source-digest",sourceDigest,"--out","stale.mp4"],{cwd:dir});
  assert.equal(result.status,1);
  assert.equal(JSON.parse(result.stdout).errors[0].code,"SOURCE_MISMATCH");
  assert.ok(!(await readdir(dir)).includes("stale.mp4"));
  await writeFile(take,original);
  const warm=await render("warm");
  assert.deepEqual(warm.reused,["one"]);
  assert.equal(warm.sha256,first.sha256);
  assert.deepEqual(await snapshots(),[]);
});
