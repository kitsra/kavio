// Optional macOS rehearsal of task 05 with an installed voice and offline ASR.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const phrase="The first camera is ready. Actually, the second camera is ready. Please start recording now.";
const normalize=text=>text.toLowerCase().replace(/[^a-z]/g,"");
const sampleRate=8000;

// Find the strongest normalized correlation in a two-frame search radius.
// Requiring one-frame alignment rejects a recognizable but shifted neighbor.
export function compareNeighbor(source,output,word,shift,fps) {
  const first=Math.round(word.start*sampleRate),last=Math.round(word.end*sampleRate);
  const position=first-Math.round(shift*sampleRate);
  assert.ok(last-first>=400 && first>=0 && last<=source.length,"Insufficient source samples");
  const radius=Math.ceil(2*sampleRate/fps);
  let score=-1,offset;
  for(let lag=-radius;lag<=radius;lag++) {
    if(position+lag<0 || position+lag+last-first>output.length) continue;
    let a=0,b=0,cross=0;
    for(let i=first,j=position+lag;i<last;i++,j++) {
      a+=source[i]**2;
      b+=output[j]**2;
      cross+=source[i]*output[j];
    }
    const value=cross/Math.sqrt(a*b);
    if(value>score) { score=value; offset=lag; }
  }
  assert.ok(score>=0.85,"Adjacent speech mismatch");
  assert.ok(Math.abs(offset)*fps<=sampleRate,"Adjacent speech drift exceeds one frame");
  return {correlation:score,offsetSamples:offset};
}

export function rehearseSpeech(cli) {
  assert.equal(process.platform,"darwin","Requires macOS with the Samantha voice installed");
  const cwd=mkdtempSync(join(tmpdir(),"kavio-speech-"));
  const file=name=>join(cwd,name);
  const read=name=>JSON.parse(readFileSync(file(name)));
  const hash=name=>createHash("sha256").update(readFileSync(file(name))).digest("hex");
  const run=(program,...args)=>execFileSync(program,args,{cwd,timeout:120000,maxBuffer:4*1024*1024,stdio:"pipe"});
  const calls=[];
  function invoke(...args) {
    const start=performance.now();
    const result=JSON.parse(run(process.execPath,cli,"--json",...args));
    assert.equal(result.ok,true);
    calls.push({command:args[0],elapsedMs:Math.round(performance.now()-start)});
    return result;
  }
  function samples(name) {
    const data=run("ffmpeg","-v","error","-xerror","-i",name,"-ac","1","-ar",String(sampleRate),"-f","s16le","-");
    return new Int16Array(data.buffer,data.byteOffset,data.length/2);
  }
  try {
    const doctor=invoke("doctor","--require","transcribe");
    const inference=doctor.checks.find(c=>c.id==="inference");
    assert.equal(inference?.evidence,"offline-inference");
    run("say","-v","Samantha","-r","150","-o","take.aiff",phrase);
    run("ffmpeg","-v","error","-f","lavfi","-i","testsrc2=s=320x180:r=30","-i","take.aiff",
      "-shortest","-c:v","libx264","-preset","ultrafast","-c:a","aac","take.mp4");
    const original=hash("take.mp4");
    invoke("edit","take.mp4","--language","en","--no-captions","--out","project");
    const base="project/edit.json",next="project/next.json",before=hash(base);
    const {words,fps}=read(base);
    const expected=phrase.split(" ").map(normalize);
    assert.deepEqual(words.map(w=>normalize(w.word)),expected);
    const index=expected.indexOf("actually");
    const target=words[index];
    const inspection=invoke("edit-inspect",base);
    writeFileSync(file("request.json"),JSON.stringify({baseRevision:inspection.revision,
      operations:[{op:"remove_words",indexes:[index]}]}),{flag:"wx"});
    const preview=invoke("edit-apply",base,"--ops","request.json","--dry-run");
    const saved=invoke("edit-apply",base,"--ops","request.json","--out",next);
    assert.equal(saved.revision,preview.revision);
    const scenes=read(next).scenes;
    assert.equal(scenes.length,2);
    const firstRemoved=Math.floor(target.start*fps+1e-8);
    const firstRetained=Math.ceil(target.end*fps-1e-8);
    assert.equal(scenes[0].end,firstRemoved/fps);
    assert.equal(scenes[1].start,firstRetained/fps);
    const rendered=invoke("edit-render",next,"--revision",saved.revision,"--out","cut.mp4");
    assert.equal(rendered.revision,saved.revision);
    assert.equal(rendered.frames,preview.frames);
    const removedFrames=firstRetained-firstRemoved;
    assert.ok(removedFrames>0);
    assert.equal(rendered.frames,inspection.frames-removedFrames);
    assert.equal(invoke("audit-media","cut.mp4","--expected-sha256",hash("cut.mp4")).passed,true);
    const transcript=invoke("transcribe","cut.mp4","--language","en","--bind-source","--out","result.json");
    assert.equal(transcript.sourceSha256,hash("cut.mp4"));
    const {words:output}=read("result.json");
    const reuse=invoke("edit","cut.mp4","--words","result.json","--python",file("missing-python"),
      "--no-captions","--out","reused");
    assert.equal(reuse.words,output.length);
    assert.deepEqual(read("reused/edit.json").words,output);
    assert.deepEqual(output.map(w=>normalize(w.word)),expected.filter((_,i)=>i!==index));
    const inputPcm=samples("take.mp4"),outputPcm=samples("cut.mp4");
    const neighbors=[compareNeighbor(inputPcm,outputPcm,words[index-1],0,fps),
      compareNeighbor(inputPcm,outputPcm,words[index+1],removedFrames/fps,fps)];
    assert.equal(hash("take.mp4"),original);
    assert.equal(hash(base),before);
    return {task:"05",fixture:"Samantha 150 wpm, synthetic English",inference,
      beforeWords:words.length,afterWords:output.length,removed:{index,start:target.start,end:target.end,firstRemoved,firstRetained},
      reusedWords:reuse.words,fps,beforeFrames:inspection.frames,afterFrames:rendered.frames,sampleRate,neighbors,
      revision:saved.revision,sourceSha256:original,outputSha256:hash("cut.mp4"),calls,
      pending:"Permissioned natural speech and human review of the join"};
  } finally { rmSync(cwd,{recursive:true,force:true}); }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))
  console.log(JSON.stringify(rehearseSpeech(fileURLToPath(new URL("../../bin/kavio.js",import.meta.url))),null,2));
