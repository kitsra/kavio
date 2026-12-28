import test from "node:test";
import assert from "node:assert/strict";
import {inspectEdit, planEdits} from "@kitsra/kavio-render/editor";
import {editReviewFrames} from "@kitsra/kavio-render/editor/review-frames";

const project = {
  version: 2, width: 320, height: 180, fps: 10, duration: 12, captions: true,
  sources: [
    {source: "camera-a.mp4", offset: 0, duration: 6, audio: true},
    {source: "camera-b.mp4", offset: 6, duration: 6, audio: true}
  ],
  words: [{word: "again", start: 0.9, end: 1.1}, {word: "join", start: 2.2, end: 2.4}],
  scenes: [
    {id: "a", sourceIndex: 0, start: 0, end: 2},
    {id: "b", sourceIndex: 0, start: 2, end: 4},
    {id: "c", sourceIndex: 1, start: 6, end: 8},
    // The same recording appears again; source-clock word decisions must be
    // reviewed at every output occurrence rather than only the first one.
    {id: "again", sourceIndex: 0, start: 0, end: 2}
  ]
};

function plan(input, operations) {
  return planEdits(input, {baseRevision: inspectEdit(input).revision, operations});
}

function assertFrameResult(result, total) {
  assert.equal(new Set(result.frames).size, result.frames.length);
  assert.deepEqual(result.frames, [...result.frames].sort((a, b) => a - b));
  assert.ok(result.frames.every(frame => Number.isSafeInteger(frame) && frame >= 0 && frame < total));
}

test("review frames select both changed join pictures, active motion and repeated word occurrences", () => {
  const rolled = plan(project, [{op: "roll_edit", id: "a", deltaFrames: 1}]);
  const aroundRoll = editReviewFrames(project, rolled.project, rolled.summary);
  assertFrameResult(aroundRoll, rolled.summary.frames);
  assert.ok(aroundRoll.frames.includes(20), "outgoing last picture at a trimmed join");
  assert.ok(aroundRoll.frames.includes(21), "incoming first picture at a trimmed join");

  const motion = plan(project, [{op: "add_lower_third", id: "a", frame: 4, durationFrames: 3, text: "Review me"}]);
  const activeMotion = editReviewFrames(project, motion.project, motion.summary);
  assertFrameResult(activeMotion, motion.summary.frames);
  assert.deepEqual([4, 5, 6].map(frame => activeMotion.frames.includes(frame)), [true, true, true]);

  const corrected = plan(project, [{op: "correct_word", index: 0, word: "corrected"}]);
  const wordFrames = editReviewFrames(project, corrected.project, corrected.summary);
  assertFrameResult(wordFrames, corrected.summary.frames);
  // captionCues maps this word to [9, 10] in both A and
  // the repeated A occurrence beginning at output frame 60.
  for (const frame of [9, 10, 69, 70]) assert.ok(wordFrames.frames.includes(frame), `word frame ${frame}`);
});

test("review frames cover removed/reordered edges, audio-only revisions, no-op plans and limits without mutation", () => {
  const removedFirst = plan(project, [{op: "remove_scene", id: "a"}]);
  const first = editReviewFrames(project, removedFirst.project, removedFirst.summary);
  assertFrameResult(first, removedFirst.summary.frames);
  assert.ok(first.frames.includes(0), "first surviving picture reviews a leading deletion");

  const moved = plan(project, [{op: "move_scene", id: "again", toIndex: 0}]);
  const reordered = editReviewFrames(project, moved.project, moved.summary);
  assertFrameResult(reordered, moved.summary.frames);
  assert.ok([19, 20].every(frame => reordered.frames.includes(frame)), "both sides of a reordered join are candidates");

  const audio = plan(project, [{op: "set_audio_clips", clips: [
    {id: "music", sourceIndex: 0, offsetFrames: 0, startFrame: 25, durationFrames: 5, volume: 0.5}
  ]}]);
  const audioOnly = editReviewFrames(project, audio.project, audio.summary);
  assert.deepEqual(audioOnly, {frames: [25, 27, 29], totalCandidates: 3, truncated: false});

  const noOp = plan(project, [
    {op: "set_scene_audio", id: "a", controls: {audioGain: 0.5}},
    {op: "set_scene_audio", id: "a", controls: {audioGain: null}}
  ]);
  assert.deepEqual(editReviewFrames(project, noOp.project, noOp.summary), {frames: [], totalCandidates: 0, truncated: false});

  const original = structuredClone(project);
  const limited = editReviewFrames(project, moved.project, moved.summary, 1);
  assertFrameResult(limited, moved.summary.frames);
  assert.equal(limited.frames.length, 1);
  assert.equal(limited.truncated, limited.totalCandidates > 1);
  assert.deepEqual(project, original, "selection never mutates the source project");
  for (const invalid of [0, 121, 1.5])
    assert.throws(() => editReviewFrames(project, moved.project, moved.summary, invalid), RangeError);
});

test("the public review budget preserves complete cut pairs on a long sequence", () => {
  const long = { ...project, scenes: Array.from({ length: 18 }, (_, i) =>
    ({ ...project.scenes[0], id: "take-" + i })) };
  const ops = long.scenes.map(({ id }) => ({ op: "trim_scene", id, start: 0.1, end: 1.9 }));
  const { summary } = plan(long, ops);
  assert.equal(summary.review.truncated, true);
  assert.equal(summary.review.frames.length, 24);
  assert.ok(summary.review.totalCandidates > 24);
  const cuts = new Set(summary.scenes.slice(1).map(scene => scene.startFrame));
  for (let i = 0; i < 24; i += 2) {
    const [left, right] = summary.review.frames.slice(i, i + 2);
    assert.ok(cuts.has(right));
    assert.equal(left + 1, right);
  }
  assert.deepEqual(plan(long, ops).summary.review, summary.review);
});
