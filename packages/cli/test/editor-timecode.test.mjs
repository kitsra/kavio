import assert from "node:assert/strict";
import test from "node:test";
import { formatProgramTimecode, parseProgramTimecode } from "../../render/editor/timecode.mjs";

test("program timecode formats and parses exact non-drop project frames", () => {
  assert.equal(formatProgramTimecode(0, 30), "00:00:00:00");
  assert.equal(formatProgramTimecode(30 * 60 * 2 + 30 * 4 + 17, 30), "00:02:04:17");
  assert.equal(parseProgramTimecode("00:02:04:17", 30), 30 * 60 * 2 + 30 * 4 + 17);
  assert.equal(parseProgramTimecode("000:00:00:00", 24), 0);
  assert.equal(parseProgramTimecode("00042", 24), 42);
});

test("program timecode supports high FPS widths and safe frame boundaries", () => {
  const high = 120 * (123 * 3600 + 59 * 60 + 58) + 119;
  assert.equal(formatProgramTimecode(high, 120), "123:59:58:119");
  assert.equal(parseProgramTimecode("123:59:58:119", 120), high);
  const maximum = Number.MAX_SAFE_INTEGER;
  const encoded = formatProgramTimecode(maximum, 120);
  assert.equal(parseProgramTimecode(encoded, 120), maximum);
});

test("program timecode rejects drop labels, malformed fields, and unsafe values", () => {
  for (const value of [
    "00;00;00;00", "0:00:00:00", "00:60:00:00", "00:00:60:00", "00:00:00:30",
    "00:00:00:0", "00:00:00:000", "1.5", "-1", "9007199254740992",
    "99999999999999:00:00:00", "00:00:00:1."
  ]) assert.equal(parseProgramTimecode(value, 30), undefined, value);
  assert.equal(formatProgramTimecode(-1, 30), undefined);
  assert.equal(formatProgramTimecode(Number.MAX_SAFE_INTEGER + 1, 30), undefined);
  assert.equal(formatProgramTimecode(0, 29.97), undefined);
  assert.equal(parseProgramTimecode("00:00:00:00", 0), undefined);
});

test("program lookup matches compiled offsets for repeated clips and fractional source marks", async () => {
  const { composition, locateProgramFrame } = await import("@kitsra/kavio-render/editor");
  const project = {
    version:2, width:320, height:180, fps:30, duration:5, words:[],
    sources:[{source:"a.mp4",offset:0,duration:2.01,audio:false},
      {source:"b.mp4",offset:2.01,duration:2.99,audio:false}],
    scenes:[{id:"opening",sourceIndex:1,start:2.032,end:2.11},
      {id:"insert",sourceIndex:0,start:0.19,end:0.28},
      {id:"repeat",sourceIndex:1,start:2.032,end:2.11}]
  };
  const doc = composition(project,["a.mp4","b.mp4"]);
  for (const [index, layer] of doc.layers.entries()) {
    for (let local = 0; local < layer.durationFrames; local++) {
      const frame = layer.startFrame + local;
      const at = locateProgramFrame(project, formatProgramTimecode(frame,project.fps));
      assert.equal(at.sceneId,project.scenes[index].id);
      assert.equal(at.sourceIndex,project.scenes[index].sourceIndex);
      assert.equal(at.sceneFrame,local);
      assert.equal(at.sourceFrame,layer.offsetFrames + local);
    }
  }
  for (const target of [doc.composition.durationFrames, -1, 0.1, "00:00:00;00", null])
    assert.throws(()=>locateProgramFrame(project,target),RangeError);
});
