import { checksum } from "../../packages/render/editor/identity.mjs";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { searchEdit } from "../../packages/render/editor/search.mjs";
import { assignSpeakers } from "./speaker-assignment.mjs";
import { speakerTurns } from "../../packages/render/editor/analysis.mjs";

// Keep the identity-sensitive result even when a reference also requests
// anonymous evaluation. Query answers never influence the assignment.
export function scoreAnalysis(project, report, reference) {
  if (reference.version===undefined || reference.version===1)
    return scoreLabels(project,report,reference);
  if (reference.version!==2 || reference.revision!==report.revision ||
      !Array.isArray(reference.sha256) || reference.sha256.length!==report.recordings.length ||
      !report.recordings.every(({sha256},i)=>typeof sha256==="string" &&
        /^[a-f0-9]{64}$/.test(sha256) && sha256===reference.sha256[i]))
    throw new Error("Expected a v2 reference for this revision and ordered recording digests.");
  const assignments=[];
  const named=scoreLabels(project,report,reference,assignments);
  // Reserve every reference label and query, including negative queries.
  // An unmatched cluster must never accidentally answer a named query.
  const reserved=new Set(reference.queries.map(q=>q.speaker));
  for (const turns of reference.turns) for (const row of turns) reserved.add(row.speaker);
  let counter=0;
  const recordings=report.recordings.map((row,i)=>{
    const labels=assignments[i];
    const turns=row.speakers.turns.map(turn=>{
      if (!labels.has(turn.speaker)) {
        while (reserved.has("unknown-"+counter)) counter++;
        labels.set(turn.speaker,"unknown-"+counter++);
      }
      return {...turn,speaker:labels.get(turn.speaker)};
    });
    return {...row,speakers:{...row.speakers,turns}};
  });
  const anonymous=scoreLabels(project,{...report,recordings},reference);
  return {...named,version:2,anonymous:{speech:anonymous.speech,retrieval:anonymous.retrieval}};
}

function scoreLabels(project, report, reference, assignments) {
  if (!Array.isArray(reference.turns) || reference.turns.length !== report.recordings.length ||
      !Array.isArray(reference.queries) || !reference.queries.length)
    throw new Error("Provide reference turns per source and at least one retrieval query.");
  const speech = { referenceSeconds: 0, missed: 0, falseAlarm: 0, confusion: 0 };
  for (const [i, recording] of report.recordings.entries()) {
    if (!recording.speakers) throw new Error("Speaker analysis required.");
    const events = [];
    const overlap = new Map();
    for (const [side, rows] of [reference.turns[i], recording.speakers.turns].entries()) {
      const turns=speakerTurns(rows, recording.duration);
      if (assignments && new Set(turns.map(t=>t.speaker)).size>128)
        throw new Error("Too many speakers for anonymous evaluation.");
      for (const { start, end, speaker } of turns) {
        events.push({ time: start, side, speaker, delta: 1 }, { time: end, side, speaker, delta: -1 });
      }
    }
    const active = [new Map(), new Map()];
    let previous = 0, correct = 0;
    for (const { time, side, speaker, delta } of events.sort((a,b) => a.time - b.time)) {
      const dt = time - previous;
      const [expected, actual] = active;
      speech.referenceSeconds += dt * expected.size;
      speech.missed += dt * Math.max(0, expected.size - actual.size);
      speech.falseAlarm += dt * Math.max(0, actual.size - expected.size);
      speech.confusion += dt * (Math.min(expected.size, actual.size) - correct);
      const current=active[side], other=active[1-side];
      const live=current.get(speaker);
      if (!live) {
        current.set(speaker,{start:time,count:1});
        if (other.has(speaker)) correct++;
      } else if ((live.count+=delta)===0) {
        current.delete(speaker);
        if (other.has(speaker)) correct--;
        // Close each shared interval once, when either speaker goes silent.
        // Overlapping turns for the same label count as one active voice.
        if (assignments) for (const [peer,interval] of other) {
          const shared=time-Math.max(live.start,interval.start);
          if (!shared) continue;
          const name=side===0 ? speaker : peer, label=side===0 ? peer : speaker;
          if (!overlap.has(name)) overlap.set(name,new Map());
          const row=overlap.get(name);
          row.set(label,(row.get(label) ?? 0)+shared);
        }
      }
      previous = time;
    }
    if (assignments) assignments.push(assignSpeakers(overlap));
  }
  const retrieval = { expected: 0, found: 0, correct: 0 };
  for (const { query, speaker, spans } of reference.queries) {
    if (!Array.isArray(spans)) throw new Error("Missing expected word spans.");
    const expected = new Set(spans.map(pair => {
      if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isSafeInteger) ||
          pair[0] < 0 || pair[1] < pair[0] || pair[1] >= project.words.length)
        throw new Error("Invalid expected word span.");
      return pair.join("/");
    }));
    retrieval.expected += expected.size;
    let offset = 0;
    do {
      const page = searchEdit(project, report.revision, query, { speaker, analysis: report, offset, limit: 100 });
      for (const hit of page.matches) {
        retrieval.found++;
        if (expected.delete(hit.first + "/" + hit.last)) retrieval.correct++;
      }
      offset = page.nextOffset;
    } while (offset !== null);
  }
  const ratio = (a,b) => b ? a / b : null;
  return { version: 1, recordings: report.recordings.length, queries: reference.queries.length,
    speech: { ...speech, errorRate: ratio(speech.missed + speech.falseAlarm + speech.confusion, speech.referenceSeconds) },
    retrieval: { ...retrieval, precision: ratio(retrieval.correct, retrieval.found), recall: ratio(retrieval.correct, retrieval.expected) } };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths=process.argv.slice(2);
  if (paths.length<3) throw new Error("Expected edit.json analysis.json reference.json [recordings...]");
  const [project,report,reference]=await Promise.all(paths.slice(0,3).map(async path=>
    JSON.parse(await readFile(path,"utf8"))));
  const media=paths.slice(3);
  if (reference.version===2) {
    // Only read media paths explicitly supplied by the operator.
    if (media.length!==report.recordings.length) throw new Error("Provide each recording in source order.");
    for (const [i,path] of media.entries()) {
      if (!(await stat(path)).isFile() || await checksum(path)!==report.recordings[i].sha256)
        throw new Error("Recording differs from the analyzed source at index "+i+".");
    }
  } else if (media.length) throw new Error("Use a v2 reference for source verification.");
  console.log(JSON.stringify(scoreAnalysis(project,report,reference), null, 2));
}
