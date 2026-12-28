import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {measureVideoScopes} from "@kitsra/kavio-render";
import {execute} from "../editor/project.mjs";
import {serveReview} from "../editor/serve-review.mjs";

test("live program scopes use source color and refresh on paused seeks", {skip: process.env.KAVIO_EDITOR_E2E !== "1"}, async t => {
  const root=await mkdtemp(join(tmpdir(),"kavio-scope-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await execute("ffmpeg",["-v","error","-f","lavfi","-i","color=c=red:s=160x90:r=30:d=1",
    "-f","lavfi","-i","color=c=blue:s=160x90:r=30:d=1","-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0",
    "-c:v","libvpx-vp9",join(root,"clip.webm")]);
  const project={version:1,width:160,height:90,duration:2,fps:30,audio:false,
    source:"clip.webm",waveform:[],words:[],scenes:[{id:"s",start:0,end:2}]};
  const server=await serveReview(project,[join(root,"clip.webm")]);
  t.after(async()=>server.close());
  const {chromium}=createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const browser=await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.goto(server.url);
  await page.locator("#liveScopes summary").click();
  await page.locator("#liveScopeStatus").filter({hasText:/frame 0 .*Mean luma [4-8][0-9]\./}).waitFor().catch(async error=>{
    assert.fail(JSON.stringify({reason:error.message,errors,status:await page.locator("#liveScopeStatus").textContent()}));
  });
  const status=()=>page.locator("#liveScopeStatus").textContent();
  // Browser color conversion depends on stream tags and host profile. Use
  // the actual source RGB to verify the plotted row on this host.
  const sample=async()=>{
    // Read the exact sample that produced the plot. A second drawImage can
    // use a different browser YUV conversion path on a paused frame.
    const rgb=await page.evaluate(()=>Array.from(scopeRGB));
    return {pixel:rgb.slice(0,3),...measureVideoScopes(Uint8Array.from(rgb),96,54)};
  };
  const initial=await sample(),first=initial.pixel;
  assert.ok(first[0]>220 && first[1]<40 && first[2]<40,JSON.stringify({first,status:await status(),summary:initial.summary}));
  assert.ok((await status()).endsWith("Mean luma "+initial.summary.meanLuma.toFixed(1)));
  const read=()=>page.locator("#liveScopeCanvas").evaluate(canvas=>{
    const {width:w,height:h}=canvas;
    const rgba=canvas.getContext("2d").getImageData(0,0,w,h).data;
    const ranges=Array.from({length:3},()=>({min:h,max:-1,red:0,green:0,blue:0}));
    for(let i=0;i<w*h;i++) {
      if(!rgba[i*4+3]) continue;
      const column=Math.floor((i%w)*3/w), row=Math.floor(i/w), cell=ranges[column];
      cell.min=Math.min(cell.min,row);cell.max=Math.max(cell.max,row);
      cell.red+=rgba[i*4];cell.green+=rgba[i*4+1];cell.blue+=rgba[i*4+2];
    }
    return ranges;
  });
  const select=kind=>page.locator("#liveScopeKind").selectOption(kind);
  const histogram=await read();
  assert.equal(histogram[1].max,-1);
  assert.ok(histogram[2].red>histogram[2].blue && histogram[2].min===0);
  await select("waveform");
  const level=126-2*((await sample()).summary.minLuma>>2);
  assert.ok((await read()).every(r=>r.min===level && r.max===level+1));
  await select("parade");
  const [red,green,blue]=await read();
  assert.deepEqual([red.min,green.min,blue.min],(await sample()).pixel.map(v=>126-2*(v>>2)));
  assert.ok(red.red>red.green && green.green>green.red && blue.blue>blue.red);
  await select("vectorscope");
  assert.ok((await read())[1].min<16);
  await page.locator("#source").evaluate(video=>{video.pause();video.currentTime=1.5;});
  await page.locator("#liveScopeStatus").filter({hasText:/frame 45 .*Mean luma [1-3][0-9]\./}).waitFor();
  const sought=await sample(),second=sought.pixel;
  assert.ok(second[2]>220 && second[0]<40 && second[1]<40);
  assert.ok((await status()).endsWith("Mean luma "+sought.summary.meanLuma.toFixed(1)));
  assert.ok((await read())[1].min>50);
  await select("parade");
  assert.equal((await read())[2].min,126-2*((await sample()).pixel[2]>>2));
  await page.evaluate(()=>{
    CanvasRenderingContext2D.prototype.drawImage=()=>{throw new DOMException("blocked","SecurityError")};
    document.querySelector("#source").dispatchEvent(new Event("seeked"));
  });
  assert.match(await status(),/same local origin/);
  assert.ok((await read()).every(r=>r.max===-1));
});
