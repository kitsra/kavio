// Inlined by reviewHtml. All times use the same source clock as the trim handles.
const kit = motionKit(),
  stage = $("stage");
stage.style.aspectRatio = state.width + "/" + state.height;
stage.style.width = "min(100%, " + (56 * state.width) / state.height + "vh)";
let layerIndex = 0,
  selectedLayerIndexes = new Set(),
  lastTick = -1,
  cues = [],
  canvasGesture = null,
  curveGesture = null,
  motionClipboard = { layer: null, key: null };
const transcriptIndex = state.captions === false ? null : indexWords(state.words ?? []);
const selectedLayer = () => scene().motion?.[layerIndex];
function layerSelection(index = layerIndex) {
  const list = scene().motion ?? [];
  const item = list[index];
  if (!item) return [];
  if (item.group) return list.map((candidate, candidateIndex) => candidate.group === item.group ? candidateIndex : -1).filter(candidateIndex => candidateIndex >= 0);
  return selectedLayerIndexes.has(index) ? [...selectedLayerIndexes].filter(candidateIndex => list[candidateIndex]) : [index];
}
function selectionLocked(indexes = layerSelection()) {
  return indexes.some(index => scene().motion?.[index]?.locked);
}
function selectMotionLayer(index, event) {
  const list = scene().motion ?? [];
  if (!list[index]) return;
  const toggle = Boolean(event?.ctrlKey || event?.metaKey);
  if (toggle && !list[index].group) {
    if (selectedLayerIndexes.has(index) && selectedLayerIndexes.size > 1) selectedLayerIndexes.delete(index);
    else selectedLayerIndexes.add(index);
  } else {
    selectedLayerIndexes = new Set(list[index].group
      ? list.map((item, itemIndex) => item.group === list[index].group ? itemIndex : -1).filter(itemIndex => itemIndex >= 0)
      : [index]);
  }
  layerIndex = index;
  renderMotion();
}
function nextMotionGroupId() {
  const ids = new Set((scene().motion ?? []).map(item => item.group).filter(Boolean));
  let number = 1;
  while (ids.has(`group-${number}`)) number += 1;
  return `group-${number}`;
}
function button(parent, label, action) {
  const b = document.createElement("button");
  b.textContent = label;
  b.onclick = action;
  $(parent).append(b);
  return b;
}
function changeLayer(change, { allowLocked = false, allowEmpty = false } = {}) {
  if ((!selectedLayer() && !allowEmpty) || (selectedLayer()?.locked && !allowLocked)) return;
  remember();
  change(selectedLayer(), scene().motion);
  renderMotion();
}
for (const [kind, preset] of Object.entries(kit.presets)) {
  button("presets", "+ " + preset.label, () => {
    changeLayer(() => {
      const list = (scene().motion ??= []);
      const created = kit.make(kind, scene(), state.fps);
      if (kind === "lower" && state.brand) created.color = state.brand.lowerColor;
      layerIndex = list.push(created) - 1;
    }, { allowEmpty: true });
    stage.scrollIntoView({ block: "nearest" });
  });
}
const limits = {
  x: [-500, 500],
  y: [-500, 500],
  scale: [0.01, 10],
  rotation: [-3600, 3600],
  opacity: [0, 1],
};
for (const field of [...kit.properties, "easing"]) {
  const label = document.createElement("label");
  label.textContent =
    { x: "X %", y: "Y %", rotation: "Angle °", scale: "Scale", opacity: "Opacity", easing: "Ease" }[field] +
    " ";
  const input = document.createElement(field === "easing" ? "select" : "input");
  input.id = "pose-" + field;
  if (field === "easing")
    for (const [label, value] of [["Linear", "linear"], ["Hold", "hold"], ["Out cubic", "outCubic"], ["In-out cubic", "inOutCubic"], ["Cubic Bezier", "custom"]]) input.add(new Option(label, value));
  else {
    input.type = "number";
    [input.min, input.max] = limits[field];
    input.step = "any";
    input.required = true;
  }
  input.onfocus = () => video.pause();
  label.append(input);
  $("pose").append(label);
}
const defaultCurve = [0.25, 0.1, 0.25, 1];
function curveKey() {
  const item = selectedLayer();
  const key = exactKeyframe(item);
  if (!item || !key) return null;
  const index = item.keys.indexOf(key);
  return index < 0 || index === item.keys.length - 1 ? null : { item, key };
}
function curvePoints() {
  const current = curveKey();
  return current ? kit.parseCubicBezier(current.key.easing) : null;
}
function curveY(value) {
  return Math.max(0, Math.min(100, ((3 - value) / 5) * 100));
}
function curvePoint(x, y) {
  return `${(x * 200).toFixed(3)},${curveY(y).toFixed(3)}`;
}
function curvePath(points) {
  const easing = kit.formatCubicBezier(points);
  const path = [];
  for (let index = 0; index <= 40; index += 1) {
    const x = index / 40;
    path.push(`${index ? "L" : "M"}${curvePoint(x, kit.easingProgress(easing, x))}`);
  }
  return path.join(" ");
}
function curveElement(name, attributes) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}
function setCurveFields(points) {
  for (const [id, value] of [["curveX1", points[0]], ["curveY1", points[1]], ["curveX2", points[2]], ["curveY2", points[3]]]) $(id).value = Number(value.toFixed(5));
}
function updateCurveGraph(points) {
  const graph = $("curveGraph");
  const endpointY = [curveY(0), curveY(1)];
  for (const index of [0, 1]) {
    const handle = graph.querySelector(`[data-curve-handle="${index}"]`);
    const connector = graph.querySelector(`[data-curve-connector="${index}"]`);
    const x = points[index * 2] * 200;
    const y = curveY(points[index * 2 + 1]);
    handle?.setAttribute("cx", x);
    handle?.setAttribute("cy", y);
    connector?.setAttribute("x2", x);
    connector?.setAttribute("y2", y);
    connector?.setAttribute("y1", endpointY[index]);
  }
  graph.querySelector(".curve-path")?.setAttribute("d", curvePath(points));
}
function renderCurveEditor() {
  const current = curveKey();
  const points = curvePoints();
  const editable = Boolean(current && !current.item.locked && points);
  $("curveEditor").hidden = !current || !points;
  if (!current || !points) return;
  setCurveFields(points);
  for (const id of ["curveX1", "curveY1", "curveX2", "curveY2"]) $(id).disabled = !editable;
  $("curveStatus").textContent = editable ? "Curve controls affect the selected keyframe segment." : "Unlock this layer to edit its curve.";
  const graph = $("curveGraph");
  graph.replaceChildren();
  for (let step = 0; step <= 4; step += 1) {
    const position = step * 50;
    graph.append(curveElement("line", { x1: position, y1: 0, x2: position, y2: 100, class: "curve-grid" }));
    graph.append(curveElement("line", { x1: 0, y1: step * 25, x2: 200, y2: step * 25, class: "curve-grid" }));
  }
  graph.append(curveElement("line", { x1: 0, y1: curveY(0), x2: points[0] * 200, y2: curveY(points[1]), class: "curve-handle-line", "data-curve-connector": 0 }));
  graph.append(curveElement("line", { x1: 200, y1: curveY(1), x2: points[2] * 200, y2: curveY(points[3]), class: "curve-handle-line", "data-curve-connector": 1 }));
  graph.append(curveElement("path", { d: curvePath(points), class: "curve-path" }));
  for (const [index, x, y] of [[0, points[0], points[1]], [1, points[2], points[3]]]) {
    const handle = curveElement("circle", { cx: x * 200, cy: curveY(y), r: 4.5, class: "curve-handle", "data-curve-handle": index });
    handle.onpointerdown = beginCurveGesture;
    handle.onpointermove = moveCurveGesture;
    handle.onpointerup = endCurveGesture;
    handle.onpointercancel = endCurveGesture;
    graph.append(handle);
  }
}
function readCurveFields() {
  return ["curveX1", "curveY1", "curveX2", "curveY2"].map((id) => $(id).valueAsNumber);
}
function applyCurve(points, rememberChange = true) {
  const current = curveKey();
  const easing = kit.formatCubicBezier(points);
  if (!current || current.item.locked || !easing) {
    $("curveStatus").textContent = "Use finite X values from 0 to 1 and Y values from -2 to 3.";
    return false;
  }
  if (rememberChange) remember();
  current.key.easing = easing;
  $("pose-easing").value = "custom";
  paintMotion(true);
  if (curveGesture === null) renderCurveEditor();
  else {
    setCurveFields(points);
    updateCurveGraph(points);
  }
  return true;
}
function curvePointer(event) {
  const graph = $("curveGraph");
  const matrix = graph.getScreenCTM();
  if (!matrix) return null;
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  return Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null;
}
function beginCurveGesture(event) {
  const current = curveKey();
  if (!current || current.item.locked || event.button !== 0 || curveGesture) return;
  const target = event.currentTarget;
  const index = Number(target.dataset.curveHandle);
  const point = curvePointer(event);
  if (!Number.isInteger(index) || !point) return;
  event.preventDefault();
  target.setPointerCapture(event.pointerId);
  curveGesture = {
    target, pointerId: event.pointerId, index, remembered: false,
    offsetX: point.x - target.cx.baseVal.value, offsetY: point.y - target.cy.baseVal.value
  };
}
function moveCurveGesture(event) {
  const gesture = curveGesture;
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  const points = curvePoints();
  const point = curvePointer(event);
  if (!points || !point) return;
  const x = clamp((point.x - gesture.offsetX) / 200, 0, 1);
  const y = clamp(3 - (point.y - gesture.offsetY) / 20, -2, 3);
  const i = gesture.index * 2;
  if (Math.abs(points[i] - x) < 1e-6 && Math.abs(points[i+1] - y) < 1e-6) return;
  points[i] = x;
  points[i+1] = y;
  if (!gesture.remembered) {
    remember();
    gesture.remembered = true;
  }
  applyCurve(points, false);
}
function endCurveGesture(event) {
  const gesture = curveGesture;
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  if (gesture.target.hasPointerCapture(event.pointerId)) gesture.target.releasePointerCapture(event.pointerId);
  curveGesture = null;
  if (gesture.remembered) renderMotion();
}
for (const id of ["curveX1", "curveY1", "curveX2", "curveY2"]) {
  $(id).onchange = () => applyCurve(readCurveFields());
  $(id).onfocus = () => video.pause();
}
function tickOf(item) {
  return (
    Math.round((now() - scene().start) * state.fps) - Math.round((item.start - scene().start) * state.fps)
  );
}
function replacePoseKey(item, frame, pose) {
  item.keys = [...item.keys.filter((key) => key.frame !== frame), { ...pose, frame }].sort(
    (left, right) => left.frame - right.frame
  );
}
function exactKeyframe(item, frame = item ? tickOf(item) : 0) {
  return item?.keys.find((key) => key.frame === frame) ?? null;
}
function setMotionMessage(message) {
  $("tick").textContent = message;
}
function layerPastePlan() {
  const copied = motionClipboard.layer;
  if (!copied) return { ok: false, reason: "Copy a layer before pasting." };
  if ((scene().motion?.length ?? 0) >= 32) return { ok: false, reason: "A scene can contain at most 32 motion layers." };
  if (selectedLayer()?.locked) return { ok: false, reason: "Unlock the selected layer before pasting." };
  const start = scene().start + copied.startOffset;
  const end = scene().start + copied.endOffset;
  const frame = 1 / state.fps;
  if (start < scene().start - 0.000000001 || end > scene().end + 0.000000001 || end - start < frame) {
    return { ok: false, reason: "Copied layer does not fit this scene; paste was refused." };
  }
  const layer = structuredClone(copied.layer);
  delete layer.locked;
  layer.start = start;
  layer.end = end;
  return { ok: true, layer };
}
function copyMotionLayer() {
  const item = selectedLayer();
  if (!item) return;
  motionClipboard.layer = {
    layer: structuredClone(item),
    startOffset: item.start - scene().start,
    endOffset: item.end - scene().start
  };
  setMotionMessage("Layer copied. Paste rebases its source-clock range to the active scene.");
  renderMotion();
}
function pasteMotionLayer() {
  const plan = layerPastePlan();
  if (!plan.ok) {
    setMotionMessage(plan.reason);
    return;
  }
  remember();
  const list = (scene().motion ??= []);
  const insertAt = selectedLayer() ? layerIndex + 1 : list.length;
  list.splice(insertAt, 0, plan.layer);
  layerIndex = insertAt;
  renderMotion();
}
function copyMotionKeyframe() {
  const item = selectedLayer();
  const key = exactKeyframe(item);
  if (!key) {
    setMotionMessage("Move to an exact keyframe before copying it.");
    return;
  }
  motionClipboard.key = structuredClone(key);
  setMotionMessage("Keyframe copied. Paste targets the exact current output frame.");
  renderMotion();
}
function pasteMotionKeyframe() {
  const item = selectedLayer();
  if (!item || item.locked || !motionClipboard.key || !canvasEditable()) {
    setMotionMessage(item?.locked ? "Unlock the layer before pasting a keyframe." : "Select an editable layer at a valid frame.");
    return;
  }
  const frame = tickOf(item);
  remember();
  replacePoseKey(item, frame, { ...motionClipboard.key, frame });
  renderMotion();
}
function canvasEditable() {
  const item = selectedLayer();
  const frame = item && Math.round((now() - scene().start) * state.fps);
  return Boolean(
    item &&
      !item.locked &&
      !item.hidden &&
      frame >= 0 &&
      frame < Math.round((scene().end - scene().start) * state.fps) &&
      tickOf(item) >= 0 &&
      now() < item.end
  );
}
function motionKeyTime(item, frame) {
  const origin = Math.round((item.start - scene().start) * state.fps);
  return scene().start + (origin + frame) / state.fps;
}
function retimeBounds(item) {
  if (!item) return null;
  const sceneFrames = Math.round((scene().end - scene().start) * state.fps);
  const origin = Math.round((item.start - scene().start) * state.fps);
  const first = Math.max(0, origin);
  const end = Math.min(Math.round((item.end - scene().start) * state.fps), sceneFrames) - 1;
  return end < first ? null : { min: first - origin, max: end - origin };
}
function clearCanvasGuides() {
  for (const guide of $("overlay").querySelectorAll(".canvas-guide")) guide.remove();
}
function showCanvasGuides(x, y) {
  clearCanvasGuides();
  if (x !== null) {
    const guide = document.createElement("div");
    guide.className = "canvas-guide vertical";
    guide.style.left = x + "%";
    $("overlay").append(guide);
  }
  if (y !== null) {
    const guide = document.createElement("div");
    guide.className = "canvas-guide horizontal";
    guide.style.top = y + "%";
    $("overlay").append(guide);
  }
}
// Capture transformed geometry once. A moving layer must never become its own
// snap target, and scrolling or rounding must not accumulate between events.
function canvasSnapAxis(axis, box, indexes, entries, pose) {
  const horizontal = axis === "x";
  const start = horizontal ? "left" : "top", end = horizontal ? "right" : "bottom";
  const extent = horizontal ? box.width : box.height;
  const percent = coordinate => 100 * (coordinate - box[start]) / extent;
  const centers = [0, 50, 100], edges = [0, 50, 100];
  let low = Infinity, high = -Infinity;
  for (const [index, item] of scene().motion.entries()) {
    const rect = $("overlay").children[index].getBoundingClientRect();
    if (!rect.width || !rect.height || item.hidden) continue;
    const a = percent(rect[start]), b = percent(rect[end]);
    if (indexes.includes(index)) {
      low = Math.min(low, a);
      high = Math.max(high, b);
    } else {
      edges.push(a, b);
      centers.push((a + b) / 2);
    }
  }
  const min = Math.max(...entries.map(entry => limits[axis][0] - entry.pose[axis]));
  const max = Math.min(...entries.map(entry => limits[axis][1] - entry.pose[axis]));
  const candidates = [];
  for (const target of centers) candidates.push({target, delta: target - pose[axis]});
  for (const target of edges) {
    candidates.push({target, delta: target - low}, {target, delta: target - high});
  }
  return {min, max, candidates: candidates.filter(({delta}) => delta >= min && delta <= max)};
}

function snapCanvasDelta(axis, delta, bypass) {
  let nearest = null, distance = Infinity;
  if (!bypass) {
    for (const candidate of axis.candidates) {
      const error = Math.abs(candidate.delta - delta);
      if (error <= 1.25 && error < distance) {
        nearest = candidate;
        distance = error;
      }
    }
  }
  return nearest ?? {target: null, delta: clamp(delta, axis.min, axis.max)};
}
function beginCanvasGesture(event, index) {
  if (event.button !== 0) return;
  const handle = event.target instanceof Element ? event.target.closest(".motion-handle")?.dataset.motionHandle : undefined;
  if (index !== layerIndex || event.ctrlKey || event.metaKey) {
    selectMotionLayer(index, event);
    return;
  }
  const indexes = layerSelection(index);
  if (selectionLocked(indexes) || !canvasEditable()) return;
  const node = $("overlay").children[index];
  const item = selectedLayer();
  if (!(node instanceof HTMLElement) || !item) return;
  const box = stage.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const entries = indexes.map((itemIndex) => {
    const candidate = scene().motion[itemIndex];
    return { item: candidate, frame: tickOf(candidate), pose: kit.sample(candidate, tickOf(candidate)) };
  });
  if (entries.some(entry => entry.frame < 0 || now() >= entry.item.end || entry.item.hidden)) return;
  const pose = entries.find(entry => entry.item === item)?.pose;
  if (!pose) return;
  event.preventDefault();
  node.setPointerCapture(event.pointerId);
  canvasGesture = {
    mode: handle === "resize" || handle === "rotate" ? handle : "move",
    pointerId: event.pointerId,
    node,
    item,
    frame: tickOf(item),
    pose,
    entries,
    box,
    startX: event.clientX,
    startY: event.clientY,
    remembered: false,
    snapX: handle ? null : canvasSnapAxis("x", box, indexes, entries, pose),
    snapY: handle ? null : canvasSnapAxis("y", box, indexes, entries, pose),
    pivot: indexes.length > 1 ? {
      x: entries.reduce((sum, entry) => sum + entry.pose.x, 0) / entries.length,
      y: entries.reduce((sum, entry) => sum + entry.pose.y, 0) / entries.length
    } : null
  };
}

// A single factor keeps all relative distances intact when any member hits a limit.
function groupResizeFactor(gesture, event) {
  const { box, pivot, entries } = gesture;
  const px = box.left + pivot.x * box.width / 100;
  const py = box.top + pivot.y * box.height / 100;
  const start = Math.hypot(gesture.startX - px, gesture.startY - py);
  const distance = Math.hypot(event.clientX - px, event.clientY - py);
  const factor = 1 + (distance - start) / Math.max(8, start);
  let minimum = 0, maximum = Infinity;
  for (const { pose } of entries) {
    minimum = Math.max(minimum, limits.scale[0] / pose.scale);
    maximum = Math.min(maximum, limits.scale[1] / pose.scale);
    for (const axis of ["x", "y"]) {
      const delta = pose[axis] - pivot[axis];
      if (delta === 0) continue;
      const edge = limits[axis][delta > 0 ? 1 : 0];
      maximum = Math.min(maximum, (edge - pivot[axis]) / delta);
    }
  }
  return clamp(factor, minimum, maximum);
}

function rotatedGroup(gesture, event) {
  const { box, entries, pivot } = gesture;
  const px = box.left + pivot.x * box.width / 100;
  const py = box.top + pivot.y * box.height / 100;
  const start = Math.atan2(gesture.startY - py, gesture.startX - px);
  const end = Math.atan2(event.clientY - py, event.clientX - px);
  const turn = end - start;
  let degrees = Math.atan2(Math.sin(turn), Math.cos(turn)) * 180 / Math.PI;
  if (event.shiftKey) degrees = Math.round(degrees / 15) * 15;
  const radians = degrees * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  const poses = [];
  for (const { pose } of entries) {
    // Rotate in stage pixels. Percent coordinates distort radii on non-square canvases.
    const dx = (pose.x - pivot.x) * box.width / 100;
    const dy = (pose.y - pivot.y) * box.height / 100;
    const x = pivot.x + 100 * (dx * cos - dy * sin) / box.width;
    const y = pivot.y + 100 * (dx * sin + dy * cos) / box.height;
    const rotation = pose.rotation + degrees;
    if (x < limits.x[0] || x > limits.x[1] || y < limits.y[0] || y > limits.y[1]
      || rotation < limits.rotation[0] || rotation > limits.rotation[1]) return null;
    poses.push({ ...pose, x, y, rotation });
  }
  return poses;
}

function moveCanvasGesture(event) {
  const gesture = canvasGesture;
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  const { item, pose, box, entries } = gesture;
  const dx = event.clientX - gesture.startX;
  const dy = event.clientY - gesture.startY;
  const next = { ...pose };
  let groupPoses;
  let guideX = null,
    guideY = null;
  if (gesture.mode === "move") {
    const x = snapCanvasDelta(gesture.snapX, 100 * dx / box.width, event.altKey);
    const y = snapCanvasDelta(gesture.snapY, 100 * dy / box.height, event.altKey);
    next.x = pose.x + x.delta;
    next.y = pose.y + y.delta;
    guideX = x.target;
    guideY = y.target;
  } else if (gesture.mode === "resize" && entries.length > 1) {
    gesture.resizeFactor = groupResizeFactor(gesture, event);
    next.scale = pose.scale * gesture.resizeFactor;
  } else if (gesture.mode === "resize") {
    const layout = kit.layout(item, state.width, state.height);
    const base = Math.max(layout.size.width * (box.width / state.width), layout.size.height * (box.height / state.height));
    next.scale = clamp(pose.scale * (1 + (dx + dy) / (2 * Math.max(1, base))), limits.scale[0], limits.scale[1]);
  } else {
    if (entries.length > 1) {
      groupPoses = rotatedGroup(gesture, event);
      if (!groupPoses) return;
      Object.assign(next, groupPoses[entries.findIndex(entry => entry.item === item)]);
    } else {
      const centerX = box.left + (pose.x / 100) * box.width;
      const centerY = box.top + (pose.y / 100) * box.height;
      const startAngle = Math.atan2(gesture.startY - centerY, gesture.startX - centerX);
      const currentAngle = Math.atan2(event.clientY - centerY, event.clientX - centerX);
      next.rotation = clamp(pose.rotation + ((currentAngle - startAngle) * 180) / Math.PI, limits.rotation[0], limits.rotation[1]);
      if (event.shiftKey) next.rotation = Math.round(next.rotation / 15) * 15;
    }
  }
  if (!gesture.remembered && kit.properties.some((field) => Math.abs(next[field] - pose[field]) > 0.00001)) {
    remember();
    gesture.remembered = true;
  }
  if (!gesture.remembered) return;
  if (entries.length === 1) replacePoseKey(item, gesture.frame, next);
  else if (groupPoses) {
    entries.forEach((entry, i) => replacePoseKey(entry.item, entry.frame, groupPoses[i]));
  } else if (gesture.mode === "resize") {
    const { pivot, resizeFactor } = gesture;
    for (const entry of entries) {
      replacePoseKey(entry.item, entry.frame, {
        ...entry.pose,
        x: clamp(pivot.x + (entry.pose.x - pivot.x) * resizeFactor, ...limits.x),
        y: clamp(pivot.y + (entry.pose.y - pivot.y) * resizeFactor, ...limits.y),
        scale: clamp(entry.pose.scale * resizeFactor, ...limits.scale)
      });
    }
  } else {
    const moveX = next.x - pose.x, moveY = next.y - pose.y;
    for (const entry of entries) {
      replacePoseKey(entry.item, entry.frame, {
        ...entry.pose,
        x: clamp(entry.pose.x + moveX, limits.x[0], limits.x[1]),
        y: clamp(entry.pose.y + moveY, limits.y[0], limits.y[1])
      });
    }
  }
  showCanvasGuides(guideX, guideY);
  paintMotion(true);
}
function endCanvasGesture(event) {
  const gesture = canvasGesture;
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  if (gesture.node.hasPointerCapture(event.pointerId)) gesture.node.releasePointerCapture(event.pointerId);
  canvasGesture = null;
  clearCanvasGuides();
  if (gesture.remembered) renderMotion();
}
function nudgeCanvasLayer(event) {
  if (event.defaultPrevented || editableTarget(event.target) || event.ctrlKey || event.metaKey || event.altKey || !canvasEditable()) return;
  const delta = event.shiftKey ? 5 : 1;
  let x = 0,
    y = 0;
  if (event.key === "ArrowLeft") x = -delta;
  else if (event.key === "ArrowRight") x = delta;
  else if (event.key === "ArrowUp") y = -delta;
  else if (event.key === "ArrowDown") y = delta;
  else return;
  event.preventDefault();
  const item = selectedLayer(), frame = tickOf(item), pose = kit.sample(item, frame);
  const next = { ...pose, x: clamp(pose.x + x, limits.x[0], limits.x[1]), y: clamp(pose.y + y, limits.y[0], limits.y[1]) };
  remember();
  replacePoseKey(item, frame, next);
  renderMotion();
}
document.addEventListener("keydown", nudgeCanvasLayer);
function paintMotion(force = false) {
  const frame = Math.round((now() - scene().start) * state.fps);
  if (!force && frame === lastTick) return;
  lastTick = frame;
  const ratio = stage.clientWidth / state.width;
  const captions = $("liveCaptions");
  captions.style.fontSize = captionLayout(state).fontSize * ratio + "px";
  captions.style.color = state.brand?.captionColor ?? "#ffffff";
  captions.style.fontFamily = state.brand?.fontFamily ?? "sans-serif";
  const cue = cues.find((c) => frame >= c.startFrame && frame < c.endFrame);
  captions.replaceChildren(
    ...(cue?.words ?? []).map((w, i) => {
      const span = document.createElement("span");
      span.textContent = transcriptSeparator(cue.words[i-1]?.text, w.text) + w.text;
      if (frame >= w.startFrame && frame < w.endFrame) span.style.color = state.brand?.highlightColor ?? "#ffda55";
      return span;
    })
  );
  for (const [i, item] of (scene().motion ?? []).entries()) {
    const node = $("overlay").children[i],
      tick = tickOf(item);
    const visible =
      !item.hidden &&
      frame >= 0 &&
      frame < Math.round((scene().end - scene().start) * state.fps) &&
      tick >= 0 &&
      frame < Math.round((item.end - scene().start) * state.fps);
    node.style.display = visible ? "grid" : "none";
    if (!visible) continue;
    const pose = kit.sample(item, tick),
      { size, fontSize } = kit.layout(item, state.width, state.height);
    Object.assign(node.style, {
      width: size.width * ratio + "px",
      height: size.height * ratio + "px",
      fontSize: fontSize * ratio + "px",
      left: pose.x + "%",
      top: pose.y + "%",
      opacity: pose.opacity,
      transform: "translate(-50%,-50%) rotate(" + pose.rotation + "deg) scale(" + pose.scale + ")",
    });
  }
  const item = selectedLayer();
  if (!item) return;
  const tick = tickOf(item),
    pose = kit.sample(item, tick);
  $("tick").textContent = "Layer frame " + tick;
  $("key").disabled =
    item.locked ||
    tick < 0 ||
    frame >= Math.round((item.end - scene().start) * state.fps) ||
    frame < 0 ||
    frame >= Math.round((scene().end - scene().start) * state.fps);
  $("layerIn").disabled = item.locked || now() < scene().start || now() >= Math.min(scene().end, item.end) - 0.5 / state.fps;
  $("layerOut").disabled =
    item.locked || now() > scene().end || now() <= Math.max(scene().start, item.start) + 0.5 / state.fps;
  $("unkey").disabled = item.locked || item.keys.length === 1 || !item.keys.some((k) => k.frame === tick);
  const exact = exactKeyframe(item, tick);
  const bounds = retimeBounds(item);
  const retime = $("retimeKeyFrame");
  retime.min = String(bounds?.min ?? 0);
  retime.max = String(bounds?.max ?? 0);
  if (document.activeElement !== retime) retime.value = exact ? String(tick) : "";
  retime.disabled = !canvasEditable() || !exact || !bounds;
  $("retimeKey").disabled = retime.disabled;
  const indexes = layerSelection(), list = scene().motion ?? [];
  const alignable = canAlign(indexes);
  for (const id of Object.keys(alignments)) $(id).disabled = !alignable;
  const distribute = alignable && indexes.length >= 3 && !indexes.some(index => list[index].group);
  $("distributeX").disabled = !distribute;
  $("distributeY").disabled = !distribute;
  $("copyKey").disabled = item.locked || exactKeyframe(item, tick) === null;
  $("pasteKey").disabled = item.locked || motionClipboard.key === null || !canvasEditable();
  for (const field of kit.properties) $("pose-" + field).value = Number(pose[field].toFixed(5));
  $("pose-easing").value = kit.parseCubicBezier(pose.easing) ? "custom" : pose.easing;
}
function renderMotion() {
  cues = transcriptIndex ? captionCues(transcriptIndex, [scene()], state.fps, captionLayout(state)) : [];
  const list = scene().motion ?? [],
    duration = scene().end - scene().start;
  layerIndex = clamp(layerIndex, 0, Math.max(0, list.length - 1));
  if (!selectedLayerIndexes.size || !selectedLayerIndexes.has(layerIndex)) selectedLayerIndexes = new Set([layerIndex]);
  for (const parent of ["overlay", "tracks", "keys"]) $(parent).replaceChildren();
  for (const b of $("presets").children) if (b.id !== "pasteLayer") b.disabled = list.length >= 32;
  const pastePlan = layerPastePlan();
  $("pasteLayer").disabled = !pastePlan.ok;
  $("pasteLayer").title = pastePlan.ok ? "Paste copied layer into this scene." : pastePlan.reason;
  for (const [i, item] of list.entries()) {
    const b = button(
      "tracks",
      i + 1 + " · " + kit.presets[item.kind].label + (item.hidden ? " (hidden)" : "") + (item.locked ? " (locked)" : ""),
      (event) => selectMotionLayer(i, event)
    );
    b.setAttribute("aria-pressed", String(selectedLayerIndexes.has(i)));
    const percent = (t) => clamp((100 * (t - scene().start)) / duration, 0, 100);
    const span = document.createElement("i");
    span.style.left = percent(item.start) + "%";
    span.style.width = percent(item.end) - percent(item.start) + "%";
    b.append(span);
    const bounds = retimeBounds(item);
    for (const key of item.keys) {
      if (!bounds || key.frame < bounds.min || key.frame > bounds.max) continue;
      const time = motionKeyTime(item, key.frame);
      const mark = document.createElement("b");
      mark.style.left = percent(time) + "%";
      b.append(mark);
      if (i === layerIndex)
        button("keys", "Frame " + key.frame, () => {
          video.pause();
          seek(time);
          paintMotion(true);
        });
    }
    const node = document.createElement("div");
    node.className = "motion-layer" + (selectedLayerIndexes.has(i) ? " selected" : "") + (item.locked ? " locked" : "");
    node.dataset.motionLayer = String(i);
    if (kit.presets[item.kind].text) {
      node.textContent = item.text || "Title";
      node.style.color = item.color;
      if (item.kind === "lower") {
        node.style.background = state.brand?.lowerBackground ?? "#102327";
        node.style.fontFamily = state.brand?.fontFamily ?? "sans-serif";
      }
    } else node.style.background = item.color;
    if (i === layerIndex && !layerSelection(i).some(index => list[index].hidden || list[index].locked)) {
      for (const [kind, label] of [["resize", "Resize layer"], ["rotate", "Rotate layer"]]) {
        const handle = document.createElement("span");
        handle.className = "motion-handle " + kind;
        handle.dataset.motionHandle = kind;
        handle.setAttribute("role", "presentation");
        if (kind === "rotate" && layerSelection(i).length > 1) handle.style.left = "-8px";
        handle.setAttribute("aria-label", layerSelection(i).length > 1 ? label.replace("layer", "group") : label);
        node.append(handle);
      }
    }
    node.onpointerdown = (event) => beginCanvasGesture(event, i);
    node.onpointermove = moveCanvasGesture;
    node.onpointerup = endCanvasGesture;
    node.onpointercancel = endCanvasGesture;
    $("overlay").append(node);
  }
  const item = selectedLayer();
  $("inspector").hidden = !item;
  if (item) {
    const locked = item.locked === true;
    $("copy").hidden = !kit.presets[item.kind].text;
    $("copy").value = item.text;
    $("copy").disabled = locked;
    $("tint").value = item.color;
    $("tint").disabled = locked;
    $("hideLayer").textContent = item.hidden ? "Show" : "Hide";
    $("hideLayer").disabled = locked;
    $("lockLayer").textContent = locked ? "Unlock" : "Lock";
    $("duplicateLayer").disabled = locked || list.length >= 32;
    $("copyLayer").disabled = false;
    $("raise").disabled = locked || layerIndex === list.length - 1 || list[layerIndex + 1]?.locked === true;
    $("lowerLayer").disabled = locked || layerIndex === 0 || list[layerIndex - 1]?.locked === true;
    $("deleteLayer").disabled = locked;
    const indexes = layerSelection();
    const groupable = indexes.length > 1 && !selectionLocked(indexes) && indexes.some(index => !list[index].group);
    $("groupLayers").disabled = !groupable;
    $("ungroupLayers").disabled = !item.group || selectionLocked(indexes);
  }
  paintMotion(true);
  renderCurveEditor();
}
$("layerIn").onclick = () => changeLayer((item) => (item.start = now()));
$("layerOut").onclick = () => changeLayer((item) => (item.end = now()));
$("copy").onchange = () => changeLayer((item) => (item.text = $("copy").value));
$("tint").onchange = () => changeLayer((item) => (item.color = $("tint").value));
$("hideLayer").onclick = () => changeLayer((item) => (item.hidden = !item.hidden));
$("lockLayer").onclick = () => changeLayer((item) => (item.locked = !item.locked), { allowLocked: true });
$("duplicateLayer").onclick = () =>
  changeLayer((item, list) => {
    const duplicate = structuredClone(item);
    delete duplicate.locked;
    delete duplicate.group;
    list.splice(layerIndex + 1, 0, duplicate);
    layerIndex += 1;
  });
$("copyLayer").onclick = copyMotionLayer;
$("pasteLayer").onclick = pasteMotionLayer;
$("deleteLayer").onclick = () => changeLayer((_, list) => list.splice(layerIndex, 1));
for (const [id, delta] of [
  ["raise", 1],
  ["lowerLayer", -1],
])
  $(id).onclick = () =>
    changeLayer((item, list) => {
      if (list[layerIndex + delta]?.locked) return;
      list.splice(layerIndex, 1);
      layerIndex += delta;
      list.splice(layerIndex, 0, item);
    });
$("groupLayers").onclick = () => {
  const indexes = layerSelection();
  if (indexes.length < 2 || selectionLocked(indexes)) return;
  const id = nextMotionGroupId();
  remember();
  for (const index of indexes) scene().motion[index].group = id;
  selectedLayerIndexes = new Set(indexes);
  renderMotion();
};
$("ungroupLayers").onclick = () => {
  const indexes = layerSelection();
  if (!selectedLayer()?.group || selectionLocked(indexes)) return;
  remember();
  for (const index of indexes) delete scene().motion[index].group;
  selectedLayerIndexes = new Set(indexes);
  renderMotion();
};
const alignments = {
  alignLeft: ["x", 0], alignCenterX: ["x", 0.5], alignRight: ["x", 1],
  alignTop: ["y", 0], alignCenterY: ["y", 0.5], alignBottom: ["y", 1]
};

function canAlign(indexes) {
  const list = scene().motion ?? [];
  return indexes.length > 0 && !selectionLocked(indexes) && indexes.every(index => {
    const item = list[index];
    return item && !item.hidden && tickOf(item) >= 0 && now() < item.end;
  });
}

function alignSelection(axis, fraction) {
  const indexes = layerSelection();
  if (!canAlign(indexes)) return;
  const stageBox = stage.getBoundingClientRect();
  const boxes = indexes.map(index => $("overlay").children[index].getBoundingClientRect());
  const horizontal = axis === "x";
  const extent = horizontal ? stageBox.width : stageBox.height;
  if (!extent || boxes.some(box => !box.width || !box.height)) return;
  const start = horizontal ? "left" : "top";
  const end = horizontal ? "right" : "bottom";
  const low = Math.min(...boxes.map(box => box[start]));
  const high = Math.max(...boxes.map(box => box[end]));
  const delta = stageBox[start] + extent * fraction - (low + fraction * (high - low));
  if (Math.abs(delta) < 0.01) return;

  // Validate the entire move before creating history or changing a key.
  const candidates = indexes.map(index => {
    const item = scene().motion[index], frame = tickOf(item);
    const pose = kit.sample(item, frame);
    return { item, frame, pose: { ...pose, [axis]: pose[axis] + 100 * delta / extent } };
  });
  const [min, max] = limits[axis];
  if (candidates.some(({pose}) => pose[axis] < min || pose[axis] > max)) {
    setMotionMessage("Alignment would move a member outside its position limits.");
    return;
  }
  remember();
  for (const { item, frame, pose } of candidates) replacePoseKey(item, frame, pose);
  renderMotion();
}
for (const [id, [axis, fraction]] of Object.entries(alignments)) {
  $(id).onclick = () => alignSelection(axis, fraction);
}
function distributeSelection(axis) {
  const indexes = layerSelection(), list = scene().motion ?? [];
  if (!canAlign(indexes) || indexes.length < 3 || indexes.some(index => list[index].group)) return;
  const horizontal = axis === "x";
  const extent = stage.getBoundingClientRect()[horizontal ? "width" : "height"];
  const start = horizontal ? "left" : "top", end = horizontal ? "right" : "bottom";
  const units = indexes.map(index => ({
    index, box: $("overlay").children[index].getBoundingClientRect()
  })).sort((a, b) => a.box[start] - b.box[start]);
  if (!extent || units.some(({box}) => !box.width || !box.height)) return;
  const occupied = units.reduce((sum, {box}) => sum + (box[end] - box[start]), 0);
  const gap = (units.at(-1).box[end] - units[0].box[start] - occupied) / (units.length - 1);
  // Fixed endpoints must keep their original tracks, including interpolated poses.
  let cursor = units[0].box[end] + gap;
  const candidates = [];
  for (const {index, box} of units.slice(1, -1)) {
    const delta = cursor - box[start];
    cursor += box[end] - box[start] + gap;
    if (Math.abs(delta) < 0.02) continue;
    const item = list[index], frame = tickOf(item), pose = kit.sample(item, frame);
    const value = pose[axis] + 100 * delta / extent;
    if (!Number.isFinite(value) || value < limits[axis][0] || value > limits[axis][1]) {
      setMotionMessage("Distribution would move a member outside its position limits.");
      return;
    }
    candidates.push({item, frame, pose: {...pose, [axis]: value}});
  }
  if (!candidates.length) return;
  remember();
  for (const {item, frame, pose} of candidates) replacePoseKey(item, frame, pose);
  renderMotion();
}
$("distributeX").onclick = () => distributeSelection("x");
$("distributeY").onclick = () => distributeSelection("y");
$("key").onclick = () => {
  if (selectedLayer()?.locked) return;
  const selectedEasing = $("pose-easing").value;
  const easing = selectedEasing === "custom" ? kit.formatCubicBezier(curvePoints() ?? defaultCurve) : selectedEasing;
  const pose = { frame: tickOf(selectedLayer()), easing };
  for (const field of kit.properties) {
    const input = $("pose-" + field);
    if (!input.reportValidity()) return;
    pose[field] = input.valueAsNumber;
  }
  changeLayer(
    (item) =>
      (item.keys = [...item.keys.filter((k) => k.frame !== pose.frame), pose].sort(
        (a, b) => a.frame - b.frame
      ))
  );
};
$("unkey").onclick = () =>
  changeLayer((item) => (item.keys = item.keys.filter((k) => k.frame !== tickOf(item))));
$("retimeKeyFrame").onfocus = () => video.pause();
$("retimeKey").onclick = () => {
  const item = selectedLayer();
  const from = item ? tickOf(item) : -1;
  const key = exactKeyframe(item, from);
  const destination = $("retimeKeyFrame").valueAsNumber;
  const bounds = retimeBounds(item);
  if (!item || !canvasEditable() || !key || !bounds) {
    setMotionMessage(item?.locked ? "Unlock the visible layer before moving a keyframe." : "Move to an exact visible keyframe before retiming it.");
    return;
  }
  if (!Number.isInteger(destination) || destination < bounds.min || destination > bounds.max) {
    setMotionMessage(`Enter a whole visible local frame from ${bounds.min} to ${bounds.max}.`);
    return;
  }
  if (destination === from) {
    setMotionMessage("That keyframe is already at this local frame.");
    return;
  }
  if (item.keys.some((candidate) => candidate !== key && candidate.frame === destination)) {
    setMotionMessage("A keyframe already exists at that local frame.");
    return;
  }
  remember();
  key.frame = destination;
  item.keys.sort((left, right) => left.frame - right.frame);
  seek(motionKeyTime(item, destination));
  renderMotion();
};
$("copyKey").onclick = copyMotionKeyframe;
$("pasteKey").onclick = pasteMotionKeyframe;
new ResizeObserver(() => paintMotion(true)).observe(stage);
