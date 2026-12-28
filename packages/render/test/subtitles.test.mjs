import test from "node:test";
import assert from "node:assert/strict";
import { importSubtitles, exportSubtitles, SubtitleFormatError } from "../dist/subtitles.js";

const fps = 30;

test("plain SRT, WebVTT, and ASS round-trip Unicode multiline cue timing", () => {
  const cues = [
    { startFrame: 0, endFrame: 45, text: "Héllo 🌍\nمرحبا" },
    { startFrame: 90, endFrame: 150, text: "Second, plain cue" }
  ];
  for (const format of ["srt", "vtt", "ass"]) {
    const exported = exportSubtitles(cues, format, fps);
    assert.deepEqual(exported.warnings, []);
    assert.deepEqual(importSubtitles(exported.text, format, fps).cues, cues, format);
  }
});

test("subtitle imports reject malformed times, markup, unsupported controls, and bounds", () => {
  assert.throws(() => importSubtitles("1\n00:00:00,000 --> 00:00:00,000\nNo", "srt", fps), error => error instanceof SubtitleFormatError && error.code === "SUBTITLE_FRAME_RANGE_INVALID");
  assert.throws(() => importSubtitles("WEBVTT\n\n00:00:00.000 --> 00:00:01.000 align:start\nNo", "vtt", fps), /settings are unsupported/);
  assert.throws(() => importSubtitles("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n<b>No</b>", "vtt", fps), /Markup is unsupported/);
  assert.throws(() => importSubtitles("[Events]\nFormat: Start,End,Text\nDialogue: 0:00:00.00,0:00:01.00,{\\i1}No", "ass", fps), /override formatting/);
  assert.throws(() => importSubtitles("1\n00:00:00,000 --> 999999999999999:00:00,000\nNo", "srt", fps), /frame range/);
  assert.throws(() => importSubtitles("1\n00:00:00,000 --> 00:00:01,000\nNo\u0000", "srt", fps), /control characters/);
  assert.deepEqual(importSubtitles("WEBVTT\n\n00:01.000 --> 00:02.000\nShort clock", "vtt", fps).cues, [{ startFrame: 30, endFrame: 60, text: "Short clock" }]);
  assert.throws(() => importSubtitles("[Events]\nFormat: Start,End,Text\nDialogue: 0:00:00.00,0:00:01.00,Okay\\Nbut \\i1not", "ass", fps), /control codes/);
});

test("subtitle export reports word-timing loss and validates canonical frame cues", () => {
  const result = exportSubtitles([{ startFrame: 0, endFrame: 30, text: "Hello", words: [{ startFrame: 0, endFrame: 30, text: "Hello" }] }], "vtt", fps);
  assert.equal(result.warnings[0]?.code, "WORD_TIMING_DROPPED");
  assert.match(result.text, /^WEBVTT/m);
  assert.throws(() => exportSubtitles([{ startFrame: 2.5, endFrame: 30, text: "No" }], "srt", fps), /integer/);
  assert.throws(() => exportSubtitles([{ startFrame: 0, endFrame: 30, text: "<i>No</i>" }], "srt", fps), /Markup is unsupported/);
  assert.throws(() => exportSubtitles([null], "srt", fps), /cue must be an object/);
  assert.throws(() => exportSubtitles([{ startFrame: 0, endFrame: 3, text: "No" }], "ass", 120), /centiseconds/);
  assert.throws(() => exportSubtitles([{ startFrame: 0, endFrame: 30, text: "One\n\nTwo" }], "srt", fps), /blank lines/);
  assert.throws(() => exportSubtitles([{ startFrame: 0, endFrame: 30, text: "One\rTwo" }], "vtt", fps), /CR or blank lines/);
  assert.throws(() => exportSubtitles([{ startFrame: 0, endFrame: 30, text: "🌍".repeat(2501) }], "srt", fps), /UTF-8 bytes/);
  assert.throws(() => importSubtitles("", "bogus", fps), /srt, vtt, ass/);
});

test("ASS centisecond conversion retains ordinary frame boundaries and diagnoses style loss", () => {
  for (const rate of [24,30,60]) {
    const cues = Array.from({length:rate}, (_,i) => ({startFrame:i,endFrame:i+1,text:"One"}));
    const exported = exportSubtitles(cues,"ass",rate);
    assert.equal(exported.warnings[0].code,"ASS_TIME_ROUNDED");
    assert.deepEqual(importSubtitles(exported.text,"ass",rate).cues,cues);
    assert.equal(importSubtitles("[V4+ Styles]\n"+exported.text,"ass",rate).warnings[0].code,"ASS_STYLES_DROPPED");
  }
  for (const text of ["{override}", "literal\\N"]) {
    assert.throws(()=>exportSubtitles([{startFrame:0,endFrame:30,text}],"ass",30),/braces or backslashes/);
  }
});
