import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCatalog } from "../../mcp/dist/catalog.js";

const cli = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const document = {version:"0.1",composition:{width:160,height:90,fps:30,durationFrames:6,background:"#000000"},
  assets:{},layers:[],exports:[{name:"sample",format:"mp4",width:160,height:90}]};

test("CLI and MCP share offline block resolution, frame windows and layout inspection", async t => {
  const dir = await mkdtemp(join(tmpdir(),"kavio-block-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const html = join(dir,"index.html"), input = join(dir,"composition.json"), map = join(dir,"blocks.json");
  const htmlBlocks = {tag:join(dir,"tag.html")};
  await writeFile(input,JSON.stringify(document));
  await writeFile(map,JSON.stringify(htmlBlocks));
  await writeFile(html,'<!doctype html><style>section{display:block!important}</style><body><kavio-block name="tag" start-frame="2" duration-frames="2"></kavio-block></body>');
  await writeFile(htmlBlocks.tag,'<div id="outside" style="position:absolute;left:120px;top:10px;width:80px;height:60px;background:red">Tag</div>');
  const tools = createCatalog().tools;
  for (const name of ["render","plan_render","inspect_html"])
    assert.equal(tools.find(tool => tool.name === name).inputSchema.properties.htmlBlocks.type,"object");
  const report = await tools.find(tool=>tool.name==="inspect_html").handler({document,html,htmlBlocks});
  assert.ok(report.ok,JSON.stringify(report.errors));
  const args = [input,"--html",html,"--html-blocks",map,"--json"];
  const inspect = JSON.parse(execFileSync(process.execPath,[cli,"inspect",...args]));
  assert.deepEqual(inspect.html,report.data);
  assert.deepEqual(inspect.html.findings.filter(f=>f.code==="OFF_CANVAS" && f.target==="#outside").map(f=>f.frame),[3]);
  const result = JSON.parse(execFileSync(process.execPath,[cli,"render",...args,"--out",dir]));
  assert.ok(result.ok,JSON.stringify(result));
  const data = execFileSync("ffmpeg",["-v","error","-i",result.outputs[0].outputPath,"-f","rawvideo","-pix_fmt","rgb24","-"]);
  assert.equal(data.length,6*160*90*3);
  assert.deepEqual(Array.from({length:6},(_,frame)=>data[((frame*90+55)*160+140)*3]>170), [false,false,true,true,false,false]);
  const bad = await tools.find(tool=>tool.name==="plan_render").handler({document,html,htmlBlocks:{tag:123}});
  assert.equal(bad.errors[0].path,"htmlBlocks");
  const noHtml = spawnSync(process.execPath,[cli,"inspect",input,"--html-blocks",map,"--json"],{encoding:"utf8"});
  assert.notEqual(noHtml.status,0);
  assert.match(noHtml.stdout+noHtml.stderr,/--html-blocks requires --html/);
});
