import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectEdit } from "@kitsra/kavio-render/editor";
import { runCli } from "./helpers/run-cli.mjs";

test("stale render refuses a changed project before loading media or creating a cache",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-render-revision-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const project={version:1,width:320,height:180,fps:24,duration:2,source:"missing.mp4",audio:false,
    words:[],scenes:[{id:"s",start:0,end:1}]};
  const {revision}=inspectEdit(project);
  project.scenes[0].end=1.5;
  const input=join(dir,"input.json");
  await writeFile(input,JSON.stringify(project));
  for (const flags of [[],["--private-cache"]]) {
    const result=await runCli(["--json","edit-render",input,"--revision",revision,
      "--out",join(dir,"cut.mp4"),...flags]);
    assert.equal(result.status,1);
    assert.equal(JSON.parse(result.stdout).errors[0].code,"STALE_REVISION");
    assert.deepEqual(await readdir(dir),["input.json"]);
  }
});
