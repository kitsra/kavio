import { corpus } from "./corpus.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { convert } from "./migrate.mjs";
import { migrateComposition } from "../../packages/schema/dist/index.js";
import { migrateComposition as mcp } from "../../packages/mcp/dist/handlers.js";

const path = relative=>fileURLToPath(new URL("../../"+relative,import.meta.url));
const read = relative=>JSON.parse(readFileSync(path(relative)));
const fixture = "packages/schema/test/fixtures/";
const candidate = "1.0-rc.9";
const runCli = file=>spawnSync(process.execPath,[path("bin/kavio.js"),"--json","migrate",file],{encoding:"utf8"});
const cli = file=>runCli(path(file));

test("candidate freezes the 0.1 field set, required keys and defaults",()=>{
  const expected = read("packages/schema/schema/kavio-0.1.schema.json");
  const schema = read("experiments/composition-1/kavio-1.0-rc.9.schema.json");
  expected.properties.version.const=candidate;
  expected.$id=schema.$id;
  expected.description=schema.description;
  assert.deepEqual(schema,expected);
});

for (const {file} of corpus) {
  test("round trip and stable readers agree on "+file,t=>{
    const original = read(file);
    const upgraded = convert(original,candidate);
    assert.deepEqual(upgraded.losses,[]);
    assert.equal(convert(upgraded.document,candidate).changed,false);
    const restored = convert(JSON.parse(JSON.stringify(upgraded.document)),"0.1").document;
    assert.deepEqual(restored,read(file));
    assert.deepEqual(migrateComposition(restored),original);
    assert.deepEqual(mcp({document:restored}).data.document,original);
    const result = cli(file);
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).document,restored);
    const dir = mkdtempSync(join(tmpdir(),"kavio-reader-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const saved = join(dir,"candidate.json");
    writeFileSync(saved,JSON.stringify(upgraded.document));
    const rejected = runCli(saved);
    assert.equal(rejected.status,1);
    const [error]=JSON.parse(rejected.stdout).errors;
    assert.equal(error.code,"CLI_MIGRATION_UNSUPPORTED_VERSION");
    assert.equal(error.path,"version");
    assert.ok(error.message.includes(candidate));
    assert.throws(()=>migrateComposition(upgraded.document),RangeError);
    assert.equal(mcp({document:upgraded.document}).ok,false);
  });
}
test("invalid inputs cannot pass via no-op migration, overrides or inherited names",()=>{
  const file=fixture+"invalid-validation.json";
  const invalid=read(file);
  assert.throws(()=>convert(invalid,candidate));
  assert.throws(()=>migrateComposition(invalid));
  assert.equal(mcp({document:invalid}).ok,false);
  assert.equal(mcp({document:null}).ok,false);
  assert.equal(cli(file).status,1);
  const valid=read(fixture+"valid-basic.json");
  assert.throws(()=>convert({...valid,unrecognized:true},candidate));
  assert.throws(()=>convert(valid,"1.1"),RangeError);
  assert.throws(()=>migrateComposition({...valid,version:"2.0"},{fromVersion:"0.1"}),RangeError);
  assert.throws(()=>migrateComposition(valid,{toVersion:"constructor"}),RangeError);
});

test("PNG frame selection survives conversion and stays inside the source timeline",()=>{
  const input = read(fixture+"valid-basic.json");
  const preset = {name:"poster",format:"png",width:540,height:960,frame:59};
  input.exports = [preset];
  assert.deepEqual(convert(convert(input,candidate).document,"0.1").document,input);
  for (const change of [{format:"mp4"},{codec:"h264"},{frame:60},{frame:-1},{frame:1.5}]) {
    assert.throws(()=>convert({...input,exports:[{...preset,...change}]},candidate));
  }
});

test("the first candidate remains readable and refuses lossy envelope downgrades",()=>{
  const input = read(fixture+"valid-basic.json");
  const old = convert(input,"1.0-rc.1").document;
  assert.deepEqual(convert(old,candidate).document,convert(input,candidate).document);
  input.assets.voice={type:"audio",src:"voice.wav"};
  const volumeEnvelope=[{frame:0,value:1},{frame:12,value:0}];
  input.audio=[{id:"voice",asset:"voice",role:"source",startFrame:0,durationFrames:12,volumeEnvelope}];
  const next=convert(input,candidate).document;
  assert.deepEqual(convert(next,"0.1").document,input);
  next.audio.push({...next.audio[0],id:"second"});
  assert.throws(()=>convert(next,"1.0-rc.1"),error=>{
    assert.equal(error.code,"LOSSY_DOWNGRADE");
    assert.deepEqual(error.paths,["/audio/0/volumeEnvelope","/audio/1/volumeEnvelope"]);
    return true;
  });
  assert.equal(next.audio[1].volumeEnvelope.length,2);
  assert.throws(()=>convert({...next,version:"1.0-rc.1"},candidate),/additional properties/);
  for (const keys of [[],[...volumeEnvelope,...volumeEnvelope],[{frame:13,value:1}],[{frame:0,value:2}]]) {
    const invalid=structuredClone(next);
    invalid.audio[0].volumeEnvelope=keys;
    assert.throws(()=>convert(invalid,"0.1"));
  }
});

test("the runtime mix limit applies in both directions, including candidate input",()=>{
  const input=read(fixture+"valid-basic.json");
  input.assets.voice={type:"audio",src:"voice.wav"};
  const volumeEnvelope=Array.from({length:64},(_,frame)=>({frame,value:0.5}));
  input.composition.durationFrames=64;
  input.audio=Array.from({length:8},(_,i)=>({id:"voice"+i,asset:"voice",role:"source",
    startFrame:0,durationFrames:64,volumeEnvelope}));
  const next=convert(input,candidate).document;
  assert.deepEqual(convert(next,"0.1").document,input);
  for (const doc of [input,next]) {
    doc.audio.push({...doc.audio[0],id:"over",volumeEnvelope:[{frame:0,value:1}]});
    assert.throws(()=>convert(doc,doc===input ? candidate : "0.1"),error=>error.errors?.some(issue=>issue.message.includes("512 keys")));
  }
});

test("both earlier versions reject stereo pan with its track path",()=>{
  const input=read(fixture+"valid-basic.json");
  input.assets.voice={type:"audio",src:"voice.wav"};
  input.audio=[{id:"voice",asset:"voice",role:"source",startFrame:0,durationFrames:12,pan:-1}];
  const next=convert(input,candidate).document;
  assert.deepEqual(convert(next,"0.1").document,input);
  for (const version of ["1.0-rc.1","1.0-rc.2"]) {
    assert.throws(()=>convert(next,version),error=>error.code==="LOSSY_DOWNGRADE" &&
      error.paths.length===1 && error.paths[0]==="/audio/0/pan");
  }
  input.audio[0].pan=1.1;
  assert.throws(()=>convert(input,candidate));
});

test("authored and normalized mixes survive round trips and cannot silently downgrade",()=>{
  const base=read(fixture+"valid-basic.json");
  for (const version of ["1.0-rc.1","1.0-rc.2","1.0-rc.3"]) {
    const old=convert(base,version).document;
    const updated=convert(old,candidate).document;
    assert.ok(!Object.hasOwn(updated,"audioMix"));
    assert.deepEqual(convert(updated,version).document,old);
    for (const audioMix of ["normalized","sum"]) {
      const explicit={...base,audioMix};
      const next=convert(explicit,candidate).document;
      assert.deepEqual(convert(next,"0.1").document,explicit);
      assert.throws(()=>convert(next,version),e=>e.code==="LOSSY_DOWNGRADE" &&
        e.paths.length===1 && e.paths[0]==="/audioMix");
      assert.throws(()=>convert({...old,audioMix},candidate),/additional properties/);
    }
  }
  for (const audioMix of [null,1,"average",true]) {
    assert.throws(()=>convert({...base,audioMix},candidate));
    assert.throws(()=>migrateComposition({...base,audioMix}));
  }
});

test("downgrade reports every mix, automation and pan loss together",()=>{
  const base=read(fixture+"valid-basic.json");
  const input={...base,audioMix:"sum",assets:{...base.assets,voice:{type:"audio",src:"voice.wav"}},
    audio:[{id:"voice",asset:"voice",role:"source",startFrame:0,durationFrames:12,
      pan:0.5,volumeEnvelope:[{frame:0,value:1}]}]};
  const next=convert(input,candidate).document;
  for (const [target,expected] of [
    ["1.0-rc.1",["/audioMix","/audio/0/volumeEnvelope","/audio/0/pan"]],
    ["1.0-rc.2",["/audioMix","/audio/0/pan"]],
    ["1.0-rc.3",["/audioMix"]]
  ]) assert.throws(()=>convert(next,target),error=>{
    assert.equal(error.code,"LOSSY_DOWNGRADE");
    assert.deepEqual(error.paths,expected);
    return true;
  });
  assert.deepEqual(convert(next,"0.1").document,input);
});
