import { link, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  manageCache, diagnoseEditor, analyzeEdit, channelProvider, rttmProvider, editIdentity, type RecordingAnalysis,
  ingestEdit, editHistory, commitEdit, checkoutEdit, excerptRequests, type ExcerptSearch, searchEdit, suggestEdits, reframeEdit, type CommitRequest, type HistoryBudget,
  auditComposition, auditMedia, composition, createStoryboard, storyboardFrames, inspectEdit, inspectRollEdit, locateProgramFrame, planEdits, reviewEdits, renderEdit, transcriptPage, validateProject, type EditProject, type EditRequest
} from "@kitsra/kavio-render/editor";
import type { JsonSchema, ToolDefinition, ToolResult } from "./types.js";

function checkBudget(data: EditProject, inspection = inspectEdit(data)) {
  if (inspection.scenes.length > 2000 || inspection.wordCount > 100000 || Buffer.byteLength(JSON.stringify(inspection)) > 512 * 1024)
    reject("Project exceeds inspection limits.");
  if ((data.version === 2 && data.sources.length > 64) || inspection.frames > 216000 || !Number.isSafeInteger(inspection.frames))
    reject("Project exceeds edit limits.");
  if (data.framing) {
    let events = 0;
    for (const scene of inspection.scenes) {
      const keys = data.framing.tracks[scene.sourceIndex]!;
      const offset = data.version === 1 ? 0 : data.sources[scene.sourceIndex]!.offset;
      const start = Math.round((scene.start - offset) * data.fps);
      let lo = 0, hi = keys.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (keys[mid]!.frame < start) lo = mid + 1;
        else hi = mid;
      }
      while (lo < keys.length && keys[lo++]!.frame < start + scene.durationFrames)
        if (++events > 10000) reject("Framing exceeds the edit tool budget.");
    }
  }
  // Bound expansion even when many short scenes repeat the same dense transcript.
  if (data.scenes.length * data.words.length > 200000) {
    const starts = data.words.map(w => w.start).sort((a, b) => a - b);
    const ends = data.words.map(w => w.end).sort((a, b) => a - b);
    const count = (values: number[], time: number, inclusive: boolean) => {
      let lo = 0, hi = values.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (inclusive ? values[mid]! <= time : values[mid]! < time) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const uses = data.scenes.reduce((n, s) => n + count(starts, s.end, false) - count(ends, s.start, true), 0);
    if (uses > 200000) reject("Repeated transcript ranges exceed the edit budget.");
  }
}

const string = { type: "string" };
const index = { type: "integer", minimum: 0 };
const revision = { type: "string", pattern: "^[a-f0-9]{64}$" };
const operations = {
  type: "array", minItems: 1, maxItems: 100,
  description: "Ordered edits: set_scene_audio(id,controls) updates one picture clip. Omit fields to keep them or use null to reset individual controls. audioEnvelope replaces the gain curve with increasing scene-local frame keys from 0 through durationFrames inclusive. set_audio_clips(clips) replaces all independent audio lanes using output startFrame and recording-local offsetFrames. Use [] to clear. set_brand(brand) sets or clears visual defaults. add_lower_third(id,frame,durationFrames,text) uses scene-local frames. remove_words(indexes) cuts source words from every occurrence. insert_source and overwrite_source take sourceIndex, inFrame, durationFrames and output atFrame. extract_range takes atFrame and durationFrames. split_scene(id,frame) uses local frames. duplicate_scene(id) copies count consecutive scenes (default 1, maximum 100) after the originals or at optional zero-based toIndex through the current scene count. join_scene takes id. roll_edit, slip_scene, slide_scene, ripple_in and ripple_out take id and signed deltaFrames. Positive deltas move endpoints later. Negative deltas move them earlier. slip_scene moves both endpoints equally. ripple_in or ripple_out adjusts one endpoint and can restore trimmed material. set_scene_range(id,start,end) replaces both boundaries in cumulative source seconds and may restore trimmed edges within the same recording. trim_scene(id,start,end) keeps a half-open range within the current scene in cumulative source seconds. End is an exclusive timestamp, not a duration. Keep unrequested edges unchanged. move_scene(id,toIndex) and remove_scene(id) accept optional count for 1 to 100 consecutive scenes. toIndex for moves is the final first index. Also correct_word(index,word), set_captions(enabled). Indices start at zero.",
  items: {
    type: "object", required: ["op"], additionalProperties: false,
    properties: {
      op: { type: "string", enum: ["set_scene_audio", "set_audio_clips", "set_brand", "add_lower_third", "remove_words", "insert_source", "overwrite_source", "extract_range", "split_scene", "duplicate_scene", "join_scene", "roll_edit", "slip_scene", "slide_scene", "ripple_in", "ripple_out", "trim_scene", "set_scene_range", "move_scene", "remove_scene", "correct_word", "set_captions"] },
      controls: {type:"object",minProperties:1,additionalProperties:false,properties:{
        audioGain:{anyOf:[{type:"number",minimum:0,maximum:1},{type:"null"}]},
        audioPan:{anyOf:[{type:"number",minimum:-1,maximum:1},{type:"null"}]},
        audioMuted:{anyOf:[{type:"boolean"},{type:"null"}]},
        audioEnvelope:{anyOf:[{type:"array",minItems:1,maxItems:64,items:{
          type:"object",required:["frame","value"],additionalProperties:false,
          properties:{frame:index,value:{type:"number",minimum:0,maximum:1}}
        }},{type:"null"}]}
      }},
      clips: {type:"array", maxItems:32, items:{type:"object",additionalProperties:false,
        required:["id","sourceIndex","offsetFrames","startFrame","durationFrames"],
        properties:{id:{type:"string",minLength:1,maxLength:128},sourceIndex:index,offsetFrames:index,startFrame:index,
          durationFrames:{type:"integer",minimum:1},volume:{type:"number",minimum:0,maximum:1},
          muted:{type:"boolean"},pan:{type:"number",minimum:-1,maximum:1},fadeInFrames:index,fadeOutFrames:index}}},
      sourceIndex: index, inFrame: index, atFrame: index, durationFrames: { type: "integer", minimum: 1 },
      id: string, count: { type: "integer", minimum: 1, maximum: 100 }, frame: index, deltaFrames: { type: "integer" }, start: { type: "number" }, end: { type: "number" }, toIndex: index,
      text: string, brand: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false,
        required: ["fontFamily", "captionScale", "captionColor", "highlightColor", "lowerColor", "lowerBackground"],
        properties: { fontFamily: string, captionScale: { type: "number", minimum: 0.75, maximum: 2 },
          captionColor: string, highlightColor: string, lowerColor: string, lowerBackground: string } }] },
      indexes: { type: "array", items: index, minItems: 1 }, index, word: string, enabled: { type: "boolean" }
    }
  }
};
const maxProject = 8 * 1024 * 1024;
function reject(message: string, code = "INVALID_EDIT"): never {
  throw Object.assign(new Error(message), { code });
}

async function localFile(root: string, path: string, maxBytes: number) {
  const local = relative(root, path);
  if (local === ".." || local.startsWith(".." + sep) || isAbsolute(local) || (await realpath(path)) !== path)
    reject("Expected a file inside the edit root without symlinks.");
  const info = await stat(path);
  if (!info.isFile() || info.size > maxBytes) reject("File exceeds the edit tool limits.");
  return path;
}

function outputName(name: unknown, ext: string): string {
  if (typeof name !== "string" || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,119}$/.test(name) ||
      !name.endsWith(ext)) reject("Choose a new sibling filename ending in " + ext);
  return name;
}

function rootRelative(value: unknown): value is string {
  return typeof value === "string" && !isAbsolute(value) && !value.includes("\\") &&
    value.split("/").every(part => !!part && part !== "." && part !== ".." &&
      !part.startsWith(".kavio-analysis-job-") && !part.startsWith(".kavio-ingest-") && !part.startsWith(".kavio-history-") && !part.startsWith(".kavio-checkout-"));
}

async function ingest(root: string, project: string, args: Record<string, unknown>) {
  const { recordings, transcripts, noSpeech, fps = 30, captions = true } = args;
  if (!Array.isArray(recordings) || !recordings.length || recordings.length > 64)
    reject("Provide one to 64 local recordings.");
  if (typeof fps !== "number" || !Number.isInteger(fps) || fps < 1 || fps > 120 || typeof captions !== "boolean")
    reject("Expected an integer fps from 1 to 120 and a boolean captions setting.");
  if (noSpeech === true ? transcripts !== undefined :
      noSpeech !== undefined || !Array.isArray(transcripts) || transcripts.length !== recordings.length)
    reject("Supply one transcript per recording or choose noSpeech: true.");
  const output = resolve(root, project);
  outputName(basename(output), ".json");
  const dir = dirname(output);
  if (await realpath(dir) !== dir || !(await stat(dir)).isDirectory())
    reject("Choose an existing project directory without symlinks.");
  const paths: string[] = [];
  let remaining = 512 * 1024 * 1024;
  for (const recording of recordings) {
    if (!rootRelative(recording) || !/\.(mp4|mov|webm|mkv)$/i.test(recording))
      reject("Use root-relative MP4, MOV, WebM or MKV files.");
    const path = await localFile(root, resolve(root, recording), remaining);
    remaining -= (await stat(path)).size;
    paths.push(path);
  }
  const supplied = [];
  remaining = maxProject;
  if (Array.isArray(transcripts)) for (const transcript of transcripts) {
    if (!rootRelative(transcript) || !transcript.endsWith(".json"))
      reject("Use root-relative JSON transcripts.");
    const file = await localFile(root, resolve(root, transcript), remaining);
    const raw = await readFile(file);
    remaining -= raw.length;
    const words = JSON.parse(raw.toString("utf8"));
    supplied.push(words);
  }
  const data = await ingestEdit(paths, { projectDir: dir, fps, captions, restricted: true,
    ...(noSpeech === true ? { noSpeech: true as const } : { transcripts: supplied }) });
  const inspection = inspectEdit(data);
  checkBudget(data, inspection);
  const bytes = JSON.stringify(data) + "\n";
  if (Buffer.byteLength(bytes) > maxProject) reject("Project exceeds 8 MiB.");
  const stage = await mkdtemp(join(dir,".kavio-ingest-"));
  try {
    const temp = join(stage,"edit.json");
    await writeFile(temp, bytes, {flag:"wx",mode:0o600});
    await link(temp, output);
  } finally {
    await rm(stage, {recursive:true,force:true});
  }
  return inspection;
}

async function recordingPaths(root: string, dir: string, data: EditProject) {
  const sources = data.version === 1 ? [data] : data.sources;
  const paths = [];
  let remaining = 512 * 1024 * 1024;
  for (const source of sources) {
    const path = resolve(dir,source.source);
    if (!/\.(mp4|mov|webm|mkv)$/i.test(path)) reject("Expected local video sources.");
    await localFile(root,path,remaining);
    remaining -= (await stat(path)).size;
    paths.push(path);
  }
  return paths;
}

async function verifiedAnalysis(root: string, dir: string, data: EditProject, file: unknown, revision: string) {
  const path = await localFile(root,join(dir,outputName(file,".json")),maxProject);
  const analysis: RecordingAnalysis = JSON.parse(await readFile(path,"utf8"));
  if (analysis.revision !== revision) reject("Analyze this revision again.","STALE_REVISION");
  const {assets} = await editIdentity(data,await recordingPaths(root,dir,data));
  if (analysis.version !== 1 || !Array.isArray(analysis.recordings) || analysis.recordings.length !== assets.length ||
      assets.some(({sha256},i)=>analysis.recordings[i]?.sha256 !== sha256))
    reject("Media differs from the analysis. Reanalyze the recordings.","STALE_REVISION");
  return analysis;
}

async function analyze(root: string, dir: string, data: EditProject, args: Record<string, unknown>) {
  const output = outputName(args.filename, ".json");
  if (data.duration > 7200 || data.duration * data.fps > 216000) reject("Source duration exceeds analysis limits.");
  const paths = await recordingPaths(root,dir,data);
  const {channels,rttm,threshold = 0.3} = args;
  if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold <= 0 || threshold >= 1)
    reject("Choose a shot threshold between zero and one.");
  if (channels !== undefined && rttm !== undefined) reject("Choose isolated channels or RTTM.");
  const providers = [];
  if (channels !== undefined) {
    if (!Array.isArray(channels) || !channels.length || channels.length > 16 || channels.some(x=>typeof x !== "string"))
      reject("Provide up to 16 channel labels.");
    const provider = channelProvider(channels,{restricted:true});
    for (const _ of paths) providers.push(provider);
  }
  if (rttm !== undefined) {
    if (!Array.isArray(rttm) || rttm.length !== paths.length) reject("Provide one sibling RTTM per recording.");
    let remaining = maxProject;
    for (const file of rttm) {
      const path = await localFile(root,join(dir,outputName(file,".rttm")),remaining);
      const raw = await readFile(path);
      remaining -= raw.length;
      providers.push(rttmProvider(raw.toString("utf8")));
    }
  }
  // Persistent analysis is opt-in in the local SDK. MCP must bound retained files
  // even when a caller varies threshold or labels on every request.
  const stage = await mkdtemp(join(dir,".kavio-analysis-job-"));
  try {
    const report = await analyzeEdit(data,paths,join(stage,"cache"),{threshold,providers,restricted:true});
    const bytes = JSON.stringify(report)+"\n";
    if (Buffer.byteLength(bytes)>maxProject) reject("Analysis exceeds 8 MiB.");
    const temp = join(stage,"report.json");
    await writeFile(temp,bytes,{flag:"wx",mode:0o600});
    await link(temp,join(dir,output));
    return {revision:report.revision,filename:output,recordings:report.recordings.map(row=>({
      sourceIndex:row.sourceIndex,cutCount:row.cuts.length,turnCount:row.speakers?.turns.length ?? 0,
    }))};
  } finally { await rm(stage,{recursive:true,force:true}); }
}

// This directory is provisioned and owned by the host, never a tool argument.
async function privateCache(root: string, path: string) {
  if (!isAbsolute(path)) reject("Expected an absolute cache directory.");
  const cache = await realpath(path);
  const info = await stat(cache);
  const outside = (a: string, b: string) => {
    const rel = relative(a,b);
    return rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel);
  };
  if (!outside(root,cache) || !outside(cache,root) || !info.isDirectory() ||
      !process.getuid || info.uid !== process.getuid() || (info.mode & 0o077))
    reject("Use a separate private cache directory owned by the host.");
  return cache;
}

async function handle(name: string, rootPath: string | undefined, args: Record<string, unknown>, cachePath: string | undefined, history: HistoryBudget) {
  if (!rootPath) reject("Configure KAVIO_EDIT_ROOT to enable local project access.", "EDIT_ROOT_REQUIRED");
  const root = await realpath(rootPath);
  if (name === "doctor_edit") {
    if (!(await stat(root)).isDirectory()) reject("Configure an existing edit directory.", "EDIT_ROOT_REQUIRED");
    return diagnoseEditor();
  }
  const { project, baseRevision, filename } = args;
  if (!rootRelative(project) || !project.endsWith(".json"))
    reject("Expected a relative project JSON path.");
  if (name === "ingest_edit") return ingest(root, project, args);
  const input = await localFile(root, resolve(root, project), maxProject);
  const dir = dirname(input);
  const data: unknown = JSON.parse(await readFile(input, "utf8"));
  validateProject(data);
  const inspection = inspectEdit(data);
  if (inspection.scenes.length > 2000 || inspection.wordCount > 100000 ||
      Buffer.byteLength(JSON.stringify(inspection)) > 512 * 1024) reject("Project exceeds inspection limits.");
  const limits = { ...history, maxBytes: maxProject, checkCandidate: checkBudget };
  if (name === "edit_history") {
    const { project: _project, ...page } = args;
    return editHistory(input, page, limits);
  }
  if (name === "commit_edit") {
    const { project: _project, ...request } = args;
    return commitEdit(input, request as CommitRequest, limits);
  }
  if (name === "checkout_edit")
    return checkoutEdit(input, args.generation as number, join(dir, outputName(filename, ".json")), limits);
  if (name === "inspect_edit") {
    if (args.cutAfter !== undefined || args.deltaFrames !== undefined) {
      if (typeof args.cutAfter !== "string" || args.at !== undefined ||
          (args.deltaFrames !== undefined && !Number.isSafeInteger(args.deltaFrames)))
        reject("Choose cutAfter with an optional whole-frame deltaFrames, or at.");
      try { return { ...inspection, cut: inspectRollEdit(data, args.cutAfter, args.deltaFrames as number | undefined) }; }
      catch (error) { reject(error instanceof Error ? error.message : "Invalid roll preview."); }
    }
    if (args.at === undefined) return inspection;
    if (typeof args.at !== "string") reject("Supply a frame number or timecode as text.");
    try { return { ...inspection, position: locateProgramFrame(data, args.at) }; }
    catch (error) { reject(error instanceof Error ? error.message : "Invalid program position."); }
  }
  if (baseRevision !== inspection.revision) reject("Inspect the current project again.", "STALE_REVISION");
  if (name === "analyze_edit") {
    checkBudget(data,inspection);
    return analyze(root,dir,data,args);
  }
  if (name === "read_analysis") {
    checkBudget(data,inspection);
    const {sourceIndex, kind, offset = 0, limit = 100} = args;
    if (typeof sourceIndex !== "number" || !Number.isSafeInteger(sourceIndex) || sourceIndex < 0 ||
        (kind !== "cuts" && kind !== "turns") || typeof offset !== "number" || !Number.isSafeInteger(offset) ||
        offset < 0 || typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      reject("Choose a recording, cuts or turns, a valid offset and a limit from 1 to 100.");
    const report = await verifiedAnalysis(root,dir,data,args.analysis,inspection.revision);
    const row = report.recordings[sourceIndex];
    if (!row || row.sourceIndex !== sourceIndex) reject("Missing recording.");
    const entries = kind === "cuts" ? row.cuts : row.speakers?.turns;
    if (!Array.isArray(entries) || offset > entries.length) reject("No such analysis page.");
    const items = entries.slice(offset,offset+limit).map(entry=>{
      if (kind === "cuts" && "time" in entry && Number.isFinite(entry.time) && Number.isFinite(entry.score))
        return {time:entry.time,score:entry.score};
      if (kind === "turns" && "start" in entry && Number.isFinite(entry.start) && Number.isFinite(entry.end) &&
          typeof entry.speaker === "string" && entry.speaker.length <= 128)
        return {start:entry.start,end:entry.end,speaker:entry.speaker};
      return reject("Invalid analysis entry.");
    });
    const page = {revision:inspection.revision,sourceIndex,kind,items,nextOffset:offset+limit<entries.length ? offset+limit : null};
    if (Buffer.byteLength(JSON.stringify(page)) > 65536) reject("Analysis page too large. Reduce limit.");
    return page;
  }
  if (name === "identify_edit") {
    checkBudget(data,inspection);
    const {offset = 0,limit = 100} = args;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > data.words.length ||
        typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      reject("Choose a valid word offset and a limit from 1 to 100.");
    const identity = await editIdentity(data,await recordingPaths(root,dir,data));
    return {...identity,words:identity.words.slice(offset,offset+limit),
      nextOffset:offset+limit < identity.words.length ? offset+limit : null};
  }
  if (name === "suggest_edits") {
    checkBudget(data, inspection);
    const page = suggestEdits(data, inspection.revision, { limit: (args.limit as number | undefined) ?? 50 });
    if (Buffer.byteLength(JSON.stringify(page)) > 65536) reject("Suggestion page too large. Reduce limit.");
    return page;
  }
  if (name === "select_excerpts") {
    checkBudget(data,inspection);
    const {project:_project,baseRevision:_revision,...request}=args;
    if (args.analysis!==undefined)
      request.analysis=await verifiedAnalysis(root,dir,data,args.analysis,inspection.revision);
    const result=excerptRequests(data,inspection.revision,request as unknown as ExcerptSearch);
    if (Buffer.byteLength(JSON.stringify(result))>65536) reject("Excerpt response too large. Narrow the search.");
    return result;
  }
  if (name === "search_transcript") {
    checkBudget(data, inspection);
    if (args.speaker !== undefined && (args.analysis === undefined || typeof args.speaker !== "string" ||
        !args.speaker.trim() || args.speaker.length > 128))
      reject("A speaker filter needs a label and a sibling analysis report.");
    const page = searchEdit(data, inspection.revision, args.query as string, {
      ...(args.analysis !== undefined && {analysis:await verifiedAnalysis(root,dir,data,args.analysis,inspection.revision)}),
      ...(typeof args.speaker === "string" && {speaker:args.speaker}),
      maxBytes: 65536, offset: (args.offset as number | undefined) ?? 0, limit: (args.limit as number | undefined) ?? 20,
    });
    if (Buffer.byteLength(JSON.stringify(page)) > 65536) reject("Search page too large. Reduce limit.");
    return page;
  }
  if (name === "read_transcript") {
    const page = transcriptPage(data, baseRevision, args.offset as number, args.limit as number);
    if (Buffer.byteLength(JSON.stringify(page)) > 65536) reject("Transcript page too large. Reduce limit.");
    return page;
  }
  if (name === "audit_edit_export" || name === "storyboard_edit") {
    const verify = args.expectedSha256 === undefined ? {} : { expectedSha256: args.expectedSha256 as string };
    const file = outputName(filename, ".mp4");
    const path = await localFile(root, join(dir, file), 512 * 1024 * 1024);
    if (name === "storyboard_edit") {
      const folder = outputName(args.folder, "");
      const frames = args.frames === undefined ? storyboardFrames(data) : args.frames as number[];
      return { folder, filename: file, ...await createStoryboard(path, join(dir, folder), frames, verify) };
    }
    return { filename: file, ...await auditMedia(path, verify) };
  }
  const sources = data.version === 1 ? [data] : data.sources;
  checkBudget(data, inspection);
  const paths = sources.map(item => resolve(dir, item.source));
  if (name === "plan_edit" && args.auditChanges !== undefined && typeof args.auditChanges !== "boolean")
    reject("auditChanges must be a boolean.");
  const review = name === "plan_edit" && args.auditChanges === true;
  if (review || name === "render_edit" || name === "audit_edit" || name === "reframe_edit") {
    if (inspection.frames * data.width * data.height > 112_000_000_000)
      reject("Render exceeds the output pixel budget.");
    let remaining = 512 * 1024 * 1024;
    for (const path of paths) {
      if (!/\.(mp4|mov|webm|mkv)$/i.test(path)) reject("Expected local video sources.");
      await localFile(root, path, remaining);
      if (args.expectedSourceDigest !== undefined) remaining -= (await stat(path)).size;
    }
    if (review) {
      const report = await reviewEdits(data, { baseRevision, operations: args.operations } as EditRequest, paths, {
        maxBytes: maxProject,
        checkCandidate(candidate) {
          if (Buffer.byteLength(JSON.stringify(candidate)) + 1 > maxProject) reject("Revision exceeds 8 MiB.");
          const info = inspectEdit(candidate);
          checkBudget(candidate, info);
          if (info.frames * candidate.width * candidate.height > 112_000_000_000)
            reject("Candidate exceeds the output pixel budget.");
        }
      });
      if (Buffer.byteLength(JSON.stringify(report)) > 512 * 1024)
        reject("Review too large. Plan a smaller batch.");
      return report;
    }
    if (name === "reframe_edit") {
      const sibling = async (value: unknown) => JSON.parse(await readFile(await localFile(root,
        join(dir, outputName(value, ".json")), maxProject), "utf8"));
      const config = await sibling(args.config);
      const output = outputName(filename, ".json");
      const result = await reframeEdit(data, paths, {
        baseRevision: inspection.revision, width: config.width, height: config.height, sources: config.sources,
        analysis: args.analysis === undefined ? undefined : await sibling(args.analysis), checkCandidate: checkBudget,
      });
      const json = JSON.stringify(result.project) + "\n";
      if (Buffer.byteLength(json) > maxProject || Buffer.byteLength(JSON.stringify(result.summary)) > 512 * 1024)
        reject("Portrait revision or report exceeds the tool budget.");
      await writeFile(join(dir, output), json, { flag: "wx", mode: 0o600 });
      return { ...result.summary, filename: output };
    }
    if (name === "audit_edit") {
      const report = await auditComposition(composition(data, paths), {
        ...(args.frames === undefined ? {} : { frames: args.frames as number[] }),
        ...(args.inset === undefined ? {} : { inset: args.inset as number })
      });
      if (Buffer.byteLength(JSON.stringify(report)) > 512 * 1024)
        reject("Audit report too large. Request fewer frames.");
      return { revision: baseRevision, ...report };
    }
    const output = outputName(filename, ".mp4");
    const cache = cachePath ? await privateCache(root,cachePath) : undefined;
    const work = await mkdtemp(join(dir, ".kavio-render-"));
    try {
      const render = async () => renderEdit(data, paths, cache ?? join(work, "cache"), join(work, "result.mp4"), false, true, "software", {
        ...(args.targetLufs === undefined ? {} : { targetLufs: args.targetLufs as number }),
        ...(args.joinFadeMs === undefined ? {} : { joinFadeMs: args.joinFadeMs as number }),
      }, "auto", args.expectedSourceDigest as string | undefined);
      const result = await render().finally(async () => {
        if (cache) await manageCache(cache,{maxBytes:512 * 1024 * 1024,apply:true});
      });
      if ((await stat(result.output)).size > 512 * 1024 * 1024) reject("Export exceeds 512 MiB.");
      await link(result.output, join(dir, output));
      return { revision: baseRevision, filename: output, sha256: result.sha256, sourceDigest: result.sourceDigest, frames: result.frames, rendered: result.rendered, reused: result.reused, backends: result.backends, ...(result.mix && { mix: result.mix }) };
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
  const request = { baseRevision, operations: args.operations } as EditRequest;
  const { project: next, summary } = planEdits(data, request, paths, { maxBytes: maxProject, checkCandidate: checkBudget });
  const json = JSON.stringify(next) + "\n";
  if (Buffer.byteLength(json) > maxProject) reject("Revision exceeds 8 MiB.");
  if (name === "plan_edit") return summary;
  const output = outputName(filename, ".json");
  await writeFile(join(dir, output), json, { flag: "wx", mode: 0o600 });
  return { ...summary, filename: output };
}

export function editTools(root: string | undefined, cachePath?: string, budget: HistoryBudget = {}): ToolDefinition[] {
  const history = {
    maxGenerations: budget.maxGenerations ?? 256,
    maxHistoryBytes: budget.maxHistoryBytes ?? 128 * 1024 * 1024,
  };
  if (Object.values(history).some(limit => !Number.isSafeInteger(limit) || limit < 0))
    throw new RangeError("History limits must be nonnegative safe integers.");
  function tool(name: string, description: string, extra: JsonSchema, optional: string[] = []): ToolDefinition {
    const properties = name === "doctor_edit" ? {} : { project: { type: "string", description: "Project JSON path relative to the configured edit root." }, ...extra };
    const required = Object.keys(properties).filter(key => !optional.includes(key));
    return {
      name, description, inputSchema: { type: "object", properties, required, additionalProperties: false },
      async handler(input): Promise<ToolResult> {
        try {
          if (!input || typeof input !== "object" || Array.isArray(input) ||
              required.some(key => !Object.hasOwn(input, key)) ||
              Object.keys(input).some(key => !Object.hasOwn(properties, key)))
            reject("Unexpected or missing tool arguments.");
          const args = input as Record<string, unknown>;
          if (Buffer.byteLength(JSON.stringify(args)) > 128 * 1024) reject("Request exceeds 128 KiB.");
          return { ok: true, data: await handle(name, root, args, cachePath, history) };
        } catch (error) {
          const raw = (error as NodeJS.ErrnoException).code;
          const safe = raw === "FRAME_UNAVAILABLE" || raw === "SOURCE_MISMATCH" || raw === "TRANSCRIPT_MISMATCH" || raw === "EXPORT_MISMATCH" || raw === "REQUEST_CONFLICT" || raw === "HISTORY_INVALID" || raw === "HISTORY_LIMIT" || raw === "INVALID_EDIT" || raw === "STALE_REVISION" || raw === "EDIT_ROOT_REQUIRED";
          const message = safe ? (error as Error).message : raw === "EEXIST" ?
            "Output already exists." : "Check the project, local media, parameters and render prerequisites.";
          return { ok: false, errors: [{ code: safe ? raw : "EDIT_FAILED", severity: "error", message,
            path: raw === "FRAME_UNAVAILABLE" ? "frames" : "project", stage: "validation", retryable: raw === "STALE_REVISION" }] };
        }
      }
    };
  }
  const baseRevision = revision;
  return [
    tool("doctor_edit", "Check local recording ingest, video-only export and browser overlay prerequisites before editing. Reports named blockers and recovery hints without project paths.", {}),
    tool("ingest_edit", "Create a new project JSON in an existing directory. Supply root-relative recordings in order and either a timed-word array or kavio-transcript-v1 JSON file per recording, or noSpeech: true. Returns inspection without transcript text.",
      { recordings: {type:"array", items:string, minItems:1, maxItems:64},
        transcripts: {type:"array", items:string, minItems:1, maxItems:64},
        noSpeech:{type:"boolean"}, fps:{type:"integer", minimum:1, maximum:120}, captions:{type:"boolean"} },
      ["transcripts","noSpeech","fps","captions"]),
    tool("edit_history", "Read a shared history head, storage usage, limits and newest-first entries. Always pass the original project.",
      { before: index, limit: { type: "integer", minimum: 1, maximum: 100 } }, ["before", "limit"]),
    tool("commit_edit", "Append to the shared head. Supply operations or restoreGeneration. Retry exact requests with the same requestId.",
      { baseRevision, generation: index, requestId: string, operations, restoreGeneration: index },
      ["operations", "restoreGeneration"]),
    tool("checkout_edit", "Copy one history generation to a new sibling JSON snapshot for review, planning or rendering.",
      { generation: index, filename: string }),
    tool("inspect_edit", "Read scene IDs, times and revision without transcript text. Optional at resolves a zero-based program frame or non-drop HH:MM:SS:FF to a source frame. Alternatively use cutAfter with a scene ID and optional signed deltaFrames to preview both sides of a roll without saving.",
      {at:string, cutAfter:string, deltaFrames:{type:"integer"}}, ["at","cutAfter","deltaFrames"]),
    tool("read_analysis", "Read a bounded page of recording-local shot cuts or authorized speaker turns from a sibling analysis JSON.",
      { baseRevision, analysis:string, sourceIndex:index, kind:{type:"string",enum:["cuts","turns"]},
        offset:index, limit:{type:"integer", minimum:1, maximum:100} },["offset","limit"]),
    tool("identify_edit", "Hash authorized recordings and page through stable source-word IDs without text or file paths.",
      { baseRevision, offset:index, limit:{type:"integer", minimum:1, maximum:100} },["offset","limit"]),
    tool("analyze_edit", "Save shot boundaries and optional speaker turns as a new sibling JSON. Choose isolated channel labels or one sibling RTTM file per source. No remote provider.",
      { baseRevision, filename:string, threshold:{type:"number"}, channels:{type:"array",items:string,minItems:1,maxItems:16},
        rttm:{type:"array",items:string,minItems:1,maxItems:64} },["threshold","channels","rttm"]),
    tool("reframe_edit", "Create a portrait revision from sibling framing config and optional analysis JSON. Supply samples or manual overrides. No detector is launched.",
      { baseRevision, filename: string, config: string, analysis: string }, ["analysis"]),
    tool("suggest_edits", "Find possible pauses and fillers for human review. Keep accepted operations in returned order.",
      { baseRevision, limit: { type: "integer", minimum: 1, maximum: 100 } }, ["limit"]),
    tool("select_excerpts", "Read authorized transcript quotes for 1–12 search phrases. For single-speaker quotes include analysis (sibling JSON), sourceIndex and speaker. Repeat the same request with shortlistId and one distinct numeric ID per topic in ids. Plan each returned request independently on the original project. No writes.",
      { baseRevision, queries:{type:"array",minItems:1,maxItems:12,items:{type:"string",minLength:1,maxLength:512}},
        paddingSeconds:{type:"number",minimum:0,maximum:1},maxGapSeconds:{type:"number",minimum:0,maximum:10},
        analysis:string,sourceIndex:{type:"integer",minimum:0},speaker:{type:"string",minLength:1,maxLength:128},
        shortlistId:revision, ids:{type:"array",minItems:1,maxItems:12,items:{type:"integer",minimum:1,maximum:100}} },
      ["paddingSeconds","maxGapSeconds","shortlistId","ids","analysis","sourceIndex","speaker"]),
    tool("search_transcript", "Find authorized source phrases including removed passages. Returns word indices, source seconds and whole-scene occurrences in output frames. A sibling analysis JSON enables speaker filtering.",
      { baseRevision, query: { type: "string", minLength: 1, maxLength: 512 }, offset: index,
        analysis:string, speaker:string, limit: { type: "integer", minimum: 1, maximum: 100 } }, ["offset", "limit","analysis","speaker"]),
    tool("read_transcript", "Read up to 100 source words including removed passages. Use only for authorized transcripts.",
      { baseRevision, offset: index, limit: { type: "integer", minimum: 1, maximum: 100 } }, ["offset", "limit"]),
    tool("plan_edit", "Preview a batch without writing. Returns the candidate revision, diff and review.frames for storyboard_edit. Set auditChanges to check sampled overlay layout against authorized local media before saving.",
      { baseRevision, operations, auditChanges: { type: "boolean" } }, ["auditChanges"]),
    tool("apply_edit", "Save an edit batch as a new sibling JSON revision.", { baseRevision, operations, filename: string }),
    tool("audit_edit", "Measure compiled overlay text, safe zones and timeline gaps at sampled output frames.",
      { baseRevision, frames: { type: "array", items: index, minItems: 1, maxItems: 120 },
        inset: { type: "number", minimum: 0 } }, ["frames", "inset"]),
    tool("storyboard_edit", "Decode PNGs from a sibling MP4 into a fresh sibling folder. The last zero-based index is render_edit.frames minus one. Pass expectedSha256 from render_edit to check the file. Defaults to project joins and scene samples.",
      { baseRevision, filename: string, expectedSha256: string, folder: string, frames: { type: "array", items: index, minItems: 1, maxItems: 48 } }, ["frames", "expectedSha256"]),
    tool("audit_edit_export", "Check audio peaks, timestamp continuity and stream boundaries of a sibling MP4. Pass expectedSha256 from render_edit to check the file.",
      { baseRevision, filename: string, expectedSha256: string }, ["expectedSha256"]),
    tool("render_edit", "Export an inspected revision to a new sibling MP4. Pass expectedSourceDigest from identify_edit to pin the recording bytes and order.",
      { baseRevision, filename: string, expectedSourceDigest: string, targetLufs: { type: "number", minimum: -30, maximum: -12 },
        joinFadeMs: { type: "integer", minimum: 0, maximum: 50 } }, ["expectedSourceDigest", "targetLufs", "joinFadeMs"]),
  ];
}

/**
 * A single read-only planning tool for a host-selected project snapshot.
 * Keep paths and revision tokens in trusted host state. The provider proposes
 * operations only. The normal edit handler checks the revision on every call.
 */
export function createEditPlanner({editRoot, project, baseRevision, sceneIds}: {
  editRoot: string;
  project: string;
  baseRevision: string;
  sceneIds?: readonly string[];
}): ToolDefinition {
  if (typeof editRoot !== "string" || !editRoot || !rootRelative(project) || !project.endsWith(".json") ||
      typeof baseRevision !== "string" || !/^[a-f0-9]{64}$/.test(baseRevision))
    throw new TypeError("Inspect a local project before binding a planner.");
  const schema=structuredClone(operations);
  let choices: Set<string> | undefined;
  if (sceneIds !== undefined) {
    if (!Array.isArray(sceneIds) || !sceneIds.length || sceneIds.length>100 ||
        Array.from(sceneIds).some(id=>typeof id!=="string" || !id.trim() || id.length>128) ||
        new Set(sceneIds).size!==sceneIds.length)
      throw new TypeError("Supply 1 to 100 distinct scene IDs from the inspection.");
    choices=new Set(sceneIds);
    // Several properties share the same string schema. Replace only the
    // top-level operation ID, leaving audio clip IDs and text unconstrained.
    const idSchema={type:"string",enum:[...choices]};
    schema.items.properties.id=idSchema;
  }
  const plan = editTools(editRoot).find(tool => tool.name === "plan_edit")!;
  return {
    name: plan.name,
    description: "Preview edits on the inspected recording. The host supplies the project and revision. " +
      "Use set_scene_range(id,start,end) to set both edges in absolute cumulative source seconds, including restoring a trimmed opening or ending. The end is an exclusive timestamp. Keep unrequested edges unchanged. " +
      "trim_scene can only shorten the current interval. Neither operation may reintroduce removed speech. " +
      "To move the entire retained interval without changing its length use slip_scene(id,deltaFrames). " +
      "To restore a trimmed edge use ripple_in or ripple_out with id and deltaFrames. " +
      "Signed frame deltas are seconds times fps. Positive moves later, negative earlier. No files are written.",
    inputSchema: {type:"object", properties:{operations:schema}, required:["operations"], additionalProperties:false},
    handler(input) {
      if (!input || typeof input !== "object" || Array.isArray(input) ||
          Object.keys(input).length !== 1 || !Object.hasOwn(input,"operations"))
        return {ok:false, errors:[{code:"INVALID_EDIT", severity:"error", message:"Supply only operations.",
          path:"operations", stage:"validation", retryable:false}]};
      const batch=(input as Record<string,unknown>).operations;
      if (choices && Array.isArray(batch) && batch.some(item=>item && typeof item==="object" &&
          Object.hasOwn(item,"id") && !choices.has(item.id)))
        return {ok:false,errors:[{code:"INVALID_EDIT",severity:"error",message:"Use a scene ID from this inspection.",
          path:"operations",stage:"validation",retryable:false}]};
      return plan.handler({project,baseRevision,operations:batch});
    }
  };
}
