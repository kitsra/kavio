import { formatProgramTimecode, parseProgramTimecode } from "./timecode.mjs";

// A source range may appear repeatedly. Resolve against the ordered cut,
// rounding each occurrence independently, exactly as composition() does.
export function locateProgramFrame(project, target) {
  const { fps, scenes } = project;
  const frame = typeof target === "number" ? target : parseProgramTimecode(target, fps);
  const timecode = formatProgramTimecode(frame, fps);
  if (timecode === undefined) throw new RangeError("Invalid program frame. Enter a frame number or non-drop timecode.");
  let start = 0;
  for (const [sceneIndex, scene] of scenes.entries()) {
    const end = start + Math.round((scene.end - scene.start) * fps);
    if (frame < end) {
      const sourceIndex = scene.sourceIndex ?? 0;
      const offset = project.sources?.[sourceIndex]?.offset ?? 0;
      const sceneFrame = frame - start;
      const sourceFrame = Math.round((scene.start - offset) * fps) + sceneFrame;
      return { frame, timecode, sceneIndex, sceneId:scene.id, sceneFrame, sourceIndex, sourceFrame };
    }
    start = end;
  }
  throw new RangeError("Program frame out of range. Choose 0 through " + (start - 1) + ".");
}
