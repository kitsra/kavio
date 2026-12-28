import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { renderEdit } from "../packages/cli/editor/incremental.mjs";
import { probe, execute } from "../packages/cli/editor/project.mjs";
import { strict as assert } from "node:assert";

// Run against a fresh directory. Source generation and validation are outside timed runs.
const root = resolve(process.argv[2] ?? "tmp/editor-benchmark");
await mkdir(root, { recursive: true });
const inputs = ["left.mp4", "right.mp4"].map((name) => join(root, name));
for (const [i, input] of inputs.entries()) {
  const args = i
    ? ["-vf", "hue=h=120"]
    : ["-f", "lavfi", "-i", "sine=frequency=330:duration=60", "-c:a", "aac"];
  await execute("ffmpeg", [
    "-nostdin",
    "-n",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    i ? "testsrc2=size=480x360:rate=30:duration=60" : "testsrc2=size=640x360:rate=24:duration=60",
    ...args,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    input,
  ]);
}
const folder = join(root, "session");
await execute(process.execPath, [
  "bin/kavio.js",
  "edit",
  ...inputs,
  "--no-speech",
  "--fps",
  "24",
  "--out",
  folder,
]);
const project = JSON.parse(await readFile(join(folder, "edit.json"), "utf8"));
project.scenes = Array.from({ length: 24 }, (_, i) => ({
  id: "scene-" + i,
  sourceIndex: i < 12 ? 0 : 1,
  start: i * 5,
  end: i * 5 + 5,
}));
project.words = Array.from({ length: 360 }, (_, i) => ({
  word: ["Sample", "frame", String(i)][i % 3],
  start: i / 3,
  end: (i + 1) / 3,
}));
const regression = process.argv.includes("--regression");
let cache = join(folder, ".kavio-scenes");
const results = [];
async function run(name, refresh, reuseBrowser, round) {
  const out = join(root, (round === undefined ? "" : round + "-") + name + ".mp4");
  const start = performance.now();
  const result = await renderEdit(project, inputs, cache, out, refresh, reuseBrowser);
  const elapsedMs = Math.round(performance.now() - start);
  const info = await probe(out);
  const sha256 = createHash("sha256")
    .update(await readFile(out))
    .digest("hex");
  const bytes = (await stat(out)).size;
  const decodedFrames = Number(await execute("ffprobe", ["-v","error","-select_streams","v:0","-count_frames",
    "-show_entries","stream=nb_read_frames","-of","csv=p=0",out]));
  assert.equal(decodedFrames,2880);
  const row = {
    name, round, warmup: round === 0, bytes, decodedFrames,
    containerBitrate: 8 * bytes / info.duration, fps: decodedFrames * 1000 / elapsedMs,
    soundtrackReused: result.soundtrackReused,
    hitRate: result.reused.length / project.scenes.length,
    elapsedMs,
    rendered: result.rendered.length,
    reused: result.reused.length,
    sha256,
    ...info,
  };
  console.log(row);
  results.push(row);
  await writeFile(join(root, "results.json"), JSON.stringify(results, null, 2));
  assert.equal(info.frames, 2880);
  assert.ok(Math.abs(info.audioDuration - 120) < 0.04);
}
await writeFile(join(folder, "long.json"), JSON.stringify(project, null, 2));
if (regression) {
  const original = project.words[18].word;
  for (let round=0; round<=3; round++) {
    cache = join(folder, "cache-" + round);
    project.words[18].word = original;
    await run("shared",true,true,round);
    await run("cached",false,true,round);
    project.words[18].word = "Changed";
    await run("revised",false,true,round);
    const group = results.slice(-3);
    assert.deepEqual(group.map(r=>r.rendered),[24,0,1]);
    assert.equal(group[0].sha256, group[1].sha256);
    assert.notEqual(group[1].sha256, group[2].sha256);
    for(const r of group) assert.ok(Math.abs(r.audioOffset)<1/24);
  }
  const median = values => [...values].sort((a,b)=>a-b)[1];
  const summary = ["shared","cached","revised"].map(name=>{
    const values=results.filter(r=>r.name===name&&!r.warmup).map(r=>r.elapsedMs);
    const medianMs=median(values);
    return {name,medianMs,madMs:median(values.map(v=>Math.abs(v-medianMs))),min:Math.min(...values),max:Math.max(...values)};
  });
  await writeFile(join(root,"summary.json"),JSON.stringify(summary,null,2));
  console.log(summary);
} else {
  await run("isolated", true, false);
  await run("shared", true, true);
  await run("cached", false, true);
  project.words[18].word = "Changed";
  await writeFile(join(folder, "revision.json"), JSON.stringify(project, null, 2));
  await run("revised", false, true);
  assert.equal(results[0].sha256, results[1].sha256);
  assert.equal(results[1].sha256, results[2].sha256);
  assert.notEqual(results[2].sha256, results[3].sha256);
  assert.deepEqual(
    results.map((r) => r.rendered),
    [24, 24, 0, 1]
  );
}
