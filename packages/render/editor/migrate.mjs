import { validateProject } from "./project.mjs";

/** Preserve the source clock and scene IDs. A changed snapshot requires a new revision. */
export function migrateEdit(input) {
  validateProject(input);
  const project = structuredClone(input);
  if (project.version === 2) return project;
  const {source,audio,duration} = project;
  delete project.source;
  delete project.audio;
  project.version = 2;
  project.sources = [{source,audio,duration,offset:0}];
  for (const scene of project.scenes) scene.sourceIndex = 0;
  validateProject(project);
  return project;
}
