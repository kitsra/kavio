import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {reviewHtml} from "../editor/project.mjs";

const project={
  version:2,
  width:320,
  height:180,
  fps:30,
  duration:6,
  waveform:[],
  words:[],
  sources:[
    {source:"missing-a.webm",offset:0,duration:3,audio:false},
    {source:"missing-b.webm",offset:3,duration:3,audio:false}
  ],
  // The final scene repeats recording A from a different source-clock span.
  scenes:[
    {id:"a-open",sourceIndex:0,start:0,end:1},
    {id:"b-cutaway",sourceIndex:1,start:3,end:4},
    {id:"a-repeat",sourceIndex:0,start:1,end:2}
  ]
};

test("program timecode seeks exact concatenated frames across cuts and repeated takes",{
  skip:process.env.KAVIO_EDITOR_E2E!=="1"
},async t=>{
  const {chromium}=createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
  const root=await mkdtemp(join(tmpdir(),"kavio-timecode-browser-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,"review.html");
  await writeFile(file,await reviewHtml(project));
  const browser=await chromium.launch({headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(pathToFileURL(file).href);
  await page.locator("#programTarget").waitFor();
  await page.evaluate(()=>{
    const video=document.querySelector("#source");
    let current=0, paused=true;
    Object.defineProperties(video,{
      currentTime:{configurable:true,get:()=>current,set:value=>{current=value;}},
      paused:{configurable:true,get:()=>paused}
    });
    video.play=()=>{paused=false; return Promise.resolve();};
    video.pause=()=>{paused=true;};
  });
  const state=()=>page.locator("#source").evaluate(video=>({time:video.currentTime,src:video.src}));
  const target=async value=>{
    await page.locator("#programTarget").fill(value);
    await page.locator("#programGo").click();
  };
  const download=async()=>{
    const pending=page.waitForEvent("download");
    await page.locator("#download").click();
    return JSON.parse(await readFile(await (await pending).path(),"utf8"));
  };
  const before=await download();

  await target("29");
  assert.equal(await page.locator("#programTimecode").textContent(),"00:00:00:29");
  assert.equal((await state()).time,29/30);
  assert.match((await state()).src,/missing-a\.webm$/);
  await page.locator("#programNext").click();
  assert.equal(await page.locator("#programTimecode").textContent(),"00:00:01:00");
  assert.equal((await state()).time,0,"next crosses a cut to the local start of recording B");
  assert.match((await state()).src,/missing-b\.webm$/);
  await page.locator("#programPrevious").click();
  assert.equal(await page.locator("#programTimecode").textContent(),"00:00:00:29");
  assert.equal((await state()).time,29/30,"previous crosses the cut back to recording A");

  await target("60");
  assert.equal(await page.locator("#programTimecode").textContent(),"00:00:02:00");
  assert.equal((await state()).time,1,"frame 60 seeks the repeated A take at its recording-local second");
  assert.match((await state()).src,/missing-a\.webm$/);
  assert.match(await page.locator("#programSeekStatus").textContent(),/frame 60|00:00:02:00/i);
  await page.locator("#programNext").click();
  assert.equal(await page.locator("#programTimecode").textContent(),"00:00:02:01");
  assert.equal((await state()).time,1+1/30,"next advances one output frame within a repeated take");
  await page.locator("#programPrevious").click();
  assert.equal(await page.locator("#programTimecode").textContent(),"00:00:02:00");

  await target("00:00:01:00");
  assert.equal(await page.locator("#programTimecode").textContent(),"00:00:01:00");
  assert.equal((await state()).time,0,"timecode frame 30 seeks the B cutaway at its local start");
  assert.match((await state()).src,/missing-b\.webm$/);
  await target("00:00:00:29");
  assert.equal(await page.locator("#programTimecode").textContent(),"00:00:00:29");
  assert.equal((await state()).time,29/30,"absolute program frame survives the first cut boundary");

  const stable=await state();
  const stableTimecode=await page.locator("#programTimecode").textContent();
  for(const invalid of ["00:00:03:00","90","bad:timecode"]) {
    await target(invalid);
    assert.deepEqual(await state(),stable,`${invalid} leaves media position untouched`);
    assert.equal(await page.locator("#programTimecode").textContent(),stableTimecode,`${invalid} leaves program position untouched`);
    assert.match(await page.locator("#programSeekStatus").textContent(),/invalid|range|frame|timecode/i);
  }
  assert.deepEqual(await download(),before,"program seek and invalid drafts never mutate the project");
});
