/** Format a safe nonnegative frame count as exact non-drop program timecode. */
export function formatProgramTimecode(frame, fps) {
  if (!Number.isSafeInteger(frame) || frame < 0 || !Number.isInteger(fps) || fps < 1 || fps > 120) return undefined;
  const perSecond = fps;
  const perMinute = perSecond * 60;
  const perHour = perMinute * 60;
  const hours = Math.floor(frame / perHour);
  const remaining = frame % perHour;
  const minutes = Math.floor(remaining / perMinute);
  const seconds = Math.floor((remaining % perMinute) / perSecond);
  const frames = remaining % perSecond;
  const hourWidth = Math.max(2, String(hours).length);
  const frameWidth = Math.max(2, String(fps - 1).length);
  return `${String(hours).padStart(hourWidth, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}:${String(frames).padStart(frameWidth, "0")}`;
}

/** Parse exact non-drop program timecode or a decimal frame index. */
export function parseProgramTimecode(text, fps) {
  if (typeof text !== "string" || text.length > 64 || !Number.isInteger(fps) || fps < 1 || fps > 120) return undefined;
  const value = text.trim();
  if (/^\d+$/.test(value)) {
    const frame = Number(value);
    return Number.isSafeInteger(frame) ? frame : undefined;
  }
  const frameWidth = Math.max(2, String(fps - 1).length);
  const match = new RegExp(`^(\\d{2,}):(\\d{2}):(\\d{2}):(\\d{${frameWidth}})$`).exec(value);
  if (match === null) return undefined;
  const [hours, minutes, seconds, frames] = match.slice(1).map(Number);
  if (![hours, minutes, seconds, frames].every(Number.isSafeInteger) || minutes > 59 || seconds > 59 || frames >= fps) return undefined;
  const frame = ((hours * 3600 + minutes * 60 + seconds) * fps) + frames;
  return Number.isSafeInteger(frame) ? frame : undefined;
}
