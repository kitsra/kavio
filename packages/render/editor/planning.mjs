import { motionLayerId } from "./motion.mjs";
import { editReviewFrames } from "./review-frames.mjs";
import { applyEdits, editDiff, inspectEdit } from "./operations.mjs";
import { indexWords, captionCues } from "./speech.mjs";
import { composition } from "./project.mjs";

export function planEdits(project, request, sources, limits) {
  const next = applyEdits(project, request, limits);
  limits?.checkCandidate?.(next);
  const document = composition(next, sources ?? (next.sources ?? [next]).map(item => item.source));
  const diff = editDiff(project, next);
  // A move changes the final join, but leaves scene-local render documents intact.
  const changed = new Set([...diff.trimmed.map(item => item.id), ...(diff.added ?? []), ...(diff.motionChanged ?? []), ...(diff.sceneAudioChanged ?? [])]);
  if (diff.brandChanged) for (const scene of next.scenes) changed.add(scene.id);
  const affected = diff.captionsChanged ? next.words :
    next.captions === false ? [] : diff.correctedWords.map(index => next.words[index]);
  if (affected.length) {
    const index = indexWords([...affected].sort((a, b) => a.start - b.start));
    for (const scene of next.scenes) {
      if (captionCues(index, [scene], next.fps).length) changed.add(scene.id);
    }
  }
  const summary = {
    baseRevision: request.baseRevision, diff, estimatedInvalidatedScenes: [...changed], ...inspectEdit(next),
  };
  summary.review = editReviewFrames(project, next, summary);
  return { project: next, document, summary };
}

// Only append-only batches have a stable operation-to-layer mapping. Never
// suggest deleting existing project content or deciding between distinct labels.
function duplicateLowerThirds(project, operations) {
  if (operations.length < 2 || operations.some(item => item.op !== "add_lower_third")) return [];
  const locations = new Map(project.scenes.map((scene, ordinal) =>
    [scene.id, { ordinal, next: scene.motion?.length ?? 0 }]));
  const first = new Map();
  const duplicates = [];
  for (const [index, item] of operations.entries()) {
    const location = locations.get(item.id);
    const layer = motionLayerId(location.ordinal, location.next++);
    const key = JSON.stringify([item.id, item.frame, item.durationFrames, item.text]);
    const original = first.get(key);
    if (!original) first.set(key, { index, layer });
    else duplicates.push({
      code: "DUPLICATE_LOWER_THIRD", keepOperationIndex: original.index, omitOperationIndex: index,
      element: original.layer, otherElement: layer
    });
  }
  return duplicates;
}

// Audit the exact in-memory candidate. A stale base or invalid operation
// must fail before opening a file or starting a browser.
export async function reviewEdits(project, request, sources, limits) {
  const { document, summary } = planEdits(project, request, sources, limits);
  const { frames } = summary.review;
  if (!frames.length) return { ...summary, audit: null, suggestions: [] };
  const duplicates = duplicateLowerThirds(project, request.operations);
  const { auditComposition } = await import("./audit.mjs");
  const audit = await auditComposition(document, { frames });
  const collisions = new Set(audit.issues.filter(issue => issue.code === "TEXT_COLLISION")
    .map(issue => [issue.element, issue.otherElement].sort().join("/")));
  const suggestions = duplicates.filter(pair => collisions.has([pair.element, pair.otherElement].sort().join("/")));
  return { ...summary, audit, suggestions };
}
