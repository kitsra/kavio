import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { cpus, homedir, tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tasks, fixtures, fps, ff, verify } from "./cuts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here,"../../bin/kavio.js");
const chrome = process.env.KAVIO_BENCHMARK_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const hf = resolve(process.env.HYPERFRAMES_CLI ?? join(homedir(),".codex/skills/video-editor/runtime/node_modules/hyperframes/bin/hyperframes.mjs"));
const remotion = resolve(here,"../remotion/node_modules/remotion/package.json");
const engines = ["kavio","ffmpeg","remotion","hyperframes"];
const version = path => existsSync(path) ? JSON.parse(readFileSync(path)).version : null;
const checks = {audioClock:true};
const report = { version:3, sharedChecks:"Video stripes, source tone, audio frame marker and decoded A/V timestamps", cpu:cpus()[0].model, platform:process.platform, arch:process.arch, node:process.version,
  versions:{ kavio:version(resolve(here,"../../packages/cli/package.json")), remotion:version(remotion),
    hyperframes:version(resolve(hf,"../../package.json")), ffmpeg:execFileSync("ffmpeg",["-version"],{encoding:"utf8"}).split("\n")[0] },
  conditions:"Fresh project per render, 320x180 24 fps H.264 yuv420p AAC. Native 4:2:0 and common libx264 CRF 18 AAC 128k mono delivery checked. No timing ranking.",
  results:[] };
const selected = process.argv.slice(2);
if (selected.some(id => !tasks.some(t=>t.id===id))) throw Error("Supply render task IDs 11 through 30, or no arguments for the full suite");
const root = mkdtempSync(join(tmpdir(),"kavio-compare-"));
const run = (binary,args,cwd,env=process.env) => execFileSync(binary,args,{cwd,env,timeout:120000,stdio:"pipe"});
async function render(engine, dir, ranges, output) {
  let total = 0;
  const clips = ranges.map(([source,start,length]) => {
    const at = total;
    total += length;
    return { source,start,length,at };
  });
  const media = join(dir,"media");
  mkdirSync(media);
  for (const i of [0,1,2]) copyFileSync(join(root,i+".mp4"),join(media,i+".mp4"));
  if (engine === "kavio") {
    const project = { version:2,width:320,height:180,fps,duration:6,captions:false,words:[],
      sources:[0,1,2].map(i=>({source:"media/"+i+".mp4",offset:i*2,duration:2,audio:true})),
      scenes:clips.map(({source,start,length},i)=>({id:"cut-"+i,sourceIndex:source,
        start:source*2+start/fps,end:source*2+(start+length)/fps})) };
    writeFileSync(join(dir,"edit.json"),JSON.stringify(project));
    run(process.execPath,[cli,"--json","edit-render","edit.json","--out",output],dir);
  } else if (engine === "ffmpeg") {
    const filters = clips.flatMap(({start,length},i)=>[
      `[${i}:v]trim=start_frame=${start}:end_frame=${start+length},setpts=PTS-STARTPTS[v${i}]`,
      `[${i}:a]atrim=start_sample=${start*2000}:end_sample=${(start+length)*2000},asetpts=PTS-STARTPTS[a${i}]`]);
    filters.push(clips.map((_,i)=>`[v${i}][a${i}]`).join("")+`concat=n=${clips.length}:v=1:a=1[v][a]`);
    ff(...clips.flatMap(({source})=>["-i",join(media,source+".mp4")]),"-filter_complex",filters.join(";"),
      "-map","[v]","-map","[a]","-c:v","libx264","-crf","18","-pix_fmt","yuv420p","-c:a","aac",output);
  } else if (engine === "remotion") {
    const adapter = await import("../remotion/agent-cuts.mjs");
    await adapter.render(media,clips,output,chrome,join(dir,"bundle"));
  } else {
    const tags = clips.map(({source,start,length,at},i)=>
      `<video id="v${i}" class="clip" src="media/${source}.mp4" muted playsinline data-start="${at/fps}" data-duration="${length/fps}" data-media-start="${start/fps}" data-track-index="0"></video>
       <audio id="a${i}" class="clip" src="media/${source}.mp4" data-start="${at/fps}" data-duration="${length/fps}" data-media-start="${start/fps}" data-track-index="1"></audio>`).join("\n");
    writeFileSync(join(dir,"index.html"),`<!doctype html><meta charset="utf-8"><style>
      body,main,video{margin:0;width:320px;height:180px;position:absolute;inset:0;overflow:hidden}</style>
      <main data-no-timeline data-composition-id="main" data-start="0" data-duration="${total/fps}" data-width="320" data-height="180">${tags}</main>`);
    run(process.execPath,[hf,"render","--fps","24","-o",output],dir,{ ...process.env,
      HYPERFRAMES_NO_TELEMETRY:"1",HYPERFRAMES_NO_UPDATE_CHECK:"1",HYPERFRAMES_BROWSER_PATH:chrome,PUPPETEER_EXECUTABLE_PATH:chrome });
  }
}
try {
  if (!selected.length) {
    const baseline = spawnSync(process.execPath,[join(here,"run.mjs")],{encoding:"utf8"});
    if (!baseline.stdout) throw Error(baseline.stderr || "baseline aborted");
    const {results,cache} = JSON.parse(baseline.stdout);
    report.baselineCache = cache;
    for (const row of results) {
      report.results.push({engine:"kavio",...row});
      for (const engine of engines.slice(1)) report.results.push({engine,id:row.id,status:"unsupported",reason:"No adapter for this Kavio CLI workflow"});
    }
    if (baseline.status !== 0) process.exitCode = 1;
  }
  fixtures(root,checks);
  for (const task of tasks.filter(t=>!selected.length || selected.includes(t.id))) {
    for (const engine of engines) {
      const row = { ...task,engine };
      report.results.push(row);
      const dir = join(root,task.id+"-"+engine);
      mkdirSync(dir);
      const output = join(dir,"out.mp4");
      const missing = engine === "remotion" ? [remotion,chrome] : engine === "hyperframes" ? [hf,chrome] : [];
      if (missing.some(path=>!existsSync(path))) {
        Object.assign(row,{status:"unavailable",reason:"Missing local runtime or Chrome"});
        continue;
      }
      const start = performance.now();
      let stage = "render";
      try {
        await render(engine,dir,task.ranges,output);
        row.renderMs = Math.round(performance.now()-start);
        stage = "native verification";
        row.frames = verify(output,task.ranges,true,checks);
        stage = "delivery encode";
        const delivery = join(dir,"delivery.mp4");
        ff("-i",output,"-vf","scale=out_range=tv","-color_range","tv","-c:v","libx264","-crf","18","-pix_fmt","yuv420p","-fps_mode","passthrough",
          "-c:a","aac","-b:a","128k","-ar","48000","-ac","1",delivery);
        stage = "delivery verification";
        verify(delivery,task.ranges,false,checks);
        row.status = "passed";
      } catch (error) {
        row.status = "failed";
        row.failedStage = stage;
        row.error = String(error.stderr?.length ? error.stderr : error.stdout?.length ? error.stdout : error.message)
          .replaceAll(root,"<fixture>").replaceAll(homedir(),"<home>").slice(-400);
        process.exitCode = 1;
      }
      console.error(task.id,engine,row.status,row.error ?? "");
    }
  }
  console.log(JSON.stringify(report,null,2));
} finally { rmSync(root,{recursive:true,force:true}); }
