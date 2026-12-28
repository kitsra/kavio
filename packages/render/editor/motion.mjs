// Embedded verbatim in local review pages so preview and export share the same
// presets, units and interpolation. Keep this factory free of module imports.
export function motionKit() {
  const properties = ["x", "y", "scale", "rotation", "opacity"];
  const namedEasings = new Set(["linear", "hold", "outCubic", "inOutCubic"]);
  const cubicBezierPattern = /^cubic-bezier\(\s*(-?(?:\d+|\d*\.\d+))\s*,\s*(-?(?:\d+|\d*\.\d+))\s*,\s*(-?(?:\d+|\d*\.\d+))\s*,\s*(-?(?:\d+|\d*\.\d+))\s*\)$/i;
  const presets = {
    title: { label: "Title", text: "Title", color: "#ffffff", x: 50, y: 45, w: 88, h: 17 },
    lower: { label: "Lower third", text: "Name · Role", color: "#a1f2cf", x: 32, y: 73, w: 54, h: 12 },
    bar: { label: "Accent bar", text: "", color: "#9cebc1", x: 50, y: 58, w: 56, h: 1.5 },
    panel: { label: "Panel", text: "", color: "#15282e", x: 50, y: 45, w: 92, h: 22 },
  };
  function make(kind, scene, fps) {
    const preset = presets[kind];
    const end = Math.max(0, Math.round((scene.end - scene.start) * fps) - 1);
    const entrance = Math.min(end, Math.max(1, Math.round(0.45 * fps)));
    const pose = { x: preset.x, y: preset.y, scale: 1, rotation: 0, opacity: 1, easing: "outCubic" };
    const first = { ...pose, frame: 0, opacity: 0 };
    if (kind === "lower") first.x -= 10;
    if (kind === "title") first.y += 9;
    if (kind === "bar") first.scale = 0.04;
    if (kind === "panel") first.scale = 0.92;
    return {
      kind,
      text: preset.text,
      color: preset.color,
      start: scene.start,
      end: scene.end,
      keys: entrance ? [first, { ...pose, frame: entrance }] : [{ ...pose, frame: 0 }],
    };
  }
  function validate(items) {
    if (!Array.isArray(items) || items.length > 32)
      throw new Error("Expected up to 32 motion layers per scene.");
    for (const item of items) {
      if (
        !item ||
        (item.hidden !== undefined && typeof item.hidden !== "boolean") ||
        (item.locked !== undefined && typeof item.locked !== "boolean") ||
        (item.group !== undefined && (typeof item.group !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(item.group))) ||
        !Object.hasOwn(presets, item.kind) ||
        typeof item.text !== "string" ||
        item.text.length > 200 ||
        !/^#[0-9a-f]{6}$/i.test(item.color) ||
        !Number.isFinite(item.start) ||
        !Number.isFinite(item.end) ||
        item.start < 0 ||
        item.end <= item.start ||
        !Array.isArray(item.keys) ||
        !item.keys.length ||
        item.keys.length > 10000
      )
        throw new Error("Invalid motion layer.");
      let previous = -1;
      for (const key of item.keys) {
        if (
          !key ||
          !Number.isSafeInteger(key.frame) ||
          key.frame <= previous ||
          !properties.every((p) => Number.isFinite(key[p])) ||
          key.opacity < 0 ||
          key.opacity > 1 ||
          Math.abs(key.rotation) > 3600 ||
          key.scale < 0.01 ||
          key.scale > 10 ||
          Math.abs(key.x) > 500 ||
          Math.abs(key.y) > 500 ||
          !validEasing(key.easing)
        )
          throw new Error("Invalid motion keyframe.");
        previous = key.frame;
      }
    }
  }
  function parseCubicBezier(value) {
    if (typeof value !== "string") return null;
    const match = cubicBezierPattern.exec(value);
    if (!match) return null;
    const points = match.slice(1).map(Number);
    if (!points.every(Number.isFinite) || points[0] < 0 || points[0] > 1 || points[2] < 0 || points[2] > 1 || points[1] < -2 || points[1] > 3 || points[3] < -2 || points[3] > 3)
      return null;
    return points;
  }
  function formatCubicBezier(points) {
    if (!Array.isArray(points) || points.length !== 4 || !points.every(Number.isFinite)) return null;
    const [x1, y1, x2, y2] = points;
    if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1 || y1 < -2 || y1 > 3 || y2 < -2 || y2 > 3) return null;
    const number = (value) => String(Number(value.toFixed(5)));
    return `cubic-bezier(${number(x1)},${number(y1)},${number(x2)},${number(y2)})`;
  }
  function validEasing(value) {
    return namedEasings.has(value) || parseCubicBezier(value) !== null;
  }
  function cubicCoordinate(parameter, point1, point2) {
    const inverse = 1 - parameter;
    return 3 * inverse * inverse * parameter * point1 + 3 * inverse * parameter * parameter * point2 + parameter * parameter * parameter;
  }
  function cubicProgress(points, progress) {
    let lower = 0, upper = 1, parameter = Math.min(1, Math.max(0, progress));
    for (let index = 0; index < 24; index += 1) {
      const x = cubicCoordinate(parameter, points[0], points[2]);
      if (Math.abs(x - progress) < 1e-7) break;
      if (x < progress) lower = parameter;
      else upper = parameter;
      parameter = (lower + upper) / 2;
    }
    return cubicCoordinate(parameter, points[1], points[3]);
  }
  function easingProgress(easing, progress) {
    const t = Math.min(1, Math.max(0, progress));
    if (easing === "linear") return t;
    // sample() returns the incoming key on its exact frame. Returning zero for
    // every earlier frame therefore makes this an outgoing discrete hold.
    if (easing === "hold") return t === 1 ? 1 : 0;
    if (easing === "outCubic") return 1 - (1 - t) ** 3;
    if (easing === "inOutCubic") return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
    const points = parseCubicBezier(easing);
    if (!points) throw new Error("Invalid motion easing.");
    return cubicProgress(points, t);
  }
  function sample(item, frame) {
    const keys = item.keys;
    let i = 0,
      high = keys.length;
    while (i < high) {
      const mid = (i + high) >>> 1;
      if (keys[mid].frame < frame) i = mid + 1;
      else high = mid;
    }
    if (i === 0 || i === keys.length) return { ...keys[i === 0 ? 0 : keys.length - 1], frame };
    const a = keys[i - 1],
      b = keys[i];
    if (frame === b.frame) return { ...b };
    const t = (frame - a.frame) / (b.frame - a.frame);
    const f = easingProgress(a.easing, t);
    const pose = { frame, easing: a.easing };
    for (const p of properties) pose[p] = a[p] + (b[p] - a[p]) * f;
    return pose;
  }
  function layout(item, width, height) {
    const { w, h } = presets[item.kind];
    const size = {
      width: Math.max(1, Math.round((width * w) / 100)),
      height: Math.max(1, Math.round((height * h) / 100)),
    };
    const fontSize = Math.max(
      1,
      Math.round(
        Math.min(size.height * 0.54, (size.width * 0.9) / Math.max(1, Array.from(item.text).length * 0.62))
      )
    );
    return { size, fontSize };
  }
  return { make, validate, sample, properties, presets, layout, parseCubicBezier, formatCubicBezier, easingProgress };
}

const kit = motionKit();
export function motionLayerId(sceneOrdinal, itemIndex) {
  return "motion-" + sceneOrdinal + "-" + itemIndex;
}

export function motionFrameRange(scene, item, fps) {
  const origin = Math.round((item.start - scene.start) * fps);
  const first = Math.max(0, origin);
  const end = Math.min(
    Math.round((item.end - scene.start) * fps),
    Math.round((scene.end - scene.start) * fps)
  );
  return { origin, first, end };
}

export function motionLayers(scene, project, startFrame, ordinal) {
  const { fps, width, height } = project;
  const layers = [];
  for (const [i, item] of (scene.motion ?? []).entries()) {
    if (item.hidden) continue;
    const { origin, first, end } = motionFrameRange(scene, item, fps);
    if (end <= first) continue;
    const from = first - origin,
      to = end - 1 - origin;
    const frames = new Set([from, to]);
    for (const key of item.keys) if (key.frame >= from && key.frame <= to) frames.add(key.frame);
    // For a trim through a curved segment, sample the partial curve exactly at output ticks.
    for (let n = 1; n < item.keys.length; n++) {
      const a = item.keys[n - 1],
        b = item.keys[n];
      // Holds are exactly representable in shared keyframes, including when a
      // layer is trimmed through one, so unlike curves they need no expansion.
      if (a.easing !== "linear" && a.easing !== "hold" && (a.frame < from || b.frame > to)) {
        for (let f = Math.max(from, a.frame); f <= Math.min(to, b.frame); f++) frames.add(f);
      }
    }
    const keys = [...frames].sort((a, b) => a - b).map((f) => kit.sample(item, f));
    const keyframes = Object.fromEntries(
      kit.properties.map((p) => [
        p,
        keys.map((k) => ({
          frame: k.frame - from,
          value: k[p] * (p === "x" ? width / 100 : p === "y" ? height / 100 : 1),
          easing: k.easing,
        })),
      ])
    );
    const { size, fontSize } = kit.layout(item, width, height);
    const id = motionLayerId(ordinal, i);
    const base = {
      id,
      startFrame: startFrame + first,
      durationFrames: end - first,
      anchor: "center",
      size,
      keyframes,
      z: 2 + i * 2,
    };
    if (item.kind === "lower")
      layers.push({ ...base, id: id + "-back", type: "shape", shape: "rect", fill: project.brand?.lowerBackground ?? "#102327" });
    if (item.kind === "title" || item.kind === "lower") {
      layers.push({
        ...base,
        size: { ...size, height: Math.ceil(fontSize * 1.15) },
        z: base.z + 1,
        type: "text",
        text: item.text || "Title",
        style: { fontFamily: item.kind === "lower" ? project.brand?.fontFamily ?? "sans-serif" : "sans-serif", fontSize, color: item.color, align: "center", lineHeight: 1.15 },
      });
    } else layers.push({ ...base, type: "shape", shape: "rect", fill: item.color });
  }
  return layers;
}
