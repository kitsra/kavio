import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {reviewHtml} from "../editor/project.mjs";

const project={
  version:1,
  width:320,
  height:180,
  fps:30,
  duration:3,
  audio:false,
  source:"missing.webm",
  waveform:[],
  words:[],
  scenes:[{id:"scene",start:0,end:3}]
};

test("editable keyboard map validates atomically, is focus-safe, persists locally, and resets",{
  skip:process.env.KAVIO_EDITOR_E2E!=="1"
},async t=>{
  const {chromium}=createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const root=await mkdtemp(join(tmpdir(),"kavio-keymap-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,"review.html");
  await writeFile(file,await reviewHtml(project));
  const browser=await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const installVideoStub=()=>page.evaluate(()=>{
    const video=document.querySelector("#source");
    let current=1, rate=1, paused=true;
    Object.defineProperties(video,{
      currentTime:{configurable:true,get:()=>current,set:value=>{current=value;}},
      playbackRate:{configurable:true,get:()=>rate,set:value=>{rate=value;}},
      paused:{configurable:true,get:()=>paused}
    });
    video.play=()=>{paused=false; return Promise.resolve();};
    video.pause=()=>{paused=true;};
  });
  const resetVideo=()=>page.locator("#source").evaluate(video=>{ video.pause(); video.playbackRate=1; });
  const state=()=>page.locator("#source").evaluate(video=>({paused:video.paused,rate:video.playbackRate}));
  const openSettings=async()=>{
    const settings=page.locator("#shortcutSettings");
    if(!await settings.evaluate(node=>node.open)) await settings.locator("summary").click();
  };
  const defaults={
    "#shortcut-forward":"l", "#shortcut-backward":"j", "#shortcut-stop":"k",
    "#shortcut-prev":",", "#shortcut-next":".", "#shortcut-in":"i", "#shortcut-out":"o"
  };

  await page.goto(pathToFileURL(file).href);
  await page.locator("#shortcutSettings").waitFor();
  await openSettings();
  for(const [selector,key] of Object.entries(defaults))
    assert.equal(await page.inputValue(selector),key,`${selector} default`);
  await installVideoStub();
  await page.keyboard.press("l");
  assert.equal((await state()).paused,false,"the default forward shortcut starts shuttle playback");

  await page.locator("#shortcut-forward").fill("f");
  await page.locator("#shortcutApply").click();
  assert.match(await page.locator("#shortcutStatus").textContent(),/saved|applied/i);
  await resetVideo();
  await page.keyboard.press("l");
  assert.equal((await state()).paused,true,"the replaced shortcut no longer invokes forward shuttle");
  await page.keyboard.press("f");
  assert.equal((await state()).paused,false,"the configured shortcut invokes forward shuttle");

  await page.locator("#shortcut-forward").focus();
  await resetVideo();
  await page.keyboard.press("f");
  assert.equal((await state()).paused,true,"editable shortcut controls keep native keyboard input");
  await page.locator("body").click({position:{x:2,y:2}});

  // `j` remains assigned to reverse. The rejected draft must not change the
  // running mapping, even if the invalid text remains visible for correction.
  await page.locator("#shortcut-forward").fill("j");
  await page.locator("#shortcutApply").click();
  assert.match(await page.locator("#shortcutStatus").textContent(),/conflict|unique|already/i);
  await page.locator("body").click({position:{x:2,y:2}});
  await resetVideo();
  await page.keyboard.press("f");
  assert.equal((await state()).paused,false,"a conflicting update is atomic and keeps the prior forward mapping");

  await page.reload();
  await page.locator("#shortcutSettings").waitFor();
  await openSettings();
  assert.equal(await page.inputValue("#shortcut-forward"),"f","saved keymap reloads for this local project");
  await installVideoStub();
  await page.keyboard.press("l");
  assert.equal((await state()).paused,true,"old key remains disabled after reload");
  await page.keyboard.press("f");
  assert.equal((await state()).paused,false,"configured key survives reload");

  await page.locator("#shortcutReset").click();
  assert.match(await page.locator("#shortcutStatus").textContent(),/Default shortcuts restored\./);
  for(const [selector,key] of Object.entries(defaults))
    assert.equal(await page.inputValue(selector),key,`${selector} reset`);
  await page.reload();
  await page.locator("#shortcutSettings").waitFor();
  await openSettings();
  assert.equal(await page.inputValue("#shortcut-forward"),"l","reset clears persisted customization");
});
