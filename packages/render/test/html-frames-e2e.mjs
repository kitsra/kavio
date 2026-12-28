import test from "node:test";
import assert from "node:assert/strict";
import { PlaywrightDriver } from "../dist/index.js";

const doc = { version: "0.1", composition: { width: 160, height: 90, fps: 30, durationFrames: 60 },
  assets: {}, layers: [], exports: [{ name: "test", format: "mp4", width: 160, height: 90 }] };

test("CSS capture is frame-addressable across out-of-order main and fork requests", async () => {
  const driver = new PlaywrightDriver({
    htmlStyles: "@keyframes move { from { transform:translateX(0) } to { transform:translateX(100px) } } main{width:32px;height:60px;background:red;animation:move 1s linear both}",
    renderHtmlFrame: () => "<main></main>"
  });
  let fork;
  try {
    await driver.open(doc);
    fork = await driver.fork();
    const middle = await driver.renderFrame(15);
    const start = await driver.renderFrame(0);
    assert.notDeepEqual(start.bytes, middle.bytes);
    assert.deepEqual((await fork.renderFrame(15)).bytes, middle.bytes);
    assert.deepEqual((await driver.renderFrame(15)).bytes, middle.bytes);
  } finally {
    await fork?.close();
    await driver.close();
  }
});

test("broken embedded images fail capture with an asset diagnostic", async () => {
  const driver = new PlaywrightDriver({ renderHtmlFrame: () => '<img src="data:image/png;base64,AAAA">' });
  try {
    await driver.open(doc);
    await assert.rejects(driver.renderFrame(0), /Unable to decode HTML frame image/);
  } finally {
    await driver.close();
  }
});

test("offline HTML driver loads declared CSS, seeks deterministically and rejects active content", async t => {
  const { createLocalHtmlDriver } = await import("../dist/index.js");
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "kavio-html-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "index.html");
  const css = join(dir, "style.css");
  await writeFile(file, '<!doctype html><link rel="stylesheet" href="style.css"><main>title</main>');
  await writeFile(css, '@keyframes move {from{transform:translateX(0)}to{transform:translateX(100px)}}main{background:red;width:40px;height:40px;animation:move 1s linear both}');
  const driver = await createLocalHtmlDriver(file, { assets: { "style.css": css } });
  t.after(() => driver.close());
  await driver.open(doc);
  const mid = await driver.renderFrame(15);
  assert.notDeepEqual((await driver.renderFrame(0)).bytes, mid.bytes);
  const fork = await driver.fork();
  try {
    assert.deepEqual((await fork.renderFrame(15)).bytes, mid.bytes);
  } finally { await fork.close(); }
  const missing = await createLocalHtmlDriver(file);
  try { await assert.rejects(missing.open(doc), /Undeclared local HTML assets: .*style.css/); }
  finally { await missing.close(); }
  await writeFile(file, "<script>throw new Error('never execute')</script>");
  await assert.rejects(createLocalHtmlDriver(file), /Static HTML imports/);
});

test("HTML QA detects setup and layout problems on the selected frame in SDK, CLI and MCP", async t => {
  const { inspectLocalHtml } = await import("../dist/index.js");
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const { createCatalog } = await import("../../mcp/dist/catalog.js");
  const dir = await mkdtemp(join(tmpdir(),"kavio-html-audit-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const html = join(dir,"title.html");
  const input = join(dir,"doc.json");
  await writeFile(input,JSON.stringify(doc));
  await writeFile(html,`<!doctype html><style>
    body{margin:0;background:#fff} #outside{position:absolute;left:155px;top:5px;width:50px}
    #crop{width:20px;white-space:nowrap;overflow:hidden;color:#ddd}
    #hidden{opacity:0} #missing{animation:misspelled 1s linear both}
    </style><div id="outside">Past</div><div id="crop">Too much text</div>
    <div id="hidden">Hidden</div><div id="missing">Cue</div>`);
  const result = await inspectLocalHtml(doc,html);
  assert.deepEqual(result.frames,[0,30,59]);
  const codes = result.findings.filter(f=>f.frame===0).map(f=>f.code);
  for(const code of ["LOW_CONTRAST","CLIPPED_TEXT","OFF_CANVAS","INVISIBLE","MISSING_KEYFRAMES"])
    assert.ok(codes.includes(code),code);
  assert.ok(!codes.includes("UNSTABLE_FRAME"));
  await assert.rejects(inspectLocalHtml(doc,html,{frames:[60]}),/in-range/);
  const tool = createCatalog().tools.find(t=>t.name==="inspect_html");
  const mcp = await tool.handler({document:doc,html,frames:[30]});
  assert.deepEqual(mcp.data.findings,result.findings.filter(f=>f.frame===30));
  const cli = JSON.parse(execFileSync(process.execPath,[new URL("../../cli/dist/index.js",import.meta.url).pathname,
    "inspect",input,"--html",html,"--json"]));
  assert.deepEqual(cli.html,result);
});

test("HTML main and fork use the selected preset clock without modifying the source", async () => {
  const options = {
    htmlStyles: "@keyframes x{from{width:10px}to{width:110px}}main{height:30px;background:red;animation:x 1s linear both}",
    renderHtmlFrame: () => "<main></main>"
  };
  const reference = new PlaywrightDriver(options), driver = new PlaywrightDriver(options);
  const preset = { ...doc, exports:[{ ...doc.exports[0], fps:60 }] };
  let fork;
  try {
    await reference.open(doc);
    await driver.open(preset);
    fork = await driver.fork();
    const expected = (await reference.renderFrame(15)).bytes;
    for (const d of [driver,fork]) assert.deepEqual((await d.renderFrame(30)).bytes, expected);
    assert.equal(preset.composition.fps,30);
  } finally { await fork?.close(); await driver.close(); await reference.close(); }
});

test("trusted SDK HTML timelines seek deterministically in isolated main and fork pages", async () => {
  const { createGsapPausedTimelineSeek, createLocalHtmlDriver } = await import("../dist/html-composition.js");
  const encoder = new TextEncoder();
  const localHtml = new Map([
    ["/index.html", { contentType: "text/html; charset=utf-8", body: encoder.encode('<script src="timeline.js"></script><main></main>') }],
    ["/timeline.js", { contentType: "text/javascript", body: encoder.encode(`globalThis.timeline={pause(){return this},time(seconds){document.querySelector("main").style.cssText="width:32px;height:60px;background:rgb("+Math.round(seconds*100)+",0,0)";return this}}`) }]
  ]);
  const clocks = [], seekGsap = createGsapPausedTimelineSeek("timeline");
  const driver = new PlaywrightDriver({
    localHtml,
    trustedHtmlTimeline: {
      setup: page => page.evaluate('document.documentElement.dataset.timelineSetup="ready"'),
      seek: async (page, clock) => { clocks.push({ ...clock }); await seekGsap(page, clock); },
      timeoutMs: 250
    }
  });
  let fork;
  try {
    await driver.open(doc);
    const middle = await driver.renderFrame(15);
    const start = await driver.renderFrame(0);
    fork = await driver.fork();
    assert.notDeepEqual(start.bytes, middle.bytes);
    assert.deepEqual((await fork.renderFrame(15)).bytes, middle.bytes);
    assert.deepEqual((await driver.renderFrame(15)).bytes, middle.bytes);
    assert.deepEqual(clocks.map(({ frame, fps, seconds }) => [frame, fps, seconds]), [
      [15, 30, 0.5], [0, 30, 0], [15, 30, 0.5], [15, 30, 0.5]
    ]);
  } finally { await fork?.close(); await driver.close(); }

  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = await mkdtemp(join(tmpdir(), "kavio-html-static-"));
  try {
    const file = join(directory, "index.html");
    await writeFile(file, "<main>static</main>");
    let setupCalls = 0;
    // Runtime extra fields must remain inert: the static factory exposes no page code hook.
    const staticDriver = await createLocalHtmlDriver(file, { setup: () => { setupCalls += 1; } });
    try { await staticDriver.open(doc); await staticDriver.renderFrame(0); }
    finally { await staticDriver.close(); }
    assert.equal(setupCalls, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("trusted SDK HTML timelines reject malformed and hung seek adapters within their timeout", async () => {
  const encoder = new TextEncoder();
  const localHtml = new Map([["/index.html", { contentType: "text/html; charset=utf-8", body: encoder.encode("<main></main>") }]]);
  const malformed = new PlaywrightDriver({
    localHtml,
    trustedHtmlTimeline: { seek: async page => page.evaluate("throw new Error('bad timeline')"), timeoutMs: 100 }
  });
  try {
    await malformed.open(doc);
    await assert.rejects(malformed.renderFrame(0), /bad timeline/);
  } finally { await malformed.close(); }
  const hung = new PlaywrightDriver({
    localHtml,
    trustedHtmlTimeline: { seek: () => new Promise(() => {}), timeoutMs: 20 }
  });
  try {
    await hung.open(doc);
    await assert.rejects(hung.renderFrame(0), /seek timed out after 20ms/);
  } finally { await hung.close(); }
});

test("trusted SDK factory restricts script declarations and revokes callback page access", async t => {
  const { createTrustedLocalHtmlDriver, createLocalHtmlDriver } = await import("../dist/index.js");
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "kavio-trusted-sdk-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "index.html"), script = join(dir, "time.js");
  await writeFile(file, '<main></main><script src="time.js"></script>');
  await writeFile(script, 'globalThis.seekTo = f => document.body.style.background = f ? "red" : "blue"');
  const assets = { "time.js": script };
  await assert.rejects(createLocalHtmlDriver(file, { assets }), /Static HTML/);
  await assert.rejects(createTrustedLocalHtmlDriver(file, { assets }), /seek function/);
  await assert.rejects(createTrustedLocalHtmlDriver(file, { assets: { "bad.constructor": script }, seek() {} }), /unsupported HTML asset/);
  let pageHandle;
  const driver = await createTrustedLocalHtmlDriver(file, { assets, seek: async (page, clock) => {
    pageHandle = page;
    await page.evaluate("seekTo(" + clock.frame + ")");
  } });
  try {
    await driver.open(doc);
    const start = await driver.renderFrame(0);
    await assert.rejects(pageHandle.evaluate("seekTo(1)"), /expired/);
    assert.notDeepEqual((await driver.renderFrame(1)).bytes, start.bytes);
  } finally { await driver.close(); }
});

test("trusted inspection detects instability isolated to a later frame and static inspection cannot run callbacks",async t=>{
  const {inspectLocalHtml,inspectTrustedLocalHtml} = await import("../dist/index.js");
  const {mkdtemp,writeFile,rm} = await import("node:fs/promises");
  const {tmpdir} = await import("node:os");
  const {join} = await import("node:path");
  const dir=await mkdtemp(join(tmpdir(),"kavio-replay-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,"review.html");
  await writeFile(file,"<main>Title</main>");
  const calls=[];
  const options={frames:[0,12,24,12],seek:async(page,{frame})=>{
    const changed = frame===12 && calls.includes(frame);
    calls.push(frame);
    await page.evaluate(`document.body.style.backgroundColor = "${changed?"red":"blue"}"`);
  }};
  await inspectLocalHtml(doc,file,options);
  assert.deepEqual(calls,[]);
  const report=await inspectTrustedLocalHtml(doc,file,options);
  assert.deepEqual(calls,[0,12,24,0,12,24]);
  assert.deepEqual(report.findings.filter(item=>item.code==="UNSTABLE_FRAME").map(item=>item.frame),[12]);
});
