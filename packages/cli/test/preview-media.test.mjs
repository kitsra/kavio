import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnCli, waitForStdout } from "./helpers/run-cli.mjs";
import { evaluateAudioFrame } from "@kitsra/kavio-core";

const doc = {version:"0.1",composition:{width:160,height:90,fps:30,durationFrames:60},
  assets:{clip:{type:"video",src:"clip.webm"},sound:{type:"audio",src:"tone.wav"}},
  layers:[{id:"v",type:"video",asset:"clip",startFrame:0,durationFrames:60,
    position:{x:0,y:0},size:{width:160,height:90}}],
  audio:[{id:"tone",asset:"sound",role:"source",startFrame:0,durationFrames:60,volume:0.5}],
  exports:[{name:"wide",width:160,height:90,format:"mp4"}]};

test("preview audio handles trims, fades, overlapping tracks, finite loops and cuts",()=>{
  const project=structuredClone(doc);
  Object.assign(project.assets.sound,{trimStartFrames:2,trimEndFrames:15});
  Object.assign(project.audio[0],{startFrame:10,offsetFrames:3,durationFrames:24,loop:true,fadeInFrames:4,fadeOutFrames:4});
  project.audio.push({...project.audio[0],id:"second",startFrame:20,loop:false});
  assert.deepEqual(evaluateAudioFrame(project,9),[]);
  assert.equal(evaluateAudioFrame(project,12)[0].volume,0.25);
  assert.deepEqual(evaluateAudioFrame(project,20).map(s=>s.sourceFrame),[5,5]);
  assert.deepEqual(evaluateAudioFrame(project,30).map(s=>s.id),["tone"]);
  assert.equal(evaluateAudioFrame(project,33)[0].volume,0.125);
  assert.deepEqual(evaluateAudioFrame(project,34),[]);
});

test("preview streams only declared in-folder media, supports byte seeks and plays local sound",
  {skip:process.env.KAVIO_EDITOR_E2E!=="1",timeout:30000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-preview-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,"project");
  await mkdir(root);
  await writeFile(join(dir,"private.wav"),"private");
  await symlink(join(dir,"private.wav"),join(root,"escape.wav"));
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","sine=frequency=440:duration=2",join(root,"tone.wav")]);
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=red:s=160x90:r=30:d=1",
    "-f","lavfi","-i","color=blue:s=160x90:r=30:d=1","-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0",
    "-c:v","libvpx","-threads","1",join(root,"clip.webm")]);
  const project=structuredClone(doc);
  project.audio[0].pan=-0.5;
  project.assets.secret={type:"audio",src:"escape.wav"};
  const file=join(root,"project.json");
  await writeFile(file,JSON.stringify(project));
  const child=spawnCli(["preview",file]);
  t.after(()=>child.kill("SIGTERM"));
  const [,url]=await waitForStdout(child,/Kavio preview: (http:\/\/127\.0\.0\.1:\d+\/)/);
  const served=await (await fetch(url+"composition.json")).json();
  assert.equal(served.assets.secret.src,"/media/unavailable");
  for(const name of ["media/unavailable","media/2","escape.wav","private.wav","tone.wav"])
    assert.equal((await fetch(url+name)).status,404);
  const audio=new URL(served.assets.sound.src,url);
  const bytes=await readFile(join(root,"tone.wav"));
  for (const [range,expected] of [["bytes=0-8",bytes.subarray(0,9)],["bytes=-17",bytes.subarray(-17)],["bytes=65000-",bytes.subarray(65000)]]) {
    const response=await fetch(audio,{headers:{range}});
    assert.equal(response.status,206);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),expected);
  }
  assert.equal((await fetch(audio,{headers:{range:"bytes=999999-"}})).status,416);
  assert.equal((await fetch(audio,{method:"HEAD"})).headers.get("content-length"),String(bytes.length));
  const {chromium}=createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.addInitScript(()=>{
    window.played=[];
    const create=AudioContext.prototype.createStereoPanner;
    AudioContext.prototype.createStereoPanner=function(){
      return window.panner=create.call(this);
    };
    const play=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(){window.played.push(this);return play.call(this);};
  });
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.goto(url);
  const control=name=>page.locator('[data-kavio-preview-control="'+name+'"]');
  await control("play").click();
  // Playwright's waitForFunction uses eval, which the preview CSP forbids.
  await page.evaluate(async () => {
    const deadline = performance.now() + 5000;
    while (!window.played.some(a => a.currentTime > 0.03 && !a.paused)) {
      if (performance.now() > deadline) throw new Error("Preview audio did not start");
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  });
  assert.deepEqual(await page.evaluate(()=>[window.panner.pan.value,window.panner.channelCountMode,window.panner.context.state]),[-0.5,"explicit","running"]);
  await control("mute").click();
  await control("speed").selectOption("1.5");
  assert.deepEqual(await page.evaluate(()=>[window.played[0].muted,window.played[0].volume,window.played[0].playbackRate]),[true,0.5,1.5]);
  await control("volume").fill("0.4");
  assert.equal(await page.evaluate(()=>window.played[0].volume),0.2);
  await control("play").click();
  assert.equal(await page.evaluate(()=>window.played[0].paused),true);
  const frames=await page.evaluate(async()=>{
    const {createBrowserPreviewController}=await import("/vendor/browser-renderer/index.js");
    const root=document.createElement("div");
    document.body.append(root);
    const player=createBrowserPreviewController({root});
    await player.loadComposition(await (await fetch("/composition.json")).json());
    const first=root.querySelector("video");
    const context=document.createElement("canvas").getContext("2d");
    const result=[];
    for(const frame of [40,12,39]){
      await player.seekAndWait(frame,3000);
      const current=root.querySelector("video");
      context.drawImage(current,0,0);
      const [r,,b]=context.getImageData(10,10,1,1).data;
      result.push([first===current,r>b?"red":"blue"]);
    }
    player.destroy();
    return result;
  });
  assert.deepEqual(frames,[[true,"blue"],[true,"red"],[true,"blue"]]);
  const stepped = await page.evaluate(async () => {
    const {createBrowserPreviewController} = await import("/vendor/browser-renderer/index.js");
    const root = document.createElement("div");
    document.body.append(root);
    const player = createBrowserPreviewController({root,frameStep:2});
    const doc = await (await fetch("/composition.json")).json();
    await player.loadComposition(doc);
    const original = window.requestAnimationFrame;
    const cancel = window.cancelAnimationFrame;
    let scheduled;
    try {
      window.requestAnimationFrame = fn => { scheduled=fn; return 1; };
      window.cancelAnimationFrame = () => { scheduled=undefined; };
      player.setPlaybackRate(1.5);
      player.play();
      const audio = window.played.at(-1);
      const oldTick = scheduled;
      await player.step(30);
      const rebased = oldTick !== scheduled && typeof scheduled === "function";
      const result = [audio.playbackRate, audio.currentTime, player.state.frame, rebased];
      player.pause();
      await player.step();
      return [...result,player.state.frame];
    } finally {
      player.destroy();
      window.requestAnimationFrame = original;
      window.cancelAnimationFrame = cancel;
      root.remove();
    }
  });
  assert.equal(stepped[0],3);
  assert.ok(Math.abs(stepped[1]-1)<0.08);
  assert.deepEqual(stepped.slice(2),[30,true,32]);
  const transport = await page.evaluate(async () => {
    const {createBrowserPreviewController} = await import("/vendor/browser-renderer/index.js");
    const root=document.createElement("div");
    document.body.append(root);
    const events=[];
    const player=createBrowserPreviewController({root,onPlaybackEvent:(event,state)=>{
      events.push([event,state.frame,Object.isFrozen(state)]);
    }});
    const doc=await (await fetch("/composition.json")).json();
    await player.loadComposition(doc);
    player.setVolume(0.35);
    const seeks=await Promise.allSettled([player.seekAndWait(42),player.seekAndWait(12)]);
    const volume=root.querySelector("video").volume;
    let invalid=false;
    try { player.setVolume(1.1); } catch { invalid=true; }
    await player.seekAndWait(58);
    player.play();
    const until=async event=>{
      const deadline=performance.now()+4000;
      while (!events.some(e=>e[0]===event)) {
        if(performance.now()>deadline) throw Error("Missing "+event+" event");
        await new Promise(resolve=>requestAnimationFrame(resolve));
      }
    };
    await until("loop");
    player.setLoop(false);
    const stillPlaying=player.state.playing;
    await player.setFrame(58);
    await until("ended");
    player.destroy();
    return {events,volume,invalid,stillPlaying,seeks:seeks.map(s=>s.status)};
  });
  assert.equal(transport.volume,0.35);
  assert.equal(transport.invalid,true);
  assert.equal(transport.stillPlaying,true);
  assert.deepEqual(transport.seeks,["rejected","fulfilled"]);
  assert.deepEqual(transport.events.map(e=>e[0]),["seeked","seeked","play","loop","pause","ended"]);
  assert.ok(transport.events.every(e=>e[2]));
  assert.equal(transport.events.at(-1)[1],59);
  const selected = await page.evaluate(async () => {
    const {createBrowserPreviewController,observePreviewResolution} = await import("/vendor/browser-renderer/index.js");
    const viewport = document.createElement("div"), stage = document.createElement("div");
    viewport.style.width = "80px";
    document.body.append(viewport,stage);
    const player = createBrowserPreviewController({root:stage});
    const doc = await (await fetch("/composition.json")).json();
    await player.loadComposition(doc);
    await player.seekAndWait(40);
    const switches = [];
    let failure;
    const stop = observePreviewResolution({
      async setVideoProxies(proxies) {
        const result = await player.setVideoProxies(proxies);
        await player.seekAndWait(40);
        switches.push([stage.querySelector("video").src.endsWith("#proxy"),player.state.frame]);
        return result;
      }
    },viewport,{clip:[{width:120,src:doc.assets.clip.src+"#proxy"}]},error=>{failure=error});
    try {
      for (let count=1;count<=2;count++) {
        const deadline = performance.now()+5000;
        while (switches.length<count) {
          if (failure) throw failure;
          if (performance.now()>deadline) throw new Error("Adaptive source switch timed out");
          await new Promise(resolve=>requestAnimationFrame(resolve));
        }
        viewport.style.width="240px";
      }
      return switches;
    } finally { stop(); player.destroy(); }
  });
  assert.deepEqual(selected,[[true,40],[false,40]]);
  assert.deepEqual(errors,[]);
});
