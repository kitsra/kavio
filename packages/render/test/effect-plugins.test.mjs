import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyEffectPlugin, renderComposition } from "../dist/index.js";

const preset = name => JSON.parse(readFileSync(new URL("../../../examples/effect-plugins/"+name+".json",import.meta.url)));
const mono = preset("monochrome");
const size = {width:160,height:90};
const doc = {version:"0.1",composition:{...size,durationFrames:4,fps:24},assets:{},
  layers:[{id:"subject",type:"shape",shape:"rect",size,position:{x:80,y:45},anchor:"center",
    fill:"#ff0000",startFrame:0,durationFrames:4}],exports:[{name:"test",format:"mp4",...size}]};
const request = {id:mono.id,revision:1,layerId:"subject",amount:1};

test("declarative effects expand reproducibly without mutating the inputs",()=>{
  const soft = preset("soft-focus");
  const expanded = applyEffectPlugin(doc,soft,{...request,id:soft.id,amount:0.5});
  assert.deepEqual(expanded.layers[0].effects,[{type:"blur",radius:4},{type:"brightness",value:1.05}]);
  assert.equal(doc.layers[0].effects,undefined);
  assert.deepEqual(soft,preset("soft-focus"));
  assert.deepEqual(applyEffectPlugin(doc,mono,request),JSON.parse(JSON.stringify(applyEffectPlugin(doc,mono,request))));
});
test("reject unknown versions, executable fields, invalid effects and accidental stacking",()=>{
  for (const patch of [{apiVersion:2},{script:"bad"},{effects:[{type:"blur",radius:1000}]},
    {effects:[{type:"unknown",value:1}]},{effects:[{type:"tint",color:"url(local)"}]}])
    assert.throws(()=>applyEffectPlugin(doc,{...mono,...patch},request),/Invalid effect plugin/);
  for (const patch of [{revision:2},{amount:NaN},{layerId:"missing"}])
    assert.throws(()=>applyEffectPlugin(doc,mono,{...request,...patch}),/Invalid effect plugin/);
  assert.throws(()=>applyEffectPlugin(applyEffectPlugin(doc,mono,request),mono,request),/duplicate/);
});
test("monochrome produces a neutral midtone from the red control in decoded video",
  {skip:process.env.KAVIO_EDITOR_E2E !== "1"}, async t=>{
    const outDir = mkdtempSync(join(tmpdir(),"kavio-plugin-"));
    t.after(()=>rmSync(outDir,{force:true,recursive:true}));
    for (const amount of [0,1]) {
      const result = await renderComposition(applyEffectPlugin(doc,mono,{...request,amount}),
        {preset:"test",outDir,outputName:amount+".mp4"});
      assert.ok(result.ok,JSON.stringify(result.errors));
      const rgb = execFileSync("ffmpeg",["-v","error","-i",result.outputPath,"-frames:v","1","-vf","scale=1:1",
        "-pix_fmt","rgb24","-f","rawvideo","-"]);
      if (amount === 0) assert.ok(rgb[0]>220 && rgb[1]<20 && rgb[2]<20,String([...rgb]));
      else assert.ok(Math.max(...rgb)-Math.min(...rgb)<6 && rgb[0]>15 && rgb[0]<180,String([...rgb]));
    }
  });
