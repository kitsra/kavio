import { inspectEdit } from "./operations.mjs";
import { speakerTurns } from "./analysis.mjs";

const tokens = text => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

export function searchEdit(project, baseRevision, query, options = {}) {
  return searchMatches(project,baseRevision,query,options);
}

// Excerpt selection can discard ineligible speakers before the page limit.
// Keep callbacks out of the public search options and transport payloads.
export function searchMatches(project,baseRevision,query,options,eligible) {
  const { offset = 0, limit = 20, analysis, speaker } = options;
  const { revision, scenes, fps } = inspectEdit(project);
  if (baseRevision !== revision || (analysis && analysis.revision !== revision))
    throw Object.assign(new Error("Inspect and analyze the current revision again."), { code: "STALE_REVISION" });
  if (typeof query !== "string" || query.length > 512 || !Number.isSafeInteger(offset) ||
      offset < 0 || offset > project.words.length || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new Error("Expected a query up to 512 characters, word offset and limit from 1 to 100.");
  const phrase = tokens(query);
  if (!phrase.length || phrase.length > 32) throw new Error("Search for 1 to 32 words.");
  const sources = project.sources ?? [project];
  if (analysis && (analysis.version !== 1 || analysis.recordings.length !== sources.length))
    throw new Error("Invalid recording analysis.");
  const turns = sources.map(({ duration }, index) => {
    const row = analysis?.recordings[index];
    if (analysis && (row?.sourceIndex !== index || row.duration !== duration))
      throw new Error("Analysis does not match project sources.");
    if (speaker !== undefined && (!row?.speakers || typeof speaker !== "string" || !speaker.trim()))
      throw new Error("A speaker filter requires labels for every recording.");
    return speakerTurns(row?.speakers?.turns ?? [], duration);
  });
  // Word starts are ordered. For a speaker filter, skip misses without scanning
  // every turn on every token. Only materialize all labels for returned matches.
  const selected = speaker === undefined ? [] : turns.map(rows => rows.filter(t => t.speaker === speaker));
  const cursors = selected.map(() => ({ index: 0, end: -Infinity }));
  const matches = [];
  let occurrenceBytes = 0;
  let sourceIndex = 0, nextOffset = null;
  const window = [];
  for (let index = offset; index < project.words.length; index++) {
    const word = project.words[index];
    if (index && word.start < project.words[index - 1].start) throw new Error("Search requires source-ordered words.");
    while (sourceIndex + 1 < sources.length && sources[sourceIndex + 1].offset <= word.start) {
      sourceIndex++;
      window.length = 0;
    }
    const origin = sources[sourceIndex].offset ?? 0;
    if (word.end > origin + sources[sourceIndex].duration + 1e-6) throw new Error("Word crosses recording boundary.");
    for (const token of tokens(word.word)) {
      window.push({ token, index });
      if (window.length > phrase.length) window.shift();
      if (window.length !== phrase.length || !phrase.every((value, i) => window[i].token === value)) continue;
      const first = window[0].index;
      if (matches.at(-1)?.first === first) continue;
      if (eligible && !eligible(sourceIndex,first,index)) continue;
      const start = project.words[first].start;
      const end = Math.max(...window.map(w => project.words[w.index].end));
      if (speaker !== undefined) {
        const rows = selected[sourceIndex], cursor = cursors[sourceIndex];
        const from = start - origin, until = end - origin;
        while (cursor.index < rows.length && rows[cursor.index].start <= from)
          cursor.end = Math.max(cursor.end, rows[cursor.index++].end);
        if (cursor.end <= from && !(rows[cursor.index]?.start < until)) continue;
      }
      const speakers = [...new Set(turns[sourceIndex].filter(t => t.start < end - origin && t.end > start - origin)
        .map(t => t.speaker))];
      if (speaker !== undefined && !speakers.includes(speaker)) continue;
      if (matches.length === limit) { nextOffset = first; break; }
      // Only whole matches within a single scene are safe as a contiguous preview.
      const occurrences = [];
      // Include every frame touched by the words, even for sub-frame tokens.
      // Scene playback starts at its rounded recording-local offset.
      const firstFrame = Math.floor((start-origin)*fps+1e-8);
      const afterFrame = Math.ceil((end-origin)*fps-1e-8);
      for (const scene of scenes) {
        if (scene.sourceIndex !== sourceIndex || start < scene.start || end > scene.end) continue;
        const sceneOffset = Math.round((scene.start-origin)*fps);
        if (firstFrame < sceneOffset || afterFrame > sceneOffset + scene.durationFrames) continue;
        const startFrame = scene.startFrame + firstFrame - sceneOffset;
        const endFrame = scene.startFrame + afterFrame - sceneOffset;
        if (endFrame > startFrame) {
          occurrenceBytes += Buffer.byteLength(scene.id) + 32;
          if (occurrenceBytes > (options.maxBytes ?? Infinity))
            throw Object.assign(new Error("Search page too large. Reduce limit."), { code: "INVALID_EDIT" });
          occurrences.push({ id: scene.id, startFrame, endFrame });
        }
      }
      matches.push({ first, last: index, sourceIndex, start: start - origin, end: end - origin, speakers, occurrences });
    }
    if (nextOffset !== null) break;
  }
  return { revision, matches, nextOffset };
}
