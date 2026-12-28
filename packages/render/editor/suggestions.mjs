import { inspectEdit } from "./operations.mjs";

// A transcript gap is a review candidate. It may contain breath, music or
// untranscribed speech. Never infer approval or mutate the source transcript.
export function suggestEdits(project, baseRevision, options = {}) {
  const { revision, fps, scenes } = inspectEdit(project);
  if (revision !== baseRevision)
    throw Object.assign(new Error("Inspect the current revision again."), { code: "STALE_REVISION" });
  const { minPause = 0.8, padding = 0.15, fillers = ["um", "uh"], limit = 50 } = options;
  if (!Number.isFinite(minPause) || !Number.isFinite(padding) || padding < 0 || minPause <= padding * 2 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Array.isArray(fillers) ||
      fillers.length > 32 || fillers.some(f => typeof f !== "string" || !/^\p{L}{1,32}$/u.test(f)))
    throw new Error("Provide letter-only fillers, a pause longer than twice the padding and a limit of 1 to 100.");
  const allowed = new Set(fillers.map(f => f.toLowerCase()));
  const sources = project.sources ?? [project];
  const candidates = sources.map(() => []);
  const ordered = project.words.map((word, index) => ({ ...word, index })).sort((a,b) => a.start - b.start);
  let sourceIndex = 0, right;
  for (const [i, word] of ordered.entries()) {
    while (sourceIndex + 1 < sources.length && sources[sourceIndex + 1].offset <= word.start) {
      sourceIndex++;
      right = undefined;
    }
    const source = sources[sourceIndex];
    if (word.end > (source.offset ?? 0) + source.duration + 1e-6) throw new Error("Word crosses recording boundary.");
    if (!source.audio) continue;
    if (right && word.start - right.end >= minPause) {
      candidates[sourceIndex].push({ kind: "pause", start: right.end + padding, end: word.start - padding,
        first: right.index, last: word.index, from: right.end, to: word.start });
    }
    const token = word.word.trim().replace(/[,.!?…]+$/u, "");
    if (allowed.has(token.toLowerCase()) && word.end > word.start &&
        (!right || right.end <= word.start) && (ordered[i + 1]?.start ?? Infinity) >= word.end) {
      candidates[sourceIndex].push({ kind: "filler", start: word.start, end: word.end,
        first: word.index, last: word.index, from: word.start, to: word.end });
    }
    if (!right || word.end > right.end) right = word;
  }
  const suggestions = [];
  let truncated = false;
  outer: for (const [i, scene] of scenes.entries()) {
    if (project.scenes[i].motion?.length) continue;
    const rows = candidates[scene.sourceIndex];
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid].from < scene.start) lo = mid + 1;
      else hi = mid;
    }
    for (let j = lo; j < rows.length && rows[j].to <= scene.end; j++) {
      const row = rows[j];
      // Round inward, preserving adjacent speech and both scene handles.
      const firstFrame = Math.ceil((row.start - scene.start) * fps - 1e-8);
      const endFrame = Math.floor((row.end - scene.start) * fps + 1e-8);
      if (firstFrame < 1 || endFrame >= scene.durationFrames || endFrame <= firstFrame) continue;
      if (suggestions.length === limit) { truncated = true; break outer; }
      suggestions.push({ kind: row.kind, sceneId: scene.id, first: row.first, last: row.last,
        operation: { op: "extract_range", atFrame: scene.startFrame + firstFrame, durationFrames: endFrame - firstFrame } });
    }
  }
  // Apply accepted items in this order to keep earlier output frame numbers stable.
  return { revision, reviewRequired: true, suggestions: suggestions.reverse(), truncated };
}
