import { stat } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { checksum } from "./identity.mjs";
import { alignTranscript } from "./speech.mjs";
import { envelope, probe, roughCut, validateProject } from "./project.mjs";

const format = "kavio-transcript-v1";
async function verifyRecording(path, expected) {
  if (await checksum(path) !== expected)
    throw Object.assign(new Error("Recording differs from its transcript. Check source order or transcribe again."),
      { code: "TRANSCRIPT_MISMATCH" });
}

// Providers return words on the recording clock, just like ingestEdit's callback.
export async function transcribeRecording(source, transcribe) {
  if (typeof transcribe !== "function") throw new TypeError("Provide a transcription callback.");
  const path = resolve(source);
  if (!(await stat(path)).isFile()) throw new Error("Expected a local recording.");
  const sourceSha256 = await checksum(path);
  const { audioOffset, audio } = await probe(path, { allowAudioOnly: true });
  const words = audio ? alignTranscript(await transcribe(path, audioOffset), 0) : [];
  await verifyRecording(path, sourceSha256);
  return { format, sourceSha256, words };
}

function transcriptInput(value) {
  if (Array.isArray(value)) return { words: value };
  if (value?.format !== format || typeof value.sourceSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.sourceSha256) || !Array.isArray(value.words))
    throw Object.assign(new Error("Expected timed words or a valid kavio-transcript-v1 file."), { code: "INVALID_EDIT" });
  return { words: value.words, sourceSha256: value.sourceSha256 };
}

// Return an in-memory project. Its media paths are relative to the intended
// project directory. Only an explicit caller callback may launch transcription.
export async function ingestEdit(paths, {
  projectDir, fps = 30, padding = 0.12, minSilence = 0, captions = true,
  transcripts, noSpeech, transcribe, removeWords = [], restricted = false,
} = {}) {
  if (!Array.isArray(paths) || !paths.length || !paths.every(path => typeof path === "string" && path.length))
    throw new TypeError("Provide local recording paths.");
  if (typeof projectDir !== "string" || !projectDir || typeof captions !== "boolean")
    throw new TypeError("Expected projectDir and a boolean caption setting.");
  if (Number(transcripts !== undefined) + Number(noSpeech === true) + Number(transcribe !== undefined) !== 1 ||
      (transcribe !== undefined && typeof transcribe !== "function"))
    throw new TypeError("Choose supplied transcripts, noSpeech or a transcription callback.");
  if (transcripts !== undefined && (!Array.isArray(transcripts) || transcripts.length !== paths.length))
    throw new Error("Provide one transcript per input, in source order.");
  const inputs = paths.map(path => resolve(path));
  const supplied = transcripts?.map(transcriptInput);
  if (
    !Number.isInteger(fps) ||
    fps < 1 ||
    fps > 120 ||
    !Number.isFinite(padding) ||
    padding < 0 ||
    !Number.isFinite(minSilence) ||
    minSilence < 0
  )
    throw new Error("Invalid fps, padding or silence threshold.");
  const sources = [],
    words = [],
    peaks = [],
    scenes = [];
  let duration = 0;
  for (const [i, path] of inputs.entries()) {
    if (!(await stat(path)).isFile()) throw new Error("Expected local source: " + path);
    const bound = supplied?.[i]?.sourceSha256;
    if (bound) await verifyRecording(path, bound);
    const info = await probe(path, { restricted });
    if (restricted && (duration + info.duration > 7200 || (duration + info.duration) * fps > 216000 ||
        info.width * info.height > 3840 * 2160))
      throw new RangeError("Recording exceeds the ingest budget.");
    const local = supplied ? supplied[i].words : transcribe && info.audio
      ? await transcribe(path, info.audioOffset) : [];
    if (!Array.isArray(local)) throw new Error("Expected a JSON array of timed words.");
    if (restricted && local.length + words.length > 100000) throw new RangeError("Too many words.");
    const source = {
      source: relative(projectDir, path),
      offset: duration,
      duration: info.duration,
      audio: info.audio,
      width: info.width,
      height: info.height,
    };
    sources.push(source);
    for (const word of local) {
      if (
        !Number.isFinite(word.start) ||
        word.start < 0 ||
        !Number.isFinite(word.end) ||
        word.end <= word.start
      )
        throw new Error("Invalid word timing in " + path);
      if (word.start < info.duration)
        words.push({
          ...word,
          start: duration + word.start,
          end: duration + Math.min(info.duration, word.end),
        });
    }
    duration += info.duration;
  }
  const info = sources[0];
  if (!Array.isArray(removeWords) || removeWords.some(n => !Number.isSafeInteger(n) || n < 0 || n >= words.length))
    throw new Error("Invalid word index.");
  // Keep source boundaries intact even if two recordings meet in silence.
  let firstWord = 0;
  for (const [i, item] of sources.entries()) {
    const samples = item.audio ? await envelope(inputs[i], { restricted, duration: item.duration }) : [];
    let limit = firstWord;
    while (limit < words.length && words[limit].start < item.offset + item.duration) limit++;
    const local = words
      .slice(firstWord, limit)
      .map((w) => ({ ...w, start: w.start - item.offset, end: w.end - item.offset }));
    const removed = removeWords.filter((n) => n >= firstWord && n < limit).map((n) => n - firstWord);
    const parts = roughCut(local, item.duration, samples, {
      minSilence,
      padding,
      removeWords: removed,
      fps,
    });
    for (const part of parts)
      scenes.push(
        inputs.length === 1
          ? part
          : {
              id: "s" + i + "-" + part.id,
              sourceIndex: i,
              start: part.start + item.offset,
              end: part.end + item.offset,
            }
      );
    firstWord = limit;
    const endSample = Math.round((item.offset + item.duration) * 50);
    for (let j = 0; peaks.length < endSample; j++) peaks.push(samples[j] ?? 0);
  }
  const waveform = [];
  const stride = Math.max(1, Math.ceil(peaks.length / 6000));
  for (let i = 0; i < peaks.length; i += stride) waveform.push(Math.max(...peaks.slice(i, i + stride)));
  const project = {
    ...(inputs.length === 1
      ? { version: 1, source: info.source, audio: info.audio }
      : { version: 2, sources }),
    duration,
    fps,
    width: info.width + (info.width % 2),
    height: info.height + (info.height % 2),
    captions,
    words,
    scenes,
    waveform,
    removedWordIndexes: removeWords,
  };
  validateProject(project);
  // Detect replacement during probing, waveform decoding or later inputs.
  for (const [i, transcript] of (supplied ?? []).entries())
    if (transcript.sourceSha256) await verifyRecording(inputs[i], transcript.sourceSha256);
  return project;
}
