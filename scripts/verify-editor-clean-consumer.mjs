// Run at each stage of the offline guest. The bare OS adds a final browser stage.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { diagnoseEditor } from "@kitsra/kavio-render/editor";
const root = "node_modules/@kitsra/kavio-cli";
const cli = join(root, JSON.parse(readFileSync(join(root,"package.json"))).bin.kavio);
function invoke(expected, ...args) {
  const result = spawnSync(process.execPath,[cli,"--json",...args],{encoding:"utf8",timeout:30000});
  assert.equal(result.status,expected,result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}
const stage = process.argv[2];
assert.equal(process.platform,process.argv[3] ?? "linux");
const report = invoke(stage === "before" ? 1 : 0,"doctor","--require",stage === "browser" ? "render" : "render-video");
const sdk = await diagnoseEditor();
for (const name of ["edit","render-video","render"]) assert.deepEqual(report.workflows[name],sdk.workflows[name]);
const mcpRoot = "node_modules/@kitsra/kavio-mcp";
const server = join(mcpRoot, JSON.parse(readFileSync(join(mcpRoot,"package.json"))).bin["kavio-mcp"]);
const client = new Client({name:"clean-"+process.platform+"-consumer",version:"1"});
try {
  await client.connect(new StdioClientTransport({command:process.execPath,args:[server],
    env:{...process.env,KAVIO_EDIT_ROOT:process.cwd()}}));
  const result = await client.callTool({name:"doctor_edit",arguments:{}});
  assert.ok(!result.isError);
  const remote = JSON.parse(result.content[0].text);
  assert.deepEqual(remote.workflows,sdk.workflows);
  assert.deepEqual(remote.checks,sdk.checks);
} finally {
  await client.close();
}
const evidence = {stage, clients:["cli","sdk","mcp-stdio"], node:process.version, arch:process.arch, workflows:sdk.workflows};
if (stage === "before") {
  assert.deepEqual(sdk.workflows.render.blockers,["ffmpeg","ffprobe","renderer","chromium"]);
  assert.deepEqual(sdk.workflows.edit.blockers,["ffmpeg","ffprobe"]);
} else if (stage === "browser") {
  assert.equal(sdk.workflows.render.ready,true);
  evidence.chromium = sdk.checks.find(c => c.id === "chromium");
  assert.equal(evidence.chromium.evidence,"captured-frame");
  const input = "timed/revision.json";
  const info = invoke(0,"edit-inspect",input);
  const request = {baseRevision:info.revision,operations:[{op:"set_captions",enabled:true}]};
  writeFileSync("timed/enable.json",JSON.stringify(request));
  const args = ["edit-apply",input,"--ops","timed/enable.json"];
  const plan = invoke(0,...args,"--dry-run");
  const sibling = "timed/captioned.json";
  assert.equal(invoke(0,...args,"--out",sibling).revision,plan.revision);
  const output = "timed/captioned.mp4";
  const cut = invoke(0,"edit-render",sibling,"--revision",plan.revision,"--out",output);
  assert.equal(cut.frames,30);
  assert.equal(cut.backends["browser-overlay"],1);
  assert.equal(invoke(0,"audit-media",output,"--expected-sha256",cut.sha256).passed,true);
  assert.equal(invoke(0,"edit-inspect",input).revision,info.revision);
  evidence.cut = {revision:cut.revision,frames:cut.frames,backends:cut.backends,sha256:cut.sha256,
    sample:readFileSync(output,"base64")};
} else {
  assert.equal(stage,"after");
  assert.deepEqual(sdk.workflows.render.blockers,["chromium"]);
  assert.equal(sdk.workflows["render-video"].ready,true);
  evidence.checks = sdk.checks.filter(row => row.available);
  assert.equal(evidence.checks.find(c => c.id === "mp4")?.evidence,"decoded-h264-aac");
  evidence.cuts = [];
  for (const [folder, flags] of [["silent",["--no-speech"]],["timed",["--words","words.json"]]]) {
    const first = invoke(0,"edit","take.mp4",...flags,"--out",folder);
    assert.equal(first.words,folder === "silent" ? 0 : 1);
    const input = folder+"/edit.json";
    const info = invoke(0,"edit-inspect",input);
    const operations = [{op:"trim_scene",id:info.scenes[0].id,start:0.2,end:1.2}];
    if (folder === "timed") operations.push({op:"set_captions",enabled:false});
    const request = folder+"/request.json";
    writeFileSync(request,JSON.stringify({baseRevision:info.revision,operations}));
    const apply = ["edit-apply",input,"--ops",request];
    const plan = invoke(0,...apply,"--dry-run");
    const revision = folder+"/revision.json";
    assert.equal(invoke(0,...apply,"--out",revision).revision,plan.revision);
    const out = folder+"/cut.mp4";
    const cut = invoke(0,"edit-render",revision,"--revision",plan.revision,"--out",out);
    assert.equal(cut.frames,30);
    assert.equal(cut.backends["ffmpeg-direct"],1);
    assert.equal(invoke(0,"audit-media",out,"--expected-sha256",cut.sha256).passed,true);
    assert.equal(invoke(0,"edit-inspect",input).revision,info.revision);
    evidence.cuts.push({folder,words:first.words,frames:cut.frames,revision:plan.revision,sha256:cut.sha256, sample:readFileSync(out,"base64")});
  }
}
console.log(JSON.stringify(evidence));
