import { backendTest } from "./backend.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyExportPreset, resolveDocumentProps } from "../../packages/core/dist/index.js";
import { getDirectRenderSupport, getNativeRenderSupport, renderComposition } from "../../packages/render/dist/index.js";
import { ff } from "../../benchmarks/agent-editing/cuts.mjs";
import { convert } from "./migrate.mjs";
import { corpus } from "./corpus.mjs";

const path = file => fileURLToPath(new URL("../../"+file,import.meta.url));
function bind({file,name},src,matte) {
  const doc = JSON.parse(readFileSync(path(file)));
  const props = {};
  if (doc.props?.clipUrl) props.clipUrl = src;
  if (doc.props?.logoUrl) props.logoUrl = matte;
  if (name === "visual-fixtures/fixed-frame") {
    doc.exports.push({...doc.exports[0],format:"png",name:"poster",frame:29});
  }
  if (name === "valid-masks") doc.assets.matte.src = matte;
  if (name === "quote-card") Object.assign(props,{quote:"Check every frame",author:"Kavio"});
  if (name === "video-pip") doc.assets.main.src = doc.assets.inset.src = src;
  if (name === "kavio-promo/generated") {
    for (const asset of Object.values(doc.assets)) {
      const match = asset.src.match(/(?:^|\/)((?:examples\/kavio-promo\/assets\/screenshots|site\/assets\/brand)\/[\w-]+\.png)$/);
      assert.ok(match,asset.src);
      asset.src = path(match[1]);
    }
  }
  return {doc,props};
}

function decoded(result,frames) {
  const hashes = ff("-i",result.outputPattern ?? result.outputPath,"-map","0:v:0","-pix_fmt","rgba",
    "-fps_mode","passthrough","-f","framehash","-hash","sha256","-").toString().trim().split("\n");
  assert.equal(hashes.filter(line=>!line.startsWith("#")).length,frames);
  return hashes;
}

test("all composition presets retain decoded timing and RGBA pixels", {
  skip:process.env.KAVIO_MIGRATION_E2E !== "1"
}, async t=>{
  const dir = mkdtempSync(join(tmpdir(),"kavio-corpus-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const src = join(dir,"clip.mp4");
  const matte = join(dir,"matte.png");
  ff("-f","lavfi","-i","testsrc2=s=320x180:r=30:d=10","-c:v","libx264","-preset","ultrafast",src);
  ff("-f","lavfi","-i","color=black@0:s=640x360,format=rgba,drawbox=x=100:y=50:w=440:h=260:color=white:t=fill:replace=1","-frames:v","1",matte);
  for (const entry of corpus) {
    const {doc,props} = bind(entry,src,matte);
    const candidate = convert(doc,"1.0-rc.9");
    const restored = convert(JSON.parse(JSON.stringify(candidate.document)),"0.1").document;
    const resolved = resolveDocumentProps(doc,props);
    assert.ok(resolved.ok,JSON.stringify(resolved.errors));
    let referenceFrame;
    for (const preset of doc.exports) {
      const view = applyExportPreset(resolved.value,preset.name);
      const native = getNativeRenderSupport(view);
      assert.equal(native.ok,entry.native,entry.name+" "+JSON.stringify(native));
      assert.equal(getDirectRenderSupport(view).ok,false,entry.name);
      const modes = [{renderMode:"browser-overlay"}];
      if (entry.native) {
        modes.push({renderMode:"native",compositor:"cpu"});
        if (process.platform === "darwin") modes.push({renderMode:"native",compositor:"metal"});
      }
      for (const mode of modes) {
        const rejected = entry.name==="native-transitions" && mode.compositor==="metal";
        const title = [entry.name,preset.name,mode.compositor??mode.renderMode].join(" ");
        await backendTest(t,mode,rejected ? title+" rejects unsupported transitions" : title,async()=>{
          const hashes = [];
          for (const input of [doc,restored]) {
            const outDir = mkdtempSync(join(dir,"render-"));
            const result = await renderComposition(input,{...mode,propValues:props,preset:preset.name,outDir});
            if (rejected) {
              assert.equal(result.ok,false);
              assert.equal(result.errors[0].code,"ASSET_UNSUPPORTED");
              assert.equal(result.errors[0].path,"compositor");
              assert.match(result.errors[0].message,/transition effects.*CPU/);
              continue;
            }
            assert.ok(result.ok,JSON.stringify(result.errors));
            assert.equal(result.timings.renderMode,mode.renderMode);
            if (mode.compositor) assert.equal(result.native.compositor,mode.compositor);
            const lines = decoded(result,preset.format==="png" ? 1 : view.composition.durationFrames);
            if (entry.name === "visual-fixtures/fixed-frame") {
              const pixels = lines.filter(line=>!line.startsWith("#")).map(line=>line.split(",").at(-1).trim());
              if (preset.format==="png-sequence") referenceFrame = pixels[29];
              else assert.equal(pixels[0],referenceFrame,"poster must match sequence frame 29");
            }
            hashes.push(lines);
            rmSync(outDir,{recursive:true,force:true});
          }
          if (rejected) return;
          assert.equal(hashes.length,2);
          assert.deepEqual(hashes[1],hashes[0]);
        });
      }
    }
  }
});
