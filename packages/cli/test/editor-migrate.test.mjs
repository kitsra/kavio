import test from "node:test";
import assert from "node:assert/strict";
import { applyEdits, composition, inspectEdit, migrateEdit } from "@kitsra/kavio-render/editor";

const legacy = {
  version:1,source:"speech.mp4",audio:true,duration:3,width:640,height:360,fps:24,
  words:[{word:"before",start:0.1,end:0.6},{word:"after",start:2.1,end:2.6}],
  scenes:[{id:"closer",start:2,end:3},{id:"open",start:0,end:1},{id:"repeat",start:2,end:3}],
  markers:[{id:"point",start:0.5,name:"opening",color:"#123456"}],
};
test("legacy recording migration preserves compiled playback and invalidates old revision",()=>{
  const snapshot = structuredClone(legacy);
  const converted = migrateEdit(legacy);
  assert.deepEqual(converted.sources,[{source:"speech.mp4",audio:true,duration:3,offset:0}]);
  assert.deepEqual(composition(converted,["speech.mp4"]),composition(legacy,["speech.mp4"]));
  assert.deepEqual(inspectEdit(converted).scenes,inspectEdit(legacy).scenes);
  assert.throws(()=>applyEdits(converted,{baseRevision:inspectEdit(legacy).revision,
    operations:[{op:"remove_scene",id:"repeat"}]}),{code:"STALE_REVISION"});
  assert.deepEqual(migrateEdit(converted),converted);
  converted.words[0].word = "changed";
  assert.deepEqual(legacy,snapshot);
});
test("migration rejects future versions, missing media and invalid legacy scene references",()=>{
  for (const values of [{version:3},{source:""},{scenes:[{...legacy.scenes[0],sourceIndex:1}]}])
    assert.throws(()=>migrateEdit({...legacy,...values}));
});
