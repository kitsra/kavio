import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {validateComposition} from "@kitsra/kavio-schema";
import {evaluateAudioFrame} from "@kitsra/kavio-core";
import {planAudioMix,renderFfmpegArgs} from "@kitsra/kavio-ffmpeg";

const ffmpeg=args=>execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-nostdin","-v","error",...args]);
const envelope=[{frame:2,value:0.1},{frame:8,value:1},{frame:14,value:0},{frame:20,value:0.5}];
const voice={id:"voice",role:"voiceover",asset:"a",startFrame:3,durationFrames:24,volume:0.8,volumeEnvelope:envelope};
const fixture=()=>({version:"0.1",composition:{width:160,height:90,fps:30,durationFrames:30},layers:[],
  assets:{a:{type:"audio",src:"a.wav",trimStartFrames:2,trimEndFrames:8}},
  audio:[{...voice,loop:true}],exports:[{name:"test",format:"mp4",width:160,height:90}]});

function mix(doc){
  const tracks=doc.audio.map(track=>({asset:doc.assets[track.asset],track}));
  return renderFfmpegArgs(planAudioMix({tracks,fps:30,normalizeLoudness:false}));
}
async function media(t) {
  const dir=await mkdtemp(join(tmpdir(),"kavio-envelope-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const doc=fixture();
  doc.assets.a.src=join(dir,"input.wav");
  ffmpeg(["-f","lavfi","-i","aevalsrc=0.25|0.5:d=1:s=48000","-c:a","pcm_f32le",doc.assets.a.src]);
  return doc;
}
function decode(doc,args=mix(doc)) {
  const bytes=ffmpeg([...args,"-map","[audio_mix]","-ar","48000","-f","f32le","-"]);
  return new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4);
}

test("volume automation validates bounded linear local keys before FFmpeg",()=>{
  const doc=fixture();
  assert.ok(validateComposition(doc).ok,JSON.stringify(validateComposition(doc)));
  for(const keys of [[],[...envelope,envelope[0]],[{frame:-1,value:0}],[{frame:25,value:1}],
      [{frame:0,value:1.1}],[{frame:0,value:0,easing:"inQuad"}],Array(65).fill(envelope[0])]){
    doc.audio[0].volumeEnvelope=keys;
    const result=validateComposition(doc);
    assert.equal(result.ok,false);
    assert.match(result.errors[0].path,/volumeEnvelope/);
    assert.throws(()=>mix(doc),/volumeEnvelope/);
  }
});

test("stereo gain agrees with preview at frame boundaries and between samples through loop, delay and fade",async t=>{
  const doc=await media(t);
  Object.assign(doc.audio[0],{fadeInFrames:4,fadeOutFrames:5});
  const audio=decode(doc);
  assert.equal(audio.length,27*1600*2);
  for(let n=0;n<27*1600;n+=137) {
    const gain=evaluateAudioFrame(doc,n/1600)[0]?.volume??0;
    for(const channel of [0,1]) {
      const expected=(channel?0.5:0.25)*gain;
      assert.ok(Math.abs(audio[2*n+channel]-expected)<0.00015,JSON.stringify({n,expected,actual:audio[2*n+channel]}));
    }
  }
});

test("two voiceovers trigger the same music ducking bus while remaining in the output",async t=>{
  const doc=await media(t);
  delete doc.assets.a.trimEndFrames;
  doc.audio=[{...voice,startFrame:0,durationFrames:10,volumeEnvelope:[{frame:0,value:1}]},
    {...voice,id:"other",startFrame:12,durationFrames:10,volumeEnvelope:[{frame:0,value:1}]},
    {id:"bed",asset:"a",role:"music",startFrame:0,durationFrames:27,duck:{against:"voiceover",amountDb:-9}}];
  const args=mix(doc).join(" ");
  assert.match(args,/amix=inputs=2:duration=longest:normalize=0/);
  assert.match(args,/sidechaincompress=/);
  assert.equal(args.match(/_sidechain_0\]apad\[/g)?.length,2);
  assert.match(args,/duration=first:weights='0 1':normalize=0/);
  const attempts=Number(process.env.KAVIO_DUCKING_ATTEMPTS??1);
  assert.ok(Number.isInteger(attempts) && attempts>0 && attempts<=2000);
  for (let attempt=1;attempt<=attempts;attempt++) {
    // Alternate ordinary reads with small voice packets to force the
    // detector and the music decoder to deliver different block sizes.
    let inputs=0;
    const graph=mix(doc).flatMap(arg=>arg==="-i" && ++inputs<=2 && attempt%2===0
      ? ["-max_size","1024",arg] : [arg]);
    const output=decode(doc,graph);
    const evidence=JSON.stringify({attempt,samples:output.length/2,tail:[output.at(-2),output.at(-1)]});
    assert.equal(output.length,27*1600*2,evidence);
    assert.ok(output.every(Number.isFinite),evidence);
    // Both voices remain audible over the compressed bed. During the gap
    // only the delayed voice's silence and the uncompressed bed are mixed.
    for (const [frame,right] of [[5,0.27455],[11,0.25],[17,0.41183]]) {
      const i=2*(frame*1600+800);
      assert.ok(Math.abs(output[i+1]-right)<0.0001 && Math.abs(output[i]-right/2)<0.0001,
        evidence+" at frame "+frame+" got "+output[i]+", "+output[i+1]);
    }
    // After both voices stop, the bed must continue at its original level.
    for (let i=23*1600;i<27*1600;i++) {
      if (Math.abs(output[2*i]-0.25)>=1e-5 || Math.abs(output[2*i+1]-0.5)>=1e-5)
        assert.fail(evidence+" at sample "+i+" got "+output[2*i]+", "+output[2*i+1]);
    }
  }
});

test("ducking ends with the actual short music source even without a declared end",async t=>{
  const doc=await media(t);
  delete doc.assets.a.trimEndFrames;
  doc.audio=[{...voice,startFrame:0,durationFrames:10,volumeEnvelope:undefined},
    {id:"bed",asset:"a",role:"music",startFrame:0,duck:{against:"voiceover",amountDb:-9}}];
  for(const durationFrames of [undefined,60]) {
    doc.audio[1].durationFrames=durationFrames;
    const output=decode(doc);
    assert.equal(output.length,28*1600*2);
    assert.deepEqual([...output.slice(-2)],[0.25,0.5]);
  }
});

test("mono AAC to padded stereo PCM preserves sample-level envelope timing",async t=>{
  const {buildVolumeEnvelopeFilter}=await import("@kitsra/kavio-ffmpeg");
  const dir=await mkdtemp(join(tmpdir(),"kavio-mono-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const src=join(dir,"input.m4a");
  ffmpeg(["-f","lavfi","-i","sine=frequency=440:sample_rate=48000:duration=0.8","-c:a","aac",src]);
  const keys=[{frame:0,value:0},{frame:15,value:1},{frame:30,value:0}];
  const pcm=filter=>ffmpeg(["-ss","0","-i",src,"-map","0:a:0","-vn","-ac","2","-af",
    "aresample=48000:async=1:first_pts=0,volume=0.5,"+filter+",apad,atrim=end_sample=48000","-f","s16le","-"]);
  const reference=pcm("anull");
  const out=pcm(buildVolumeEnvelopeFilter(keys,30,30));
  assert.equal(out.length,48000*4);
  for(let n=0;n<48000;n+=113){
    const gain=1-Math.abs(n/24000-1);
    assert.ok(Math.abs(out.readInt16LE(4*n)-reference.readInt16LE(4*n)*gain)<2);
    assert.equal(out.readInt16LE(4*n),out.readInt16LE(4*n+2));
  }
  assert.ok(out.subarray(42000*4).every(byte=>byte===0));
});

test("stereo pan validates bounds and uses equal-power coefficients after gain",async t=>{
  const doc=await media(t);
  for(const pan of [-2,1.1,NaN,"left",null]){
    doc.audio[0].pan=pan;
    assert.equal(validateComposition(doc).ok,false);
    assert.throws(()=>mix(doc),/pan/);
  }
  for(const pan of [-1,-0.5,0,0.5,1]){
    doc.audio[0].pan=pan;
    assert.equal(validateComposition(doc).ok,true);
    const audio=decode(doc);
    const frame=11;
    const sample=evaluateAudioFrame(doc,frame)[0];
    assert.equal(sample.pan??0,pan);
    const angle=Math.abs(pan)*Math.PI/2;
    const [l,r]=pan<0?[0.25+0.5*Math.sin(angle),0.5*Math.cos(angle)]
      :[0.25*Math.cos(angle),0.5+0.25*Math.sin(angle)];
    const i=frame*1600*2;
    assert.ok(Math.abs(audio[i]-sample.volume*l)<0.00001);
    assert.ok(Math.abs(audio[i+1]-sample.volume*r)<0.00001);
  }
});
