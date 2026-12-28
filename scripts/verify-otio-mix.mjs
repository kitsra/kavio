// Run inside each packed consumer against its generated two-second 600 Hz take.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";

export async function verifyOtioMix(invoke) {
  const format = { width:320, height:180, fps:30 };
  const recording = { source:"take.mp4", duration:2, audio:true };
  const url = "media/demo.mp4";
  const project = { ...format, version:2, duration:2, words:[], captions:false,
    sources:[{ ...recording, offset:0 }],
    scenes:[
      {id:"ramp", sourceIndex:0, start:0, end:1, audioGain:0.5, audioPan:-1,
        audioEnvelope:[{frame:0,value:0},{frame:15,value:1},{frame:30,value:0}]},
      {id:"silent", sourceIndex:0, start:1, end:2, audioMuted:true, audioGain:0.8, audioPan:1},
      {id:"repeat", sourceIndex:0, start:0, end:1, audioGain:0.75, audioPan:1}
    ],
    audioClips:[{id:"insert", sourceIndex:0, startFrame:36, durationFrames:18,
      offsetFrames:6, volume:0.4, pan:1, fadeInFrames:3, fadeOutFrames:3}]
  };
  const catalog = { ...format, recordings:[{ ...recording, url }] };
  const input = {...project,scenes:project.scenes.map(({id,start,end,sourceIndex})=>({id,start,end,sourceIndex}))};
  for (const [name,value] of Object.entries({input, catalog, urls:[url]}))
    await writeFile("mix-"+name+".json", JSON.stringify(value));
  const operations = project.scenes.map(({id,start,end,sourceIndex,...controls})=>({op:"set_scene_audio",id,controls}));
  const baseRevision = invoke("edit-inspect","mix-input.json").revision;
  await writeFile("mix-request.json",JSON.stringify({baseRevision,operations}));
  const args = ["edit-apply","mix-input.json","--ops","mix-request.json"];
  const plan = invoke(...args,"--dry-run");
  assert.deepEqual(plan.diff.sceneAudioChanged,["ramp","silent","repeat"]);
  assert.deepEqual(plan.estimatedInvalidatedScenes,plan.diff.sceneAudioChanged);
  assert.equal(invoke(...args,"--out","mix-project.json").revision,plan.revision);
  assert.deepEqual(JSON.parse(await readFile("mix-project.json","utf8")),project);
  const result = invoke("otio-export","mix-project.json","--urls","mix-urls.json","--out","mix.otio");
  for (const warning of ["clip_mix_metadata_only","independent_mix_metadata_only"])
    assert.ok(result.losses.includes(warning));
  invoke("otio-import","mix.otio","--catalog","mix-catalog.json","--out","mix-restored.json");
  const restored = JSON.parse(await readFile("mix-restored.json","utf8"));
  assert.deepEqual(restored.scenes,project.scenes);
  assert.deepEqual(restored.audioClips,project.audioClips);

  function decode(name) {
    const file = name+".mp4";
    const cut = invoke("edit-render",name+".json","--private-cache","--out",file);
    assert.equal(cut.frames,90);
    return execFileSync("ffmpeg",["-nostdin","-v","error","-i",file,"-map","0:a:0",
      "-ar","48000","-ac","2","-f","s16le","-"],{maxBuffer:2*1024*1024});
  }
  const original = decode("mix-project"), pcm = decode("mix-restored");
  assert.ok(pcm.equals(original),"OTIO round trip changed decoded stereo PCM");
  const samples = 48000 / format.fps;
  assert.ok(pcm.length >= 90*samples*4);
  function rms(frame,channel) {
    let energy = 0;
    for (let i=0; i<samples; i++)
      energy += (pcm.readInt16LE((frame*samples+i)*4+channel*2)/32768)**2;
    return Math.sqrt(energy/samples);
  }
  const windows = Object.fromEntries([1,15,28,32,45,57,75].map(frame=>[frame,[rms(frame,0),rms(frame,1)]]));
  const [peak,right] = windows[15];
  assert.ok(peak>0.01 && peak>4*Math.max(windows[1][0],windows[28][0]) && right<0.001,"left automation");
  for (const frame of [32,57]) assert.ok(Math.max(...windows[frame])<0.001,"muted picture");
  for (const frame of [45,75]) assert.ok(windows[frame][1]>0.01 && windows[frame][0]<0.001,"right insert or repeat");
  return {revision:plan.revision,frames:90, sampleRate:48000, samplesPerChannel:pcm.length/4, identicalPCM:true, stereoRms:windows};
}
