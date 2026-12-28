// Source-local frame numbers survive reordering, duplication, split and trim.
// Embedded in review.html so scrubbing uses the export interpolation.
export function focusAt(keys, frame) {
  let lo = 0, hi = keys.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (keys[mid].frame <= frame) lo = mid;
    else hi = mid;
  }
  const a = keys[lo], b = keys[lo + 1];
  if (a.wide) return null;
  const t = !b || b.wide || b.cut ? 0 : Math.max(0, (frame - a.frame) / (b.frame - a.frame));
  return t ? { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) } : { x: a.x, y: a.y };
}

export function validateFraming(project, sources) {
  if (project.framing === undefined) return;
  const { framing } = project;
  if (framing?.version !== 1 || !Array.isArray(framing.tracks) || framing.tracks.length !== sources.length)
    throw new Error("Provide one framing track per recording.");
  for (const [i, keys] of framing.tracks.entries()) {
    if (!Array.isArray(keys) || keys[0]?.frame !== 0 || keys.length > 100000)
      throw new Error("Start each framing track at frame zero.");
    let last = -1;
    for (const key of keys) {
      if (!Number.isSafeInteger(key.frame) || key.frame <= last || key.frame >= Math.ceil(sources[i].duration * project.fps) ||
          (key.cut !== undefined && typeof key.cut !== "boolean") ||
          (key.wide !== undefined && key.wide !== true) ||
          (key.wide ? key.x !== undefined || key.y !== undefined :
            ![key.x, key.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)))
        throw new Error("Invalid framing key or source frame.");
      last = key.frame;
    }
  }
}

export function framedLayers(base, keys) {
  if (!keys) return [base];
  const start = base.offsetFrames, end = start + base.durationFrames;
  const layers = [];
  let from = start, points = [];
  function flush(until) {
    const layer = { ...base, id: layers.length ? base.id + "-part-" + layers.length : base.id,
      offsetFrames: from, startFrame: base.startFrame + from - start, durationFrames: until - from };
    if (points.length) {
      if (points.at(-1).frame < layer.durationFrames - 1)
        points.push({ frame: layer.durationFrames - 1, ...focusAt(keys, until - 1) });
      layer.fit = "cover";
      layer.crop = { mode: "subject", keyframes: points };
    }
    layers.push(layer);
    from = until;
    points = [];
  }
  const initial = focusAt(keys, start);
  if (initial) points.push({ frame: 0, ...initial });
  // Bound nested FFmpeg crop expressions and preserve the true interpolated
  // endpoints when a scene starts or ends between tracking samples.
  let lo = 0, hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keys[mid].frame <= start) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < keys.length && keys[i].frame < end; i++) {
    const { frame, x, y, wide, cut } = keys[i];
    if (Boolean(wide) === Boolean(points.length) || points.length >= 24) flush(frame);
    if (!wide) {
      if (cut && points.length && points.at(-1).frame < frame - from - 1)
        points.push({ frame: frame - from - 1, ...focusAt(keys, frame - 1) });
      points.push({ frame: frame - from, x, y });
    }
  }
  flush(end);
  return layers;
}
