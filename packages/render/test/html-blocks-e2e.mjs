import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const doc = { version: "0.1", composition: { width: 160, height: 90, fps: 30, durationFrames: 60 }, assets: {}, layers: [], exports: [{ name: "test", format: "mp4", width: 160, height: 90 }] };

test("inert local HTML blocks have deterministic local windows across out-of-order main and fork capture", async t => {
  const { createLocalHtmlDriver } = await import("../dist/index.js");
  const root = await mkdtemp(join(tmpdir(), "kavio-html-blocks-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const index = join(root, "index.html"), block = join(root, "lower.html"), badge = join(root, "badge.html");
  await writeFile(index, `<style>@keyframes reveal{from{width:10px}to{width:110px}}.lower{height:30px;background:red;animation:reveal 1s linear both}</style><kavio-block name="lower" start-frame="15" duration-frames="30"></kavio-block>`);
  await writeFile(block, `<div class="lower">Local block <kavio-block name="badge" start-frame="5" duration-frames="10"></kavio-block></div>`);
  await writeFile(badge, `<span class="badge">Nested</span>`);
  const driver = await createLocalHtmlDriver(index, { blocks: { lower: block, badge } });
  let fork;
  try {
    await driver.open(doc);
    fork = await driver.fork();
    const inactive = await driver.renderFrame(0);
    const start = await driver.renderFrame(15);
    const nested = await driver.renderFrame(20);
    const middle = await driver.renderFrame(30);
    assert.notDeepEqual(inactive.bytes, start.bytes, "inactive block is hidden before its window");
    assert.notDeepEqual(start.bytes, middle.bytes, "block animation uses local frame time");
    assert.deepEqual((await fork.renderFrame(30)).bytes, middle.bytes);
    assert.deepEqual((await driver.renderFrame(20)).bytes, nested.bytes, "a nested block activates deterministically after an earlier inactive seek");
    assert.deepEqual((await driver.renderFrame(15)).bytes, start.bytes);
  } finally { await fork?.close(); await driver.close(); }
});

test("HTML blocks reject missing, malformed, cyclic, and invalid window declarations", async t => {
  const { createLocalHtmlDriver } = await import("../dist/index.js");
  const root = await mkdtemp(join(tmpdir(), "kavio-html-block-errors-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const index = join(root, "index.html"), a = join(root, "a.html"), b = join(root, "b.html");
  await writeFile(index, `<kavio-block name="missing" start-frame="0" duration-frames="1"></kavio-block>`);
  await assert.rejects(createLocalHtmlDriver(index, { blocks: {} }), /not declared/);
  await writeFile(index, `<kavio-block name="a" start-frame="zero" duration-frames="1"></kavio-block>`);
  await assert.rejects(createLocalHtmlDriver(index, { blocks: { a } }), /integer start-frame/);
  await writeFile(index, `<kavio-block name="a" start-frame="0" duration-frames="1"></kavio-block>`);
  await writeFile(a, `<kavio-block name="b" start-frame="0" duration-frames="1"></kavio-block>`);
  await writeFile(b, `<kavio-block name="a" start-frame="0" duration-frames="1"></kavio-block>`);
  await assert.rejects(createLocalHtmlDriver(index, { blocks: { a, b } }), /cycle/);
});

test("HTML inspection skips a block outside its frame window", async t => {
  const { inspectLocalHtml } = await import("../dist/index.js");
  const root = await mkdtemp(join(tmpdir(), "kavio-html-block-inspect-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const index = join(root, "index.html"), block = join(root, "hidden.html");
  await writeFile(index, `<kavio-block name="later" start-frame="30" duration-frames="10"></kavio-block>`);
  await writeFile(block, `<div id="later" style="opacity:0">Later</div>`);
  const result = await inspectLocalHtml(doc, index, { blocks: { later: block }, frames: [0] });
  assert.ok(!result.findings.some(finding => finding.target === "#later"), "inactive blocks do not generate visibility findings");
});

test("HTML blocks reject ambiguous timing, undeclared imports and malformed siblings", async t => {
  const {createLocalHtmlDriver,createTrustedLocalHtmlDriver} = await import("../dist/index.js");
  const dir = await mkdtemp(join(tmpdir(),"kavio-block-invalid-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const index = join(dir,"index.html"), a = join(dir,"a.html");
  await writeFile(a,"<p>Title</p>");
  const tag = '<kavio-block name="a" start-frame="0" duration-frames="4"></kavio-block>';
  await writeFile(index,tag);
  await assert.rejects(createLocalHtmlDriver(index),/not declared/);
  await assert.rejects(createTrustedLocalHtmlDriver(index,{blocks:{a},seek(){}}),/static local/);
  for(const [html,error] of [
    [tag+'<kavio-block name="bad">', /closing tag/],
    [tag.replace('name=', 'start-frame="3" name='),/duplicate/],
    [tag.replace('name=', 'other="3" name='),/Unknown/],
    [tag.replace('name=', 'onclick="run()" name='),/Unknown/],
    ['<section data-kavio-block-start="5"></section>'+tag,/reserved/]
  ]) {
    await writeFile(index,html);
    await assert.rejects(createLocalHtmlDriver(index,{blocks:{a}}),error);
  }
});
