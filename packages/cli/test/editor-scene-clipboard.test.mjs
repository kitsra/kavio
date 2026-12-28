import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {reviewHtml} from "../editor/project.mjs";
import {motionKit} from "../editor/motion.mjs";

const title=motionKit().make("title",{start:0,end:1},30);
title.text="Copied title";
const project={
  version:1,
  duration:3,
  width:320,
  height:180,
  fps:30,
  audio:true,
  source:"missing.webm",
  waveform:[],
  words:[{word:"removed",start:2.25,end:2.5}],
  removedWordIndexes:[0],
  scenes:[
    {id:"copy-me",start:0,end:1,motion:[title],audioGain:0.35},
    {id:"selected-target",start:1,end:2,motion:[]},
    {id:"tail",start:2,end:3,motion:[]}
  ]
};

test("scene clipboard snapshots rich scenes, pastes after selection, and never restores removed speech",{
  skip:process.env.KAVIO_EDITOR_E2E!=="1"
},async t=>{
  const {chromium}=createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const root=await mkdtemp(join(tmpdir(),"kavio-scene-clipboard-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,"review.html");
  await writeFile(file,await reviewHtml(project));
  const browser=await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(pathToFileURL(file).href);
  await page.locator("#copyScene").waitFor();
  assert.equal(await page.locator("#pasteScene").isDisabled(),true,"paste requires an explicit scene snapshot");

  await page.locator("#copyScene").click();
  assert.match(await page.locator("#sceneClipboardStatus").textContent(),/copied/i);

  // Mutating the origin after copying proves that the clipboard is a deep,
  // immutable snapshot rather than a live reference to the selected scene.
  await page.locator("#clipGain").fill("0.80");
  await page.locator("#clipGain").blur();
  await page.locator(".scene").nth(1).click();
  await page.locator("#pasteScene").click();
  assert.equal(await page.locator(".scene").count(),4,"paste inserts exactly one scene");
  assert.match(await page.locator("#sceneClipboardStatus").textContent(),/paste|insert/i);

  let download=page.waitForEvent("download");
  await page.locator("#download").click();
  const saved=JSON.parse(await readFile(await (await download).path(),"utf8"));
  assert.deepEqual(saved.removedWordIndexes,[0],"scene paste must not restore removed speech");
  assert.equal(saved.scenes[0].audioGain,0.8,"the origin may change after copy");
  const copied=saved.scenes[2];
  assert.equal(copied.audioGain,0.35,"paste retains the gain captured at copy time");
  assert.deepEqual(copied.motion,project.scenes[0].motion,"paste retains copied motion data");
  assert.deepEqual([copied.start,copied.end],[0,1],"paste keeps the copied source range");
  assert.notEqual(copied.id,"copy-me","paste assigns a fresh scene id");
  assert.equal(new Set(saved.scenes.map(scene=>scene.id)).size,saved.scenes.length,"scene ids remain unique");

  await page.locator("#undo").click();
  assert.equal(await page.locator(".scene").count(),3,"paste is one undoable transaction");
  await page.locator("#redo").click();
  assert.equal(await page.locator(".scene").count(),4,"redo restores the pasted scene");
  assert.match(await page.locator("#sceneClipboardStatus").textContent(),/paste|insert/i);

  // A scene covering an already deleted transcript range is deliberately not
  // pasteable: copying a visual cut must never reintroduce removed speech.
  await page.locator(".scene").nth(3).click();
  await page.locator("#copyScene").click();
  await page.locator(".scene").first().click();
  await page.locator("#pasteScene").click();
  assert.equal(await page.locator(".scene").count(),4,"speech-unsafe paste is atomic");
  assert.match(await page.locator("#sceneClipboardStatus").textContent(),/restore removed speech/i);
});

test("scene range selection is contiguous in either direction and snapshots an immutable ordered clipboard",{
  skip:process.env.KAVIO_EDITOR_E2E!=="1"
},async t=>{
  const {chromium}=createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const root=await mkdtemp(join(tmpdir(),"kavio-scene-range-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,"review.html");
  await writeFile(file,await reviewHtml(project));
  const browser=await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(pathToFileURL(file).href);

  await page.locator(".scene").nth(1).click({modifiers:["Shift"]});
  assert.equal(await page.locator(".scene.range-selected").count(),2,"forward shift-click selects a contiguous range");
  assert.match(await page.locator("#sceneSelectionStatus").textContent(),/selected scenes 1 through 2 .*2 total/i);
  await page.locator("#clipGain").fill("0.40");
  await page.locator("#clipGain").blur();
  assert.equal(await page.locator(".scene.range-selected").count(),1,"an edit clears rendered range highlighting");
  assert.match(await page.locator("#sceneSelectionStatus").textContent(),/scene 2 selected/i);
  await page.locator("#undo").click();
  await page.locator(".scene").first().click();
  await page.locator(".scene").nth(1).click({modifiers:["Shift"]});
  await page.locator("#copyScene").click();
  assert.match(await page.locator("#sceneClipboardStatus").textContent(),/copied 2 scenes.*1.*2/i);

  // Normal selection clears the visual range, and later edits cannot mutate
  // the copied snapshot that will be pasted after the active scene.
  await page.locator(".scene").nth(0).click();
  assert.equal(await page.locator(".scene.range-selected").count(),1,"normal selection clears a range to one scene");
  await page.locator("#clipGain").fill("0.80");
  await page.locator("#clipGain").blur();
  await page.locator(".scene").nth(2).click();
  await page.locator("#pasteScene").click();
  assert.equal(await page.locator(".scene").count(),5,"a two-scene clipboard pastes both snapshots");
  let download=page.waitForEvent("download");
  await page.locator("#download").click();
  const saved=JSON.parse(await readFile(await (await download).path(),"utf8"));
  assert.deepEqual(saved.scenes.slice(3).map(scene=>[scene.start,scene.end]),[[0,1],[1,2]],
    "clipboard order follows the original timeline rather than click direction");
  assert.equal(saved.scenes[3].audioGain,0.35,"range clipboard keeps the captured gain");
  assert.deepEqual(saved.scenes[3].motion,project.scenes[0].motion,"range clipboard keeps the captured motion");
  assert.equal(new Set(saved.scenes.map(scene=>scene.id)).size,saved.scenes.length,"range paste refreshes every scene id");
  await page.locator("#undo").click();
  assert.equal(await page.locator(".scene").count(),3,"range paste is one undo transaction");
  assert.equal(await page.locator(".scene.range-selected").count(),1,"undo clears a prior range selection");

  await page.goto(pathToFileURL(file).href);
  await page.locator(".scene").nth(2).click();
  await page.locator(".scene").nth(1).click({modifiers:["Shift"]});
  assert.equal(await page.locator(".scene.range-selected").count(),2,"backward shift-click selects the same contiguous interval");
  assert.match(await page.locator("#sceneSelectionStatus").textContent(),/selected scenes 2 through 3 .*2 total/i);

  await page.goto(pathToFileURL(file).href);
  await page.locator(".scene").first().click();
  await page.locator(".scene").nth(1).click({modifiers:["Shift"]});
  await page.locator("#later").click();
  assert.equal(await page.locator(".scene.range-selected").count(),1,"moving a range clears it to one active scene");
  download=page.waitForEvent("download");
  await page.locator("#download").click();
  let revised=JSON.parse(await readFile(await (await download).path(),"utf8"));
  assert.deepEqual(revised.scenes.map(scene=>scene.id),["tail","copy-me","selected-target"],
    "Later moves the selected contiguous block without changing its ids");
  await page.locator("#undo").click();

  await page.locator(".scene").nth(1).click();
  await page.locator(".scene").nth(2).click({modifiers:["Shift"]});
  await page.locator("#earlier").click();
  download=page.waitForEvent("download");
  await page.locator("#download").click();
  revised=JSON.parse(await readFile(await (await download).path(),"utf8"));
  assert.deepEqual(revised.scenes.map(scene=>scene.id),["selected-target","tail","copy-me"],
    "Earlier moves a trailing selected block without changing its ids");
  await page.locator("#undo").click();

  await page.locator(".scene").first().click();
  await page.locator(".scene").nth(1).click({modifiers:["Shift"]});
  await page.locator("#duplicateScene").click();
  assert.equal(await page.locator(".scene").count(),5,"duplicate copies the complete selected range");
  assert.equal(await page.locator(".scene.range-selected").count(),1,"duplicate clears the source range");
  download=page.waitForEvent("download");
  await page.locator("#download").click();
  revised=JSON.parse(await readFile(await (await download).path(),"utf8"));
  assert.deepEqual(revised.scenes.map(scene=>[scene.start,scene.end]),[[0,1],[1,2],[0,1],[1,2],[2,3]]);
  assert.equal(new Set(revised.scenes.map(scene=>scene.id)).size,5,"duplicate allocates fresh ids for every copied scene");
  await page.locator("#undo").click();
  assert.equal(await page.locator(".scene").count(),3,"range duplicate is one undo transaction");
});

test("cut scene fills the scene clipboard, is independently reversible, and protects program audio",{
  skip:process.env.KAVIO_EDITOR_E2E!=="1"
},async t=>{
  const {chromium}=createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const root=await mkdtemp(join(tmpdir(),"kavio-scene-cut-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,"review.html");
  const browser=await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const load=async input=>{
    await writeFile(file,await reviewHtml(input));
    await page.goto(pathToFileURL(file).href);
    await page.locator("#cutScene").waitFor();
  };

  await load(project);
  await page.locator("#cutScene").click();
  assert.equal(await page.locator(".scene").count(),2,"cut removes one selected scene");
  assert.equal(await page.locator("#pasteScene").isDisabled(),false,"cut supplies a clipboard value");
  assert.match(await page.locator("#sceneClipboardStatus").textContent(),/cut scene/i);
  await page.locator("#undo").click();
  assert.equal(await page.locator(".scene").count(),3,"undo restores the cut independently of paste");
  await page.locator("#redo").click();
  assert.equal(await page.locator(".scene").count(),2,"redo removes it again as one cut transaction");
  await page.locator("#pasteScene").click();
  assert.equal(await page.locator(".scene").count(),3,"paste is a separate transaction after cut");

  await load({...project,duration:1,words:[],removedWordIndexes:[],scenes:[{id:"only",start:0,end:1}]});
  await page.locator("#cutScene").click();
  assert.equal(await page.locator(".scene").count(),1,"the last scene cannot be cut");
  assert.match(await page.locator("#sceneClipboardStatus").textContent(),/last(?: remaining)? scene/i);

  await load(project);
  await page.locator(".scene").last().click({modifiers:["Shift"]});
  await page.locator("#cutScene").click();
  assert.equal(await page.locator(".scene").count(),3,"cutting every scene is refused");
  assert.ok(await page.locator("#undo").isDisabled());
  await page.locator(".scene").nth(1).click({modifiers:["Shift"]});
  await page.locator("#cutScene").click();
  assert.equal(await page.locator(".scene").count(),1);
  await page.locator("#pasteScene").click();
  const movement=page.waitForEvent("download");
  await page.locator("#download").click();
  const moved=JSON.parse(await readFile(await (await movement).path(),"utf8"));
  assert.deepEqual(moved.scenes.map(s=>s.start),[2,0,1]);
  await page.locator("#undo").click();
  assert.equal(await page.locator(".scene").count(),1);
  await page.locator("#undo").click();
  assert.equal(await page.locator(".scene").count(),3);

  const audioBound=structuredClone(project);
  audioBound.audioClips=[{id:"tail-audio",sourceIndex:0,offsetFrames:0,startFrame:65,durationFrames:25}];
  await load(audioBound);
  await page.locator("#cutScene").click();
  assert.equal(await page.locator(".scene").count(),3,"cut is atomic when an independent lane would overrun");
  assert.match(await page.locator("#sceneClipboardStatus").textContent(),/independent audio clip.*shortened/i);
});
