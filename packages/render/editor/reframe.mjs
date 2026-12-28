import { createHash } from "node:crypto";
import { mkdir, lstat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { release } from "node:os";
import { cached, speakerTurns } from "./analysis.mjs";
import { editIdentity } from "./identity.mjs";
import { inspectEdit } from "./operations.mjs";
import { composition, execute, probe } from "./project.mjs";

const unit = value => Number.isFinite(value) && value >= 0 && value <= 1;
const clamp = (n, low = 0, high = 1) => Math.min(high, Math.max(low, n));
const rounded = n => Math.round(n * 1e6) / 1e6;

function axis(center, visible) {
  if (visible >= 1) return 0.5;
  return clamp((center - visible / 2) / (1 - visible));
}

function faceFocus(face, visibleX, visibleY, previous, blend) {
  if (face.width > visibleX || face.height > visibleY) return null;
  const point = {};
  for (const [name, size, visible] of [["x", face.width, visibleX], ["y", face.height, visibleY]]) {
    const target = axis(face[name] + size / 2, visible);
    if (!previous || visible === 1) point[name] = rounded(target);
    else {
      const smooth = previous[name] + blend * (target - previous[name]);
      // Never let smoothing leave the observed face outside the visible window.
      const min = clamp((face[name] + size - visible) / (1 - visible));
      const max = clamp(face[name] / (1 - visible));
      point[name] = rounded(clamp(smooth, min, max));
    }
  }
  return point;
}

function trackFor({ duration, width, height }, source, analysis, fps, aspect) {
  const { samples = [], zones = [], overrides = [] } = source;
  if (!Array.isArray(zones) || zones.length > 64 || !Array.isArray(samples) || samples.length > 100000 ||
      !Array.isArray(overrides) || overrides.length > 100000) throw new Error("Invalid framing inputs.");
  const visibleX = Math.min(1, aspect * height / width);
  const visibleY = Math.min(1, width / (height * aspect));
  const count = Math.ceil(duration * fps);
  const events = new Map([[0, {}]]);
  function event(time) {
    if (!Number.isFinite(time) || time < 0 || time > duration + 1e-6) throw new Error("Time outside recording.");
    const frame = Math.ceil(time * fps - 1e-7);
    if (!events.has(frame)) events.set(frame, {});
    return events.get(frame);
  }
  for (const cut of analysis?.cuts ?? []) event(cut.time).cut = true;
  for (const turn of speakerTurns(analysis?.speakers?.turns ?? [], duration)) {
    (event(turn.start).starts ??= []).push(turn.speaker);
    (event(turn.end).ends ??= []).push(turn.speaker);
  }
  for (const zone of zones) {
    if (!unit(zone.left) || !unit(zone.right) || zone.left >= zone.right || typeof zone.speaker !== "string" ||
        !zone.speaker.trim()) throw new Error("Invalid speaker zone.");
  }
  let previousEnd = 0;
  for (const override of overrides) {
    if (override.start < previousEnd || !(override.end > override.start) ||
        (override.wide !== true && (!unit(override.x) || !unit(override.y))) ||
        event(override.start) === event(override.end)) throw new Error("Invalid or overlapping manual framing.");
    event(override.start).manual = override;
    event(override.end).reset = true;
    previousEnd = override.end;
  }
  let lastTime = -1;
  for (const sample of samples) {
    if (sample.time <= lastTime || !Array.isArray(sample.faces) || sample.faces.length > 64 || sample.faces.some(f =>
      !unit(f.x) || !unit(f.y) || !(f.width > 0) || !(f.height > 0) || !unit(f.width) || !unit(f.height) ||
      f.x + f.width > 1.000001 || f.y + f.height > 1.000001 ||
      (f.speaker !== undefined && (typeof f.speaker !== "string" || !f.speaker.trim()))))
      throw new Error("Expected time-ordered normalized face rectangles.");
    lastTime = sample.time;
    event(sample.time).sample = sample;
    if (sample.time + 0.5 < duration) event(sample.time + 0.5).expire = true;
  }
  const active = new Map(), keys = [], decisions = [];
  let sample, manual, previous, owner, previousFrame = 0;
  for (const [frame, e] of [...events].sort((a,b) => a[0] - b[0])) {
    if (frame >= count) break;
    if (e.cut) sample = undefined;
    if (e.sample) sample = e.sample;
    if (e.reset) manual = undefined;
    if (e.manual) manual = e.manual;
    for (const id of e.starts ?? []) active.set(id, (active.get(id) ?? 0) + 1);
    for (const id of e.ends ?? []) {
      if (active.get(id) === 1) active.delete(id);
      else active.set(id, active.get(id) - 1);
    }
    const speaker = active.keys().next().value;
    const faces = sample && frame / fps - sample.time < 0.5 - 1e-7 ? sample.faces : [];
    let reason, focus, nextOwner;
    if (manual) {
      reason = "manual";
      if (!manual.wide) focus = { x: axis(manual.x, visibleX), y: axis(manual.y, visibleY) };
    } else if (active.size > 1) reason = "overlap";
    else {
      const selected = speaker === undefined ? faces : faces.filter(face => {
        if (face.speaker !== undefined) return face.speaker === speaker;
        const center = face.x + face.width / 2;
        const matches = zones.filter(z => center >= z.left && center <= z.right);
        return matches.length === 1 && matches[0].speaker === speaker;
      });
      if (selected.length !== 1) reason = selected.length ? "ambiguous" : "missing";
      else {
        nextOwner = speaker ?? selected[0].speaker ?? "";
        const smooth = !e.cut && owner === nextOwner && !e.reset;
        focus = faceFocus(selected[0], visibleX, visibleY, smooth ? previous : null,
          1 - Math.exp(-(frame - previousFrame) / (fps * 0.22)));
        reason = focus ? (speaker === undefined ? "face" : "speaker") : "oversize";
      }
    }
    const cut = Boolean(e.cut || e.manual || e.reset || owner !== nextOwner);
    const key = focus ? { frame, ...focus, ...(cut ? { cut: true } : {}) } : { frame, wide: true };
    const last = keys.at(-1);
    if (!last || !last.wide || !key.wide) {
      // Preserve the last stationary observation before an interpolated move.
      const before = keys.at(-2);
      if (before && !key.wide && !last.cut && !cut && before.x === last.x && last.x === key.x &&
          before.y === last.y && last.y === key.y) keys.pop();
      keys.push(key);
    }
    if (reason !== decisions.at(-1)?.reason || cut) decisions.push({ frame, reason, wide: !focus });
    previous = focus;
    owner = nextOwner;
    previousFrame = frame;
  }
  return { keys, decisions };
}

export async function reframeEdit(project, paths, options = {}) {
  const { width = 720, height = 1280, analysis, vision = false, cache } = options;
  const inputs = structuredClone(options.sources ?? paths.map(() => ({})));
  project = structuredClone(project);
  paths = [...paths];
  const { revision } = inspectEdit(project);
  if (options.baseRevision !== revision || (analysis && analysis.revision !== revision))
    throw Object.assign(new Error("Inspect and analyze the current revision again."), { code: "STALE_REVISION" });
  const { assets } = await editIdentity(project, paths);
  if (![width,height].every(n => Number.isInteger(n) && n > 0 && n <= 8192 && n % 2 === 0) ||
      height <= width || !Array.isArray(inputs) || inputs.length !== assets.length) throw new Error("Expected even portrait dimensions and one input per recording.");
  if (analysis && (analysis.version !== 1 || analysis.recordings.length !== assets.length))
    throw new Error("Invalid analysis.");
  if (vision && (process.platform !== "darwin" || !cache))
    throw new Error("Local Vision requires macOS and a private cache. Supply face samples instead.");
  const tracks = [], decisions = [];
  for (const [i, path] of paths.entries()) {
    const source = inputs[i], info = await probe(path);
    const duration = (project.sources ?? [project])[i].duration;
    const report = analysis?.recordings[i];
    if (Math.abs(info.duration - duration) > 0.05 || (analysis && (report.sourceIndex !== i || report.sha256 !== assets[i].sha256)))
      throw new Error("Media changed. Analyze the recording again.");
    if (vision) {
      if (source.samples) throw new Error("Choose Vision or supplied samples.");
      await mkdir(cache, { recursive: true, mode: 0o700 });
      if (!(await lstat(cache)).isDirectory()) throw new Error("Expected a private cache.");
      const key = createHash("sha256").update("vision-v1-4Hz-" + release() + "-" + assets[i].sha256).digest("hex");
      const detector = fileURLToPath(new URL("./detect-faces.swift", import.meta.url));
      source.samples = (await cached(cache, key, async () =>
        JSON.parse(await execute("/usr/bin/swift", [detector, path, "4"])))).data;
    }
    const result = trackFor({ ...info, duration }, source, report, project.fps, width / height);
    tracks.push(result.keys);
    decisions.push(result.decisions);
  }
  const next = { ...project, width, height, framing: { version: 1, tracks } };
  const inspection = inspectEdit(next);
  options.checkCandidate?.(next);
  composition(next, paths);
  return { project: next, summary: { ...inspection, baseRevision: revision, decisions } };
}
