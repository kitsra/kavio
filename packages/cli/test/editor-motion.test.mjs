import test from "node:test";
import assert from "node:assert/strict";
import { motionKit, motionLayers } from "../editor/motion.mjs";
import { composition, validateProject } from "../editor/project.mjs";
import { evaluateKeyframes } from "../../core/dist/index.js";
import { renderEdit } from "../editor/incremental.mjs";
const kit = motionKit();
function fixture() {
  const p = {
    version: 1,
    width: 960,
    height: 540,
    fps: 30,
    duration: 3,
    source: "clip.mp4",
    audio: false,
    scenes: [{ id: "s", start: 0, end: 3 }],
    words: [],
  };
  const s = p.scenes[0];
  s.motion = Object.keys(kit.presets).map((kind) => kit.make(kind, s, p.fps));
  return p;
}
test("every motion preset compiles and clipped curved keys preserve the original frame values", () => {
  const p = fixture(),
    s = p.scenes[0];
  s.start = 4 / 30;
  s.end = 11 / 30;
  validateProject(p);
  const doc = composition(p, "/tmp/clip.mp4");
  assert.equal(doc.layers.length, 6);
  assert.equal(doc.composition.durationFrames, 7);
  for (const [i, item] of s.motion.entries()) {
    const l = doc.layers.find((l) => l.id === "motion-0-" + i);
    for (let f = 0; f < 7; f++) {
      const pose = kit.sample(item, f + 4);
      for (const prop of kit.properties) {
        const ref = pose[prop] * (prop === "x" ? 9.6 : prop === "y" ? 5.4 : 1);
        assert.ok(Math.abs(evaluateKeyframes(l.keyframes[prop], f, 0) - ref) < 1e-8);
      }
    }
  }
});
test("hidden and out-of-range layers are omitted, timed layers respect scene offsets", () => {
  const p = fixture(),
    s = p.scenes[0];
  s.motion[0].hidden = true;
  s.motion[1].start = 1;
  s.motion[2].end = 0.5;
  s.motion[3].hidden = true;
  s.start = 0.5;
  const [layer, ...rest] = motionLayers(s, p, 90, 3);
  assert.equal(layer.startFrame, 105);
  assert.equal(layer.durationFrames, 60);
  assert.deepEqual(
    rest.map((l) => l.type),
    ["text"]
  );
});
test("invalid keyframes and encoder names fail before any file access", async () => {
  const p = fixture(),
    keys = p.scenes[0].motion[0].keys;
  keys.push({ ...keys.at(-1) });
  assert.throws(() => validateProject(p), /keyframe/);
  await assert.rejects(
    renderEdit(fixture(), "missing", "missing", "missing", false, true, "bogus"),
    /encoder/
  );
});
