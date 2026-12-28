#!/usr/bin/env node
import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {cpus,platform,arch} from 'node:os';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {bundle} from '@remotion/bundler';
import {renderMedia,selectComposition} from '@remotion/renderer';
import {renderComposition,PlaywrightDriver} from '../../packages/render/dist/index.js';
import {validateComposition} from '../../packages/schema/dist/index.js';

const root=resolve(new URL('../../',import.meta.url).pathname);
const hd=process.argv.includes('--hd');
const rounds=Number(process.argv.find(v=>v.startsWith('--rounds='))?.split('=')[1]??4);
assert.ok(Number.isInteger(rounds)&&rounds>=2&&rounds<=10);
const width=hd?1920:192, height=hd?1080:128, fps=hd?30:24;
const segment=hd?24:48, overlap=segment/2;
const types=hd?['crossfade','push','wipe','flip','clockWipe','iris']:['crossfade','push','wipe','flip','clockWipe','iris','bookFlip','zoomBlur','dreamyZoom','pushCut','zoomInOut','none'];
const directory=resolve(process.env.KAVIO_REMOTION_OUT??join(root,`.cache/remotion-comparison${hd?'-1080p':''}`));
const browserExecutable=process.env.KAVIO_BENCHMARK_CHROME??'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ffmpeg=process.env.FFMPEG??'ffmpeg',ffprobe=process.env.FFPROBE??'ffprobe';
await mkdir(directory,{recursive:true});
function command(binary,args,raw=false) {
  const r=spawnSync(binary,args,{maxBuffer:256*1024*1024,...(!raw?{encoding:'utf8'}:{})});
  assert.equal(r.status,0,String(r.stderr||r.error?.message));return r.stdout;
}
const assets={},images={};
for(const [id,source] of [['a','testsrc2'],['b','smptebars']]) {
  const path=join(directory,`${id}.png`);
  command(ffmpeg,['-v','error','-f','lavfi','-i',`${source}=s=${width}x${height}`,'-frames:v','1','-update','1','-y',path]);
  assets[id]={type:'image',src:path};images[id]=`data:image/png;base64,${(await readFile(path)).toString('base64')}`;
}
const doc={version:'0.1',composition:{width,height,fps,durationFrames:types.length*segment,background:'#102030'},assets,
  layers:types.flatMap((type,i)=>['a','b'].map((asset,j)=>({id:`${asset}-${i}`,type:'image',asset,fit:'fill',startFrame:i*segment+(j?(segment-overlap)/2:0),durationFrames:(segment+overlap)/2,size:{width,height},position:{x:width/2,y:height/2},anchor:'center'}))),
  tracks:types.map((type,i)=>({id:`track-${i}`,clips:['a','b'].map((asset,j)=>({id:`${asset}-${i}-clip`,layerId:`${asset}-${i}`,startFrame:i*segment+(j?(segment-overlap)/2:0),durationFrames:(segment+overlap)/2,
    ...(j?{transitionFromPrevious:{presentation:{type,...(type==='push'?{direction:'right'}:type==='wipe'||type==='flip'?{direction:'left'}:{})},timing:{type:'tween',durationFrames:overlap,easing:'linear'}}}:{})}))})),
  exports:[{name:'comparison',format:'mp4',codec:'h264',width,height,background:'#102030',crf:18}]
};
assert.equal(validateComposition(doc).ok,true,JSON.stringify(validateComposition(doc)));
await writeFile(join(directory,'composition.json'),JSON.stringify(doc,null,2));
const props={width,height,fps,segment,overlap,types,images};
const buildStart=performance.now();
const serveUrl=await bundle({entryPoint:join(root,'benchmarks/remotion/Root.jsx'),outDir:join(directory,'bundle'),onProgress:()=>{}});
const bundleMs=performance.now()-buildStart;
const composition=await selectComposition({serveUrl,id:'Transitions',inputProps:props,browserExecutable,logLevel:'error'});
const require=createRequire(import.meta.url);
const version=require('remotion/package.json').version;
const reportOnly=process.argv.includes('--report-only');
const results=reportOnly?JSON.parse(await readFile(join(directory,'runs.json'),'utf8')):[],outputs={};
const modes=process.argv.find(v=>v.startsWith('--modes='))?.slice(8).split(',')??['browser-overlay','native','remotion-1','remotion-auto'];
assert.ok(modes.length>0&&modes.every(v=>['browser-overlay','native','remotion-1','remotion-auto'].includes(v)));
if(reportOnly) for(const mode of modes) outputs[mode]=join(directory,`${mode}-${results.findLast(r=>r.mode===mode).round}.mp4`);
for(let round=0;!reportOnly&&round<rounds;round++) {
  // Serial execution; rotate order to reduce systematic warm-cache/order bias.
  const order=[...modes.slice(round%modes.length),...modes.slice(0,round%modes.length)];
  for(const mode of order) {
    const output=join(directory,`${mode}-${round}.mp4`);
    const start=performance.now();let details;
    if(mode.startsWith('remotion')) {
      let progress={},started;
      await renderMedia({serveUrl,composition,inputProps:props,codec:'h264',crf:18,pixelFormat:'yuv420p',colorSpace:'default',x264Preset:'medium',hardwareAcceleration:'disable',
        outputLocation:output,browserExecutable,concurrency:mode==='remotion-1'?1:null,imageFormat:'png',muted:false,enforceAudioTrack:true,audioCodec:'aac',audioBitrate:'192k',sampleRate:48000,logLevel:'error',
        onStart:s=>{started=s;},onProgress:p=>{progress=p;}});
      details={resolvedConcurrency:started?.resolvedConcurrency,renderedDoneIn:progress.renderedDoneIn,encodedDoneIn:progress.encodedDoneIn};
    } else {
      const result=await renderComposition(doc,{preset:'comparison',renderMode:mode,outDir:directory,outputName:`${mode}-${round}.mp4`,
        ...(mode==='browser-overlay'?{driver:new PlaywrightDriver({executablePath:browserExecutable})}:{})});
      assert.equal(result.ok,true,JSON.stringify(result));details={timings:result.timings,native:result.native,chromium:result.metadata.tools.chromium};
    }
    const row={mode,round,warmup:round===0,wallMs:performance.now()-start,...details};
    results.push(row);outputs[mode]=output;
    console.log(JSON.stringify(row));
    await writeFile(join(directory,'runs.json'),JSON.stringify(results,null,2));
  }
}
const median=values=>{const v=values.toSorted((a,b)=>a-b);return (v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2;};
const summary=modes.map(mode=>({mode,medianMs:median(results.filter(r=>r.mode===mode&&!r.warmup).map(r=>r.wallMs))}));
for(const mode of modes) {
  const p=JSON.parse(command(ffprobe,['-v','error','-count_frames','-select_streams','v:0','-show_entries','stream=width,height,nb_read_frames,codec_name,pix_fmt,r_frame_rate','-of','json',outputs[mode]])).streams[0];
  assert.equal(Number(p.nb_read_frames),types.length*segment);assert.equal(p.width,width);assert.equal(p.height,height);assert.equal(p.codec_name,'h264');assert.equal(p.pix_fmt,'yuv420p');
  assert.equal(p.r_frame_rate,`${fps}/1`);
  // Extract exact frame counts; fractional segment times can miss muxer cuts.
  for(let i=0;i<types.length;i++) {
    const clip=join(directory,`${mode}-${String(i).padStart(2,'0')}.mp4`);
    command(ffmpeg,['-v','error','-ss',String(i*segment/fps),'-i',outputs[mode],'-frames:v',String(segment),'-an','-c:v','libx264','-crf','18','-pix_fmt','yuv420p','-movflags','+faststart','-y',clip]);
    const count=command(ffprobe,['-v','error','-count_frames','-select_streams','v:0','-show_entries','stream=nb_read_frames','-of','csv=p=0',clip]).trim();
    assert.equal(Number(count),segment,clip);
  }
}
const remotionRendererRequire=createRequire(require.resolve('@remotion/renderer'));
const binaries=resolve(remotionRendererRequire.resolve('@remotion/compositor-darwin-arm64/package.json'),'..');
const bundledFfmpeg=spawnSync(join(binaries,'ffmpeg'),['-version'],{cwd:binaries,encoding:'utf8'});
assert.equal(bundledFfmpeg.status,0,bundledFfmpeg.stderr);
const report={measuredModes:modes,kavioCaptureParallelism:4,notes:['Kavio linear transition endpoints use duration-1; Remotion linearTiming uses duration. Same configured durations can differ by one progress step.'],machine:{cpu:cpus()[0]?.model,cores:cpus().length,platform:platform(),arch:arch()},width,height,fps,frames:types.length*segment,types,segment,overlap,rounds,measuredRuns:rounds-1,remotionVersion:version,browserExecutable,bundleMs,
  ffmpeg:command(ffmpeg,['-version']).split('\n')[0],remotionFfmpeg:bundledFfmpeg.stdout.split('\n')[0],summary,
  methodology:['Serial renders; rotated order; first run per mode excluded.','Same existing Chromium executable for both browser renderers.','H.264 software encoding, CRF18, YUV420p, medium preset; stereo silent AAC 192k/48kHz in both pipelines.','One-time Remotion bundle/metadata discovery excluded; browser startup included for each renderer.','Remotion uses its genuine presets. Kavio recipes are related effects, not pixel-identical implementations.','Fade explicitly fades both scenes; other Remotion options retain defaults except direction, perspective, and cut midpoint.']};
await writeFile(join(directory,'summary.json'),JSON.stringify(report,null,2));
await writeFile(join(directory,'index.html'),`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kavio / Remotion comparison</title>
<style>body{font:16px system-ui;background:#101820;color:#fff;max-width:1500px;margin:30px auto;padding:0 20px}.players{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}video{width:100%}figure{margin:0}figcaption{margin-bottom:8px}select,button{font:inherit;padding:8px}td,th{padding:8px 18px;text-align:left;border-bottom:1px solid #456}@media(max-width:750px){.players{grid-template-columns:1fr}}</style>
<h1>Kavio browser · Kavio Rust · Remotion ${version}</h1><p>${width}×${height} · ${fps}fps · software H.264 CRF18 · same source images and timing. Remotion uses its own presets; visual differences are expected.</p>
<label for="effect">Transition </label><select id="effect">${types.map((t,i)=>`<option value="${i}">${t}</option>`).join('')}</select> <button id="play">Play all three</button>
<div class="players">${[['browser-overlay','Kavio browser'],['native','Kavio Rust'],['remotion-auto','Remotion (automatic concurrency)']].map(([mode,label])=>`<figure><figcaption>${label}</figcaption><video data-mode="${mode}" src="${mode}-00.mp4" controls muted playsinline></video></figure>`).join('')}</div>
<h2>Median render time</h2><p>Timings cover the modes listed below; other players may use earlier reference clips. </p><p>${rounds-1} measured runs per mode after warmup. Bundle preparation: ${(bundleMs/1000).toFixed(2)}s, excluded from these times.</p><table><tr><th>Renderer</th><th>Seconds</th></tr>${summary.map(r=>`<tr><td>${r.mode}</td><td>${(r.medianMs/1000).toFixed(3)}</td></tr>`).join('')}</table>
<p>The entire video contains ${types.length} transition examples, ${(types.length*segment/fps).toFixed(1)} seconds. These timings apply to this workload and this machine.</p>
<script>const videos=[...document.querySelectorAll('video')],select=document.querySelector('select');select.onchange=()=>videos.forEach(v=>{v.pause();v.src=v.dataset.mode+'-'+select.value.padStart(2,'0')+'.mp4';v.load()});document.querySelector('button').onclick=()=>videos.forEach(v=>{v.currentTime=0;v.play().catch(()=>{})});</script>`);
console.table(summary);console.log(`Review: ${join(directory,'index.html')}`);
