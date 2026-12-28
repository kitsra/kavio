import { parseArgs } from "node:util";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { manageCache } from "./cache.mjs";
import { transcribe } from "./speech.mjs";
import { composition, probe, reviewHtml, validateProject } from "./project.mjs";
import { ingestEdit, transcribeRecording, editIdentity, inspectEdit, inspectRollEdit, locateProgramFrame, planEdits, reviewEdits, transcriptPage } from "@kitsra/kavio-render/editor";
import { renderEdit } from "./incremental.mjs";

const help = `Kavio local editing
  kavio storyboard <video> [--expected-sha256 digest] --out <new-folder> (--frames 0,15,30 | --project <edit.json> [--revision token]) [--max-edge 640]
  kavio audit-media <video> [--expected-sha256 digest]
  kavio audit <composition.json> [--export name] [--frames 0,15,30] [--inset 24]
  kavio otio-export <edit.json> --urls <urls.json> --out <new.otio>
  kavio otio-import <timeline.otio> --catalog <recordings.json> --out <new.json>
  kavio subtitles <file.srt|file.vtt|file.ass|cues.json> --fps 30 --out <new-file>
  kavio loudness <media>
  kavio scopes <video> [--frame 0] [--out <report.html>]
  kavio proxy <video> --out <proxy.mp4|proxy.webm> [--max-edge 960] [--input-color srgb-bt601|srgb-bt709]
  kavio proxy <video> --out <new-folder> --edges 640,960,1280 [--format mp4|webm] [--input-color srgb-bt601|srgb-bt709]
  kavio transcribe <video> [--out words.json] [--bind-source] [--language en] [--model path] [--python path]
  kavio edit <video> [more videos...] --out <new-folder> [--words words.json | --no-speech]
             [--silence 0.6] [--padding 0.12] [--remove 0,1] [--fps 30] [--no-captions]
  kavio edit-history <edit.json> [--before 20] [--limit 20]
  kavio edit-commit <edit.json> --ops <commit.json>
  kavio edit-checkout <edit.json> --generation 1 --out <revision.json>
  kavio edit-inspect <edit.json> [--at <frame-or-timecode> | --cut-after <scene-id> [--delta-frames N]]
  kavio edit-identity <edit.json>
  kavio edit-analyze <edit.json> [--threshold 0.3] [--rttm turns.rttm | --channels host,guest] [--out analysis.json]
  kavio edit-reframe <edit.json> --revision <token> --out <portrait.json> [--vision] [--analysis analysis.json] [--config framing.json]
  kavio edit-suggest <edit.json> --revision <token> [--min-pause 0.8] [--padding 0.15] [--fillers um,uh] [--limit 50]
  kavio edit-excerpts <edit.json> --revision <token> --request-stdin [--analysis <report.json>]
  kavio edit-search <edit.json> --revision <token> (--query <phrase> | --query-stdin) [--analysis analysis.json] [--speaker label] [--offset 0] [--limit 20]
  kavio edit-transcript <edit.json> --revision <token> [--offset 0] [--limit 50]
  kavio edit-apply <edit.json> --ops <request.json> (--dry-run [--audit-changes] | --out <revision.json>)
  kavio edit-review <edit.json> --serve [--proxy 0=preview.webm ...]
  kavio edit-review <edit.json> --out <page.html>
  kavio captions <edit.json> --out <composition.json>
  kavio edit-cache <edit.json> [--max-mb 512 [--apply]]
  kavio edit-render <edit.json> --out <cut.mp4> [--revision <token>] [--source-digest <digest>] [--private-cache] [--refresh] [--encoder software|videotoolbox] [--target-lufs -16] [--join-fade-ms 5] [--scene-renderer auto|browser-overlay]
Times are seconds. Word indices start at zero. Keep the revision beside edit.json.\n`;

const text = { type: "string" },
  flag = { type: "boolean" };
const speech = { python: text, model: text, language: text };
const flags = {
  storyboard: { revision: text, "expected-sha256": text, frames: text, project: text, "max-edge": text },
  audit: { frames: text, inset: text, export: text },
  "audit-media": { "expected-sha256": text },
  loudness: {},
  "otio-export": { urls: text },
  "otio-import": { catalog: text },
  subtitles: { fps: text },
  scopes: { frame: text },
  proxy: { "max-edge": text, edges: text, format: text, "input-color": text },
  transcribe: { ...speech, "bind-source": flag },
  edit: {
    ...speech,
    words: { ...text, multiple: true },
    "no-speech": flag,
    "no-captions": flag,
    silence: text,
    padding: text,
    remove: text,
    fps: text,
  },
  "edit-cache": { "max-mb": text, apply: flag },
  "edit-history": { before: text, limit: text },
  "edit-commit": { ops: text },
  "edit-checkout": { generation: text },
  "edit-inspect": { at: text, "cut-after": text, "delta-frames": text },
  "edit-identity": {},
  "edit-analyze": { threshold: text, channels: text, rttm: { ...text, multiple: true } },
  "edit-reframe": { revision: text, config: text, analysis: text, vision: flag },
  "edit-suggest": { revision: text, "min-pause": text, padding: text, fillers: text, limit: text },
  "edit-excerpts": { revision: text, "request-stdin": flag, analysis: text },
  "edit-search": { revision: text, query: text, "query-stdin": flag, analysis: text, speaker: text, offset: text, limit: text },
  "edit-transcript": { revision: text, offset: text, limit: text },
  "edit-apply": { ops: text, "dry-run": flag, "audit-changes": flag },
  "edit-review": { serve: flag, proxy: { ...text, multiple:true } },
  captions: {},
  "edit-render": { revision: text, "source-digest": text, "private-cache": flag, refresh: flag, encoder: text, "target-lufs": text, "join-fade-ms": text, "scene-renderer": text },
};
const json = (value) => JSON.stringify(value, null, 2) + "\n";
const load = async (path) => JSON.parse(await readFile(path, "utf8"));
const save = (path, data) => writeFile(path, data, { flag: "wx" });

async function readStdin(limit, label) {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > limit) throw new Error(label + " input exceeds " + limit + " bytes.");
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", {fatal:true}).decode(Buffer.concat(chunks));
}

async function run(command, args) {
  if (command === "edit-inspect") {
    const delta = args.indexOf("--delta-frames");
    if (delta >= 0 && /^-\d+$/.test(args[delta + 1]))
      args.splice(delta, 2, "--delta-frames=" + args[delta + 1]);
  }
  if (command === "edit-render") {
    const target = args.indexOf("--target-lufs");
    if (target >= 0 && /^-\d+(?:\.\d+)?$/.test(args[target + 1]))
      args.splice(target, 2, "--target-lufs=" + args[target + 1]);
  }
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { ...flags[command], out: text },
  });
  if (values.proxy && !values.serve) throw new Error("--proxy requires edit-review --serve.");
  if (
    !positionals.length ||
    (command !== "edit" && positionals.length !== 1) ||
    (!values.out && !values.serve && !["audit-media", "audit", "loudness", "scopes", "transcribe", "edit-cache", "edit-history", "edit-commit", "edit-inspect", "edit-identity", "edit-analyze", "edit-search", "edit-excerpts", "edit-suggest", "edit-transcript", "edit-apply"].includes(command))
  )
    throw new Error(help);
  const input = resolve(positionals[0]);
  if (!(await stat(input)).isFile()) throw new Error("Expected a local file.");
  if (command === "otio-export" || command === "otio-import") {
    const { exportOtio, importOtio } = await import("@kitsra/kavio-render/editor");
    const exporting = command === "otio-export";
    const mapping = exporting ? values.urls : values.catalog;
    if (!mapping) throw new Error(exporting ? "Provide --urls for each project recording." : "Provide --catalog with approved local recordings.");
    const output = resolve(values.out);
    if (extname(output).toLowerCase() !== (exporting ? ".otio" : ".json"))
      throw new Error(exporting ? "Choose a new .otio file." : "Choose a new .json edit project.");
    async function readJson(path) {
      const info = await stat(path);
      if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error("Expected a regular JSON file up to 16 MiB.");
      return JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(await readFile(path)));
    }
    const source = await readJson(input), options = await readJson(mapping);
    const result = exporting ? exportOtio(source, options) : importOtio(source, options);
    await save(output, json(exporting ? result.timeline : result.project));
    return {output, losses:result.losses};
  }
  if (command === "subtitles") {
    const { importSubtitles, exportSubtitles } = await import("@kitsra/kavio-render");
    const fps = Number(values.fps);
    if (!Number.isSafeInteger(fps) || fps < 1) throw new Error("Specify a positive integer --fps for the composition.");
    const output = resolve(values.out);
    const from = extname(input).slice(1).toLowerCase(), to = extname(output).slice(1).toLowerCase();
    if (![from, to].every(format => ["srt", "vtt", "ass", "json"].includes(format)) || (from === "json" && to === "json"))
      throw new Error("Choose SRT, VTT, ASS or inline caption JSON with at least one subtitle file.");
    if ((await stat(input)).size > 8 * 1024 * 1024) throw new Error("Subtitle input exceeds 8 MiB.");
    const source = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(input));
    const parsed = from === "json" ? JSON.parse(source) : undefined;
    if (from === "json" && (parsed?.kind !== "inline" || !Array.isArray(parsed.cues)))
      throw new Error("Expected an inline Kavio caption source with a cues array.");
    const imported = from === "json" ? { cues: parsed.cues, warnings: [] } : importSubtitles(source, from, fps);
    const encoded = to === "json" ? { text: json({kind: "inline", cues: imported.cues}), warnings: [] }
      : exportSubtitles(imported.cues, to, fps);
    await save(output, encoded.text);
    return { output, fps, cueCount: imported.cues.length, warnings: [...imported.warnings, ...encoded.warnings] };
  }
  if (command === "storyboard") {
    if ((values.frames === undefined) === (values.project === undefined)) throw new Error(help);
    if (values.frames !== undefined && !/^\d+(,\d+)*$/.test(values.frames))
      throw new Error("Expected comma-separated integer frames.");
    const { storyboardFrames, createStoryboard } = await import("@kitsra/kavio-render/editor");
    if (values.revision !== undefined && values.project === undefined)
      throw new Error("Provide --project when checking a storyboard revision.");
    const project = values.project === undefined ? undefined : await load(values.project);
    if (values.revision !== undefined && inspectEdit(project).revision !== values.revision)
      throw Object.assign(new Error("Project changed. Locate the rendered revision."), { code: "STALE_REVISION" });
    const frames = values.frames === undefined ? storyboardFrames(project) : values.frames.split(",").map(Number);
    const output = resolve(values.out);
    return { output, ...await createStoryboard(input, output, frames, { maxEdge: Number(values["max-edge"] ?? 640), expectedSha256: values["expected-sha256"] }) };
  }
  if (command === "audit-media") {
    if (values.out !== undefined) throw new Error("Audit writes only to stdout.");
    const { auditMedia } = await import("@kitsra/kavio-render/editor");
    return auditMedia(input, { expectedSha256: values["expected-sha256"] });
  }
  if (command === "audit") {
    if (values.out !== undefined) throw new Error("Audit writes only to stdout.");
    if (values.frames !== undefined && !/^\d+(,\d+)*$/.test(values.frames))
      throw new Error("Expected comma-separated integer frames.");
    const { auditComposition } = await import("@kitsra/kavio-render/editor");
    return auditComposition(await load(input), {
      preset: values.export, frames: values.frames?.split(",").map(Number), inset: Number(values.inset ?? 0), assetRoot: dirname(input),
    });
  }
  if (command === "loudness") {
    if (values.out !== undefined) throw new Error("Loudness inspection writes only to stdout.");
    const { inspectAudioLoudness } = await import("@kitsra/kavio-render");
    return inspectAudioLoudness(input);
  }
  if (command === "scopes") {
    const { inspectVideoFrame } = await import("@kitsra/kavio-render");
    const { scopeReport } = await import("./scopes.mjs");
    if (values.frame !== undefined && !/^\d+$/.test(values.frame)) throw new Error("Expected a nonnegative frame number.");
    if (values.out !== undefined && !/\.html$/i.test(values.out)) throw new Error("Choose an HTML report path.");
    const result = await inspectVideoFrame(input, Number(values.frame ?? 0));
    if (values.out) await save(values.out, scopeReport(result));
    return { frame: result.frame, summary: result.summary, output: values.out };
  }
  if (["edit-history", "edit-commit", "edit-checkout"].includes(command)) {
    const { editHistory, commitEdit, checkoutEdit } = await import("@kitsra/kavio-render/editor");
    if (command === "edit-checkout") {
      if (!/^\d+$/.test(values.generation ?? "")) throw new Error(help);
      return checkoutEdit(input, Number(values.generation), values.out);
    }
    if (values.out !== undefined) throw new Error(help);
    if (command === "edit-history")
      return editHistory(input, { before: values.before === undefined ? undefined : Number(values.before),
        limit: Number(values.limit ?? 20) });
    if (!values.ops) throw new Error(help);
    return commitEdit(input, await load(values.ops));
  }
  if (command === "edit-transcript") {
    if (!values.revision || values.out !== undefined) throw new Error(help);
    return transcriptPage(await load(input), values.revision, Number(values.offset ?? 0), Number(values.limit ?? 50));
  }
  if (command === "edit-analyze") {
    const { analyzeEdit, channelProvider, rttmProvider } = await import("@kitsra/kavio-render/editor");
    const project = await load(input);
    validateProject(project);
    const paths = (project.sources ?? [project]).map(item => resolve(dirname(input), item.source));
    if (values.channels !== undefined && values.rttm) throw new Error("Choose channels or RTTM.");
    const providers = values.channels !== undefined
      ? paths.map(() => channelProvider(values.channels.split(",").map(label => label.trim())))
      : await Promise.all((values.rttm ?? []).map(async file => rttmProvider(await readFile(file, "utf8"))));
    const report = await analyzeEdit(project, paths, join(dirname(input), ".kavio-analysis"), {
      threshold: Number(values.threshold ?? 0.3), providers,
    });
    if (values.out) {
      await writeFile(values.out, json(report), { flag: "wx", mode: 0o600 });
      return { output: values.out, revision: report.revision };
    }
    return report;
  }
  if (command === "edit-reframe") {
    const output = resolve(values.out);
    if (!values.revision || dirname(output) !== dirname(input) || !/\.json$/i.test(output))
      throw new Error("Specify a revision and a new sibling JSON filename.");
    const { reframeEdit } = await import("@kitsra/kavio-render/editor");
    const project = await load(input);
    validateProject(project);
    const paths = (project.sources ?? [project]).map(item => resolve(dirname(input), item.source));
    const config = values.config ? await load(values.config) : {};
    if (!config || typeof config !== "object" || Array.isArray(config) ||
        Object.keys(config).some(k => !["width", "height", "sources"].includes(k)))
      throw new Error("Expected width, height and sources in framing config.");
    const result = await reframeEdit(project, paths, {
      ...config, baseRevision: values.revision, vision: values.vision, cache: join(dirname(input), ".kavio-analysis"),
      analysis: values.analysis ? await load(values.analysis) : undefined,
    });
    await writeFile(output, json(result.project), { flag: "wx", mode: 0o600 });
    return { output, ...result.summary };
  }
  if (command === "edit-suggest") {
    if (!values.revision || values.out !== undefined) throw new Error(help);
    const { suggestEdits } = await import("@kitsra/kavio-render/editor");
    return suggestEdits(await load(input), values.revision, {
      minPause: Number(values["min-pause"] ?? 0.8), padding: Number(values.padding ?? 0.15),
      fillers: values.fillers?.split(",").filter(Boolean), limit: Number(values.limit ?? 50),
    });
  }
  if (command === "edit-excerpts") {
    if (!values.revision || !values["request-stdin"] || values.out !== undefined) throw new Error(help);
    let request;
    try { request = JSON.parse(await readStdin(65536, "Excerpt")); }
    catch {
      throw Object.assign(new Error("Expected UTF-8 excerpt request JSON up to 64 KiB."), {code:"INVALID_EDIT"});
    }
    const { excerptRequests } = await import("@kitsra/kavio-render/editor");
    if (request?.analysis!==undefined)
      throw Object.assign(new Error("Pass the analysis file separately with --analysis."),{code:"INVALID_EDIT"});
    const project=await load(input);
    if (values.analysis!==undefined) {
      if (!request || typeof request!=="object" || Array.isArray(request))
        throw Object.assign(new Error("Expected an excerpt request."),{code:"INVALID_EDIT"});
      const report=await load(values.analysis);
      if (report?.revision!==values.revision || inspectEdit(project).revision!==values.revision)
        throw Object.assign(new Error("Reanalyze the current edit."),{code:"STALE_REVISION"});
      const paths=(project.sources??[project]).map(source=>resolve(dirname(input),source.source));
      const {assets}=await editIdentity(project,paths);
      if (!Array.isArray(report.recordings) || report.recordings.length!==assets.length ||
          assets.some(({sha256},i)=>report.recordings[i]?.sha256!==sha256))
        throw Object.assign(new Error("Recording changed. Reanalyze the current edit."),{code:"STALE_REVISION"});
      request.analysis=report;
    }
    return excerptRequests(project, values.revision, request);
  }
  if (command === "edit-search") {
    if (!values.revision || (values.query !== undefined) === Boolean(values["query-stdin"]) || values.out !== undefined)
      throw new Error(help);
    let query = values.query;
    if (values["query-stdin"]) {
      query = await readStdin(2048, "Search");
    }
    const { searchEdit } = await import("@kitsra/kavio-render/editor");
    return searchEdit(await load(input), values.revision, query, {
      analysis: values.analysis ? await load(values.analysis) : undefined, speaker: values.speaker,
      offset: Number(values.offset ?? 0), limit: Number(values.limit ?? 20),
    });
  }
  if (command === "edit-identity") {
    if (values.out !== undefined) throw new Error("Identity report writes only to stdout.");
    const project = await load(input);
    validateProject(project);
    return editIdentity(project, (project.sources ?? [project]).map(item => resolve(dirname(input), item.source)));
  }
  if (command === "edit-inspect") {
    if (values.out !== undefined) throw new Error("Inspection writes only to stdout.");
    const project = await load(input);
    const info = inspectEdit(project);
    const id = values["cut-after"];
    const delta = values["delta-frames"];
    if (delta !== undefined && (id === undefined || !/^[+-]?\d+$/.test(delta)))
      throw new Error("Specify --cut-after and a whole-frame --delta-frames.");
    if (id !== undefined) {
      if (values.at !== undefined) throw new Error("Choose --at or --cut-after.");
      return { ...info, cut: inspectRollEdit(project, id, Number(delta ?? 0)) };
    }
    return values.at === undefined ? info : { ...info, position: locateProgramFrame(project,values.at) };
  }
  if (command === "edit-apply") {
    const dryRun = values["dry-run"] ?? false;
    if (values["audit-changes"] && !dryRun) throw new Error("--audit-changes requires --dry-run.");
    if (!values.ops || dryRun === (values.out !== undefined)) throw new Error(help);
    const output = dryRun ? undefined : resolve(values.out);
    if (output && (dirname(output) !== dirname(input) || !/\.json$/i.test(output)))
      throw new Error("Save a new JSON revision beside the edit file.");
    const project = await load(input);
    const request = await load(values.ops);
    const sources = (project.sources ?? [project]).map((item) => resolve(dirname(input), item.source));
    if (values["audit-changes"]) return { dryRun, ...await reviewEdits(project, request, sources) };
    const { project: next, summary } = planEdits(project, request, sources);
    if (output) await save(output, json(next));
    return { dryRun, output, ...summary };
  }
  if (command === "edit-cache") {
    validateProject(await load(input));
    const maxBytes =
      values["max-mb"] === undefined ? undefined : Math.floor(Number(values["max-mb"]) * 1048576);
    if (values["max-mb"] !== undefined && !/^\d+(?:\.\d+)?$/.test(values["max-mb"]))
      throw new Error("Invalid --max-mb");
    return manageCache(join(dirname(input), ".kavio-scenes"), { maxBytes, apply: values.apply });
  }
  const out = resolve(values.out ?? input + ".words.json");
  if (values.serve && values.out !== undefined) throw new Error("Choose either --serve or --out.");
  if (!values.serve) {
    try {
      await stat(out);
      throw new Error("Output already exists: " + out);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (command === "proxy") {
    const { createVideoProxy, createVideoProxyLadder } = await import("@kitsra/kavio-render");
    if (values.edges !== undefined) {
      if (!values.out || values["max-edge"] !== undefined || !/^\d+(,\d+)*$/.test(values.edges))
        throw new Error("Use --edges 640,960,1280 with --out <new-folder> and omit --max-edge.");
      return createVideoProxyLadder(input, out, {inputColor:values["input-color"], format:values.format, maxEdges:values.edges.split(",").map(Number)});
    }
    return createVideoProxy(input, out, { inputColor: values["input-color"], format: values.format, maxEdge: Number(values["max-edge"] ?? 960) });
  }
  if (command === "transcribe" && values["bind-source"]) {
    const bound = await transcribeRecording(input, (path, audioOffset) =>
      transcribe(path, { ...values, audioOffset }));
    await writeFile(out, json(bound), { flag: "wx", mode: 0o600 });
    return { output: out, words: bound.words.length, sourceSha256: bound.sourceSha256 };
  }
  if (command === "transcribe") {
    const { audioOffset } = await probe(input, { allowAudioOnly: true });
    const words = await transcribe(input, { ...values, audioOffset });
    await save(out, json(words));
    return { output: out, words: words.length };
  }
  if (command === "edit") {
    if (values.words && values["no-speech"]) throw new Error("Choose --words or --no-speech.");
    if (values.words && values.words.length !== positionals.length)
      throw new Error("Provide one --words file per input, in source order.");
    const inputs = positionals.map((name) => resolve(name));
    const project = await ingestEdit(inputs, {
      projectDir: out, fps: Number(values.fps ?? 30), padding: Number(values.padding ?? 0.12),
      minSilence: Number(values.silence ?? 0), captions: !values["no-captions"],
      removeWords: values.remove === undefined ? [] : values.remove.split(",").map(token => /^\d+$/.test(token) ? Number(token) : NaN),
      ...(values.words ? { transcripts: await Promise.all(values.words.map(load)) }
        : values["no-speech"] ? { noSpeech: true }
        : { transcribe: (path, audioOffset) => transcribe(path, { ...values, audioOffset }) }),
    });
    const doc = composition(project, inputs);
    const page = await reviewHtml(project);
    await mkdir(out);
    await save(join(out, "edit.json"), json(project));
    await save(join(out, "composition.json"), json(doc));
    await save(join(out, "review.html"), page);
    return {
      output: out,
      scenes: project.scenes.length,
      words: project.words.length,
      frames: doc.composition.durationFrames,
    };
  }
  const project = await load(input);
  // Check and render the same parsed snapshot, before touching any source or cache.
  const revision = command === "edit-render" ? inspectEdit(project).revision : undefined;
  if (command !== "edit-render") validateProject(project);
  if (values.revision !== undefined && values.revision !== revision)
    throw Object.assign(new Error("Project changed. Inspect it again before rendering."), { code: "STALE_REVISION" });
  const source = (project.sources ?? [project]).map((item) => resolve(dirname(input), item.source));
  for (const path of source)
    if (!(await stat(path)).isFile()) throw new Error("Missing local source: " + path);
  if (command === "edit-render") {
    if (!/\.mp4$/i.test(out)) throw new Error("Choose an MP4 output.");
    const scratch = values["private-cache"] ? await mkdtemp(join(dirname(out), ".kavio-render-")) : undefined;
    try {
      const result = await renderEdit(
        project,
        source,
        scratch ?? join(dirname(input), ".kavio-scenes"),
        out,
        values.refresh,
        true,
        values.encoder,
        { targetLufs: values["target-lufs"] === undefined ? undefined : Number(values["target-lufs"]),
          joinFadeMs: Number(values["join-fade-ms"] ?? 0) },
        values["scene-renderer"],
        values["source-digest"]
      );
      return { ...result, revision };
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    }
  }
  if (command === "edit-review") {
    if (values.serve) {
      const { serveReview } = await import("./serve-review.mjs");
      const { reviewProxies } = await import("./review-proxy.mjs");
      const proxies = await reviewProxies(values.proxy ?? [], source, project.fps);
      const { url } = await serveReview(project, source, proxies);
      return { url, proxySourceIndices:[...proxies.keys()] };
    }
    if (dirname(out) !== dirname(input)) throw new Error("Keep review pages beside the edit file.");
    await save(out, await reviewHtml(project));
  } else await save(out, json(composition(project, source)));
  return { output: out };
}

export async function editorMain(argv) {
  const machine = argv.includes("--json");
  const [command, ...args] = argv.filter((arg) => arg !== "--json");
  const versioned = args[0]?.startsWith("--editor-protocol=");
  const envelope = versioned ? { editorProtocol: 1 } : {};
  if (versioned && args.shift() !== "--editor-protocol=1") {
    process.stdout.write(json({ command, ...envelope, ok: false, errors: [{
      code: "CLI_PROTOCOL", message: "This CLI supports editor protocol 1."
    }] }));
    return 1;
  }
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(help);
    return 0;
  }
  try {
    const result = await run(command, args);
    process.stdout.write(json({ command, ...envelope, ok: true, ...result }));
    return 0;
  } catch (error) {
    const code = ["SOURCE_MISMATCH", "TRANSCRIPT_MISMATCH", "EXPORT_MISMATCH", "OTIO_UNSUPPORTED", "INVALID_EDIT", "STALE_REVISION", "REQUEST_CONFLICT", "HISTORY_INVALID"].includes(error.code) ? error.code : "EDIT_FAILED";
    if (machine)
      process.stdout.write(json({ command, ...envelope, ok: false, errors: [{ code, message: error.message }] }));
    else process.stderr.write(command + ": " + error.message + "\n");
    return 1;
  }
}
