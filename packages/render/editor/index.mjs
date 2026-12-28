import { previewRollEdit } from "./trim.mjs";
import { applyEdits, editDiff, inspectEdit } from "./operations.mjs";
import { composition, validateProject } from "./project.mjs";
export { applyEdits, editDiff, inspectEdit, composition, validateProject };
export { manageCache } from "./cache.mjs";
export { renderEdit } from "./incremental.mjs";

export { planEdits, reviewEdits } from "./planning.mjs";

export function transcriptPage(project, baseRevision, offset = 0, limit = 50) {
  const { revision, wordCount } = inspectEdit(project);
  if (revision !== baseRevision)
    throw Object.assign(new Error("Project changed. Inspect it again before reading."), { code: "STALE_REVISION" });
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > wordCount ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new RangeError("Expected a valid transcript offset and a limit of 1 to 100.");
  const words = project.words.slice(offset, offset + limit).map(({ word, start, end }, i) => ({
    index: offset + i, word, start, end,
  }));
  return { revision, wordCount, words, nextOffset: offset + words.length < wordCount ? offset + words.length : null };
}

export { auditComposition, auditMedia } from "./audit.mjs";
export { storyboardFrames, createStoryboard } from "./storyboard.mjs";
export { editHistory, commitEdit, checkoutEdit } from "./history.mjs";
export { editIdentity } from "./identity.mjs";
export { analyzeEdit, channelProvider, rttmProvider } from "./analysis.mjs";
export { searchEdit } from "./search.mjs";
export { suggestEdits } from "./suggestions.mjs";
export { reframeEdit } from "./reframe.mjs";

export { exportOtio, importOtio } from "./otio.mjs";

export { migrateEdit } from "./migrate.mjs";

export { ingestEdit, transcribeRecording } from "./ingest.mjs";

export { diagnoseEditor } from "./doctor.mjs";

export { createExcerptSelector, excerptRequests } from "./excerpts.mjs";
export { formatProgramTimecode, parseProgramTimecode } from "./timecode.mjs";
export { locateProgramFrame } from "./program-position.mjs";

// Return only frame coordinates to remote callers, never scene contents.
export function inspectRollEdit(project, cutAfter, deltaFrames = 0) {
  validateProject(project);
  const index = project.scenes.findIndex(scene => scene.id === cutAfter);
  const { scenes, outgoing, incoming } = previewRollEdit(project, index, deltaFrames);
  if (deltaFrames !== 0) validateProject({ ...project, scenes });
  return { cutAfter, deltaFrames, outgoing, incoming };
}
