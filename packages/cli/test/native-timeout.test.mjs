import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";

test("native timeout flag rejects timer overflow and reaches frame generation", async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-deadline-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,"input.json");
  const doc={version:"0.1",composition:{width:320,height:180,fps:30,durationFrames:300},
    assets:{},layers:[{id:"box",type:"shape",shape:"rect",fill:"#fff",startFrame:0,durationFrames:300,size:{width:320,height:180}}],
    exports:[{name:"test",format:"mp4",width:320,height:180}]};
  await writeFile(file,JSON.stringify(doc));
  const run=(mode,value)=>spawnSync(process.execPath,[fileURLToPath(new URL("../dist/index.js",import.meta.url)),
    "render",file,"--out",dir,"--json","--render-mode",mode,"--native-timeout-ms",value],{encoding:"utf8"});
  for(const [mode,value] of [["native","2147483648"],["auto","0"],["browser-overlay","1000"]]){
    const result=run(mode,value);
    assert.notEqual(result.status,0);
    assert.match(result.stdout+result.stderr,/native-timeout-ms/);
  }
  const timed=run("native","1");
  assert.notEqual(timed.status,0);
  assert.match(timed.stdout+timed.stderr,/RENDER_TIMEOUT|BINARY_MISSING/);
});
