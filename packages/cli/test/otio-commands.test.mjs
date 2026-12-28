import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,writeFile,rm} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createCatalog} from "../../mcp/dist/catalog.js";

for (const withAudio of [false,true]) test("CLI and MCP preserve cuts, protect private references and refuse overwrite, audio lanes="+withAudio,async t=>{
  const dir = await mkdtemp(join(tmpdir(),"kavio-interchange-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const project = {version:2,width:320,height:180,fps:24,duration:4,captions:false,words:[],
    sources:[{source:"private/first.mov",offset:0,duration:2,audio:false},{source:"private/last.mov",offset:2,duration:2,audio:false}],
    scenes:[{id:"b",sourceIndex:1,start:2.5,end:3},{id:"a",sourceIndex:0,start:0,end:1}]};
  if (withAudio) {
    project.sources[0].audio=true;
    Object.assign(project.scenes[1],{audioMuted:true,audioGain:0.65,audioPan:-1,
      audioEnvelope:[{frame:0,value:0},{frame:24,value:1}]});
    project.audioClips=[{id:"commentary",sourceIndex:0,startFrame:6,offsetFrames:12,durationFrames:24,pan:-0.75}];
  }
  const urls = ["offline/one.mov","offline/two.mov"];
  const catalog = {width:320,height:180,fps:24,recordings:project.sources.map(({offset,...s},i)=>({...s,url:urls[i]}))};
  const cli = fileURLToPath(new URL("../dist/index.js",import.meta.url));
  const run = (...args) => {
    const cmd = spawnSync(process.execPath,[cli,"--json",...args],{cwd:dir,encoding:"utf8"});
    assert.ok(cmd.stdout,cmd.stderr);
    const result = JSON.parse(cmd.stdout);
    assert.equal(cmd.status,result.ok?0:1);
    return result;
  };
  for (const [file,value] of Object.entries({project,urls,catalog}))
    await writeFile(join(dir,file+".json"),JSON.stringify(value));
  const args = ["otio-export","project.json","--urls","urls.json","--out","cut.otio"];
  const result = run(...args);
  assert.ok(result.ok,JSON.stringify(result));
  assert.equal(run(...args).ok,false);
  const bytes = await readFile(join(dir,"cut.otio"),"utf8");
  assert.doesNotMatch(bytes,/private/);
  const timeline = JSON.parse(bytes);
  const convert = createCatalog().tools.find(t=>t.name==="convert_otio").handler;
  assert.deepEqual((await convert({project,urls})).data,{timeline,losses:result.losses});
  const imported = run("otio-import","cut.otio","--catalog","catalog.json","--out","new.json");
  assert.ok(imported.ok,JSON.stringify(imported));
  const restored = JSON.parse(await readFile(join(dir,"new.json"),"utf8"));
  assert.deepEqual(restored.scenes,project.scenes);
  assert.deepEqual(restored.audioClips,project.audioClips);
  assert.deepEqual((await convert({timeline,catalog})).data,{project:restored,losses:imported.losses});
  if (withAudio) {
    assert.ok(result.losses.includes("clip_mix_metadata_only"));
    const stripped=structuredClone(timeline);
    delete stripped.tracks.children[0].children[1].metadata.kavio;
    await writeFile(join(dir,"stripped.otio"),JSON.stringify(stripped));
    const failed=run("otio-import","stripped.otio","--catalog","catalog.json","--out","lost.json");
    assert.equal(failed.errors[0].code,"OTIO_UNSUPPORTED");
    await assert.rejects(readFile(join(dir,"lost.json")),{code:"ENOENT"});
    assert.equal((await convert({timeline:stripped,catalog})).errors[0].code,"OTIO_UNSUPPORTED");
  }
  catalog.recordings[0].url="no-match";
  assert.equal((await convert({timeline,catalog})).errors[0].code,"OTIO_UNSUPPORTED");
  assert.equal((await convert({timeline,catalog,project,urls})).ok,false);
});
