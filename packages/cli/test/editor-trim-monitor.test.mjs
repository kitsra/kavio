import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {execute, reviewHtml} from "../editor/project.mjs";

const project = {
  version: 2, width: 320, height: 180, fps: 30, duration: 4, waveform: [],
  words:[{word:"東京",start:0.4,end:0.58},{word:"へ",start:0.58,end:0.8}],
  sources: [
    {source: "outgoing.webm", offset: 0, duration: 2, audio: false},
    {source: "incoming.webm", offset: 2, duration: 2, audio: false}
  ],
  scenes: [
    {id: "outgoing", sourceIndex: 0, start: 0.4, end: 0.8},
    {id: "incoming", sourceIndex: 1, start: 2.2, end: 2.7}
  ]
};

test("two-up trim monitor previews a validated roll across recordings and applies one undoable edit", {
  skip: process.env.KAVIO_EDITOR_E2E !== "1"
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "kavio-trim-monitor-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=2", "-c:v", "libvpx-vp9", join(root, "outgoing.webm")]);
  await execute("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=blue:s=320x180:r=30:d=2", "-c:v", "libvpx-vp9", join(root, "incoming.webm")]);
  const pageFile = join(root, "review.html");
  await writeFile(pageFile, await reviewHtml(project));
  const {chromium} = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser = await chromium.launch({headless: true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 1000, height: 900}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.goto(pathToFileURL(pageFile).href);
  await page.waitForFunction(() => document.querySelector("#source")?.readyState > 0);

  await page.waitForFunction(()=>document.querySelector("#liveCaptions").textContent==="東京へ");
  assert.equal(await page.locator("#trimIncoming").getAttribute("src"),null);
  await page.locator("#trimMonitor summary").click();
  await page.waitForFunction(() => {
    const outgoing = document.querySelector("#trimOutgoing");
    const incoming = document.querySelector("#trimIncoming");
    return outgoing?.readyState > 0 && incoming?.readyState > 0;
  });
  assert.match(await page.locator("#trimOutgoingLabel").innerText(), /outgoing\.webm.*source frame 23.*00:00:00:11/i);
  assert.match(await page.locator("#trimIncomingLabel").innerText(), /incoming\.webm.*source frame 6.*00:00:00:12/i);

  await page.locator("#trimMonitorDelta").fill("2");
  await page.locator("#trimMonitorDelta").dispatchEvent("change");
  await page.waitForFunction(() => document.querySelector("#trimMonitorStatus")?.textContent.includes("+2-frame"));
  assert.match(await page.locator("#trimOutgoingLabel").innerText(), /source frame 25/);
  assert.match(await page.locator("#trimIncomingLabel").innerText(), /source frame 8/);
  assert.equal(await page.locator("#trimOutgoing").evaluate(node => node.src.endsWith("outgoing.webm")), true);
  assert.equal(await page.locator("#trimIncoming").evaluate(node => node.src.endsWith("incoming.webm")), true);
  await page.waitForFunction(() => {
    const outgoing = document.querySelector("#trimOutgoing");
    const incoming = document.querySelector("#trimIncoming");
    return !outgoing.seeking && !incoming.seeking && outgoing.readyState>=2 && incoming.readyState>=2 &&
      Math.abs(outgoing.currentTime - 25 / 30) < 0.001 && Math.abs(incoming.currentTime - 8 / 30) < 0.001;
  });

  await page.locator("#trimMonitorDelta").fill("99");
  await page.locator("#trimMonitorDelta").dispatchEvent("change");
  assert.equal(await page.locator("#trimMonitorApply").isDisabled(), true, "invalid draft cannot apply an older preview");
  await page.locator("#trimMonitorCancel").click();
  assert.match(await page.locator("#trimMonitorStatus").innerText(), /current cut/i);
  assert.equal(await page.locator("#undo").isDisabled(), true, "preview and cancel do not add history");

  await page.locator("#trimMonitorBack").click();
  await page.locator("#trimMonitor summary").click();
  await page.waitForFunction(()=>["trimOutgoing","trimIncoming"].every(id=>!document.getElementById(id).hasAttribute("src")));
  await page.locator("#trimMonitor summary").click();
  await page.waitForFunction(()=>document.querySelector("#trimIncoming").readyState>=2);
  assert.equal(await page.locator("#trimMonitorDelta").inputValue(),"0");
  await page.locator("#trimMonitorForward").click({modifiers: ["Shift"]});
  assert.match(await page.locator("#trimMonitorStatus").innerText(), /\+5-frame/);
  await page.locator("#trimMonitorApply").click();
  assert.match(await page.locator("#trimMonitorStatus").innerText(), /Undo restores/i);
  assert.equal(await page.locator("#undo").isDisabled(), false, "apply is one history transaction");
  const download = page.waitForEvent("download");
  await page.locator("#download").click();
  const rolled = JSON.parse(await readFile(await (await download).path(), "utf8"));
  assert.equal(rolled.scenes[0].end, 0.8 + 5 / 30);
  assert.equal(rolled.scenes[1].start, 2.2 + 5 / 30);

  await page.locator("#undo").click();
  const undoDownload = page.waitForEvent("download");
  await page.locator("#download").click();
  const restored = JSON.parse(await readFile(await (await undoDownload).path(), "utf8"));
  assert.deepEqual(restored.scenes, project.scenes);
  await page.locator("#trimMonitorForward").click();
  await page.locator("#scenes button").last().click();
  assert.ok(await page.locator("#trimMonitorApply").isDisabled());
  assert.equal(await page.locator("#trimIncoming").getAttribute("src"),null);
  await page.locator("#scenes button").first().click();
  assert.equal(await page.locator("#trimMonitorDelta").inputValue(),"0");
  assert.deepEqual(errors,[]);
});
