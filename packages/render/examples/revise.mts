import { inspectEdit, planEdits, validateProject, type EditRequest } from "@kitsra/kavio-render/editor";

// Structural preview only. Call commitEdit with the current generation after review.
export function preview(input: unknown) {
  validateProject(input);
  const { revision, scenes } = inspectEdit(input);
  const first = scenes[0];
  if (!first || first.end - first.start < 0.2 + 1 / input.fps)
    throw new Error("Choose a clip with more than 200 ms plus one frame.");
  const request: EditRequest = {
    baseRevision: revision,
    operations: [{ op: "trim_scene", id: first.id, start: first.start + 0.2, end: first.end }],
  };
  return planEdits(input, request).summary;
}
