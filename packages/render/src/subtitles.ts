import type { KavioCaptionCue } from "@kitsra/kavio-schema";

export type SubtitleFormat = "srt" | "vtt" | "ass";

export interface SubtitleDiagnostic {
  code: "WORD_TIMING_DROPPED" | "ASS_TIME_ROUNDED" | "ASS_STYLES_DROPPED";
  message: string;
}

export interface SubtitleImportResult {
  cues: KavioCaptionCue[];
  warnings: SubtitleDiagnostic[];
}

export interface SubtitleExportResult {
  text: string;
  warnings: SubtitleDiagnostic[];
}

/** Actionable parse or export failure for a deterministic plain-text format. */
export class SubtitleFormatError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly line?: number
  ) {
    super(line === undefined ? message : `Line ${line}: ${message}`);
    this.name = "SubtitleFormatError";
  }
}

const MAX_SOURCE_BYTES = 4 * 1024 * 1024;
const MAX_CUES = 10_000;
const MAX_TEXT_LENGTH = 10_000;
const MAX_FRAME = Number.MAX_SAFE_INTEGER;

export function importSubtitles(source: string, format: SubtitleFormat, fps: number): SubtitleImportResult {
  assertFps(fps);
  assertFormat(format);
  assertSource(source);
  const cues = format === "srt" ? parseSrt(source, fps) : format === "vtt" ? parseVtt(source, fps) : parseAss(source, fps);
  const warnings: SubtitleDiagnostic[] = [];
  if (format === "ass" && /^\s*\[V4\+? Styles\]/im.test(source))
    warnings.push({ code: "ASS_STYLES_DROPPED", message: "Only plain cue text and timing were imported. ASS style definitions were omitted." });
  return { cues, warnings };
}

export function exportSubtitles(cues: readonly KavioCaptionCue[], format: SubtitleFormat, fps: number): SubtitleExportResult {
  assertFps(fps);
  assertFormat(format);
  assertCues(cues);
  const warnings: SubtitleDiagnostic[] = cues.some(cue => cue.words?.length)
    ? [{ code: "WORD_TIMING_DROPPED" as const, message: "SRT, WebVTT, and ASS export preserve cue timing but cannot represent Kavio word timing." }]
    : [];
  const text = format === "srt" ? writeSrt(cues, fps) : format === "vtt" ? writeVtt(cues, fps) : writeAss(cues, fps);
  if (format === "ass" && cues.some(cue => (cue.startFrame * 100) % fps || (cue.endFrame * 100) % fps))
    warnings.push({ code: "ASS_TIME_ROUNDED", message: "ASS timestamps were rounded to centiseconds. They return to the same frames at this FPS." });
  assertSource(text);
  return { text, warnings };
}

function parseSrt(source: string, fps: number): KavioCaptionCue[] {
  const lines = normalizedLines(source);
  const cues: KavioCaptionCue[] = [];
  let index = 0;
  while (index < lines.length) {
    while (lines[index] === "") index += 1;
    if (index >= lines.length) break;
    const firstLine = index;
    if (/^\d+$/.test(lines[index]!)) index += 1;
    const timingLine = lines[index++];
    if (timingLine === undefined) throw fail("SRT_TIMING_REQUIRED", "Expected an SRT timing line.", firstLine + 1);
    const { startFrame, endFrame } = parseTiming(timingLine, fps, "srt", firstLine + 1);
    const text: string[] = [];
    while (index < lines.length && lines[index] !== "") text.push(lines[index++]!);
    cues.push(makeCue(startFrame, endFrame, text.join("\n"), firstLine + 1));
    assertCueCount(cues.length);
  }
  return cues;
}

function parseVtt(source: string, fps: number): KavioCaptionCue[] {
  const lines = normalizedLines(source);
  if (lines[0]?.replace(/^\uFEFF/, "") !== "WEBVTT") throw fail("VTT_HEADER_REQUIRED", "WebVTT must start with WEBVTT.", 1);
  const cues: KavioCaptionCue[] = [];
  let index = 1;
  while (index < lines.length) {
    while (lines[index] === "") index += 1;
    if (index >= lines.length) break;
    const firstLine = index;
    if (/^(NOTE|STYLE|REGION)(?:\s|$)/.test(lines[index]!))
      throw fail("VTT_UNSUPPORTED_BLOCK", "NOTE, STYLE, and REGION blocks are unsupported; import plain cue text only.", firstLine + 1);
    if (!lines[index]!.includes("-->")) index += 1; // cue identifier
    const timingLine = lines[index++];
    if (timingLine === undefined) throw fail("VTT_TIMING_REQUIRED", "Expected a WebVTT timing line.", firstLine + 1);
    const { startFrame, endFrame } = parseTiming(timingLine, fps, "vtt", index);
    const text: string[] = [];
    while (index < lines.length && lines[index] !== "") text.push(lines[index++]!);
    cues.push(makeCue(startFrame, endFrame, text.join("\n"), firstLine + 1));
    assertCueCount(cues.length);
  }
  return cues;
}

function parseAss(source: string, fps: number): KavioCaptionCue[] {
  const lines = normalizedLines(source);
  const events = lines.findIndex(line => line.trim().toLowerCase() === "[events]");
  if (events < 0) throw fail("ASS_EVENTS_REQUIRED", "ASS input requires an [Events] section.");
  let columns: string[] | undefined;
  const cues: KavioCaptionCue[] = [];
  for (let index = events + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (/^\s*\[/.test(line)) break;
    if (!line || /^\s*;/.test(line)) continue;
    if (/^\s*Format\s*:/i.test(line)) {
      columns = line.replace(/^\s*Format\s*:/i, "").split(",").map(column => column.trim().toLowerCase());
      if (!columns.includes("start") || !columns.includes("end") || columns.at(-1) !== "text" || new Set(columns).size !== columns.length)
        throw fail("ASS_FORMAT_UNSUPPORTED", "ASS Events Format needs unique columns, Start and End, with Text last.", index + 1);
      continue;
    }
    if (!/^\s*Dialogue\s*:/i.test(line)) continue;
    if (!columns) throw fail("ASS_FORMAT_REQUIRED", "Place an Events Format line before Dialogue entries.", index + 1);
    const values = splitAssDialogue(line.replace(/^\s*Dialogue\s*:/i, ""), columns.length, index + 1);
    const start = values[columns.indexOf("start")]!;
    const end = values[columns.indexOf("end")]!;
    const text = values[columns.indexOf("text")]!;
    cues.push(makeCue(toFrame(parseAssTime(start, index + 1), fps), toFrame(parseAssTime(end, index + 1), fps), decodeAssText(text, index + 1), index + 1));
    assertCueCount(cues.length);
  }
  return cues;
}

function parseTiming(line: string, fps: number, format: "srt" | "vtt", lineNumber: number): { startFrame: number; endFrame: number } {
  const match = /^(\S+)\s+-->\s+(\S+)(.*)$/.exec(line);
  if (!match) throw fail("SUBTITLE_TIMING_INVALID", "Expected `start --> end` timing.", lineNumber);
  if (match[3]?.trim()) throw fail("SUBTITLE_TIMING_SETTINGS_UNSUPPORTED", `${format.toUpperCase()} cue settings are unsupported; remove positioning or style settings.`, lineNumber);
  const start = parseClock(match[1]!, format, lineNumber);
  const end = parseClock(match[2]!, format, lineNumber);
  const startFrame = toFrame(start, fps), endFrame = toFrame(end, fps);
  if (endFrame <= startFrame) throw fail("SUBTITLE_FRAME_RANGE_INVALID", "Cue duration rounds to zero or is negative at this FPS.", lineNumber);
  return { startFrame, endFrame };
}

function parseClock(value: string, format: "srt" | "vtt", line: number): number {
  const separator = format === "srt" ? "," : ".";
  const expression = format === "vtt"
    ? /^(?:(\d{2,}):)?(\d{2}):(\d{2})\.(\d{3})$/
    : /^(\d{2,}):(\d{2}):(\d{2}),(\d{3})$/;
  const match = expression.exec(value);
  if (!match) throw fail("SUBTITLE_TIME_INVALID", `Expected ${format.toUpperCase()} time ${format === "vtt" ? "MM:SS.mmm or HH:MM:SS.mmm" : "HH:MM:SS,mmm"}.`, line);
  const hours = format === "vtt" ? (match[1] ?? "0") : match[1]!;
  const minutes = format === "vtt" ? match[2]! : match[2]!;
  const seconds = format === "vtt" ? match[3]! : match[3]!;
  const milliseconds = format === "vtt" ? match[4]! : match[4]!;
  if (Number(minutes) > 59 || Number(seconds) > 59) throw fail("SUBTITLE_TIME_INVALID", "Minutes and seconds must be below 60.", line);
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + Number(milliseconds) / 1000;
}

function parseAssTime(value: string, line: number): number {
  const match = /^(\d+):(\d{2}):(\d{2})\.(\d{2})$/.exec(value.trim());
  if (!match || Number(match[2]) > 59 || Number(match[3]) > 59) throw fail("ASS_TIME_INVALID", "Expected ASS time H:MM:SS.cc.", line);
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 100;
}

function splitAssDialogue(value: string, count: number, line: number): string[] {
  const fields: string[] = [];
  let start = 0;
  for (let index = 0; index < count - 1; index += 1) {
    const comma = value.indexOf(",", start);
    if (comma < 0) throw fail("ASS_DIALOGUE_INVALID", "Dialogue has fewer fields than its Events Format.", line);
    fields.push(value.slice(start, comma));
    start = comma + 1;
  }
  fields.push(value.slice(start));
  return fields;
}

function decodeAssText(value: string, line: number): string {
  if (/\{[^}]*\}/.test(value)) throw fail("ASS_FORMATTING_UNSUPPORTED", "ASS override formatting is unsupported; remove {...} control codes.", line);
  if (/\\(?![Nnh])/.test(value)) throw fail("ASS_CONTROL_CODE_UNSUPPORTED", "ASS control codes are unsupported; use plain text and \\N for line breaks.", line);
  return value.replace(/\\N|\\n/g, "\n").replace(/\\h/g, " ");
}

function makeCue(startFrame: number, endFrame: number, text: string, line: number): KavioCaptionCue {
  if (endFrame <= startFrame) throw fail("SUBTITLE_FRAME_RANGE_INVALID", "Cue end must be after start.", line);
  assertText(text, line);
  return { startFrame, endFrame, text };
}

function writeSrt(cues: readonly KavioCaptionCue[], fps: number): string {
  return cues.map((cue, index) => `${index + 1}\n${formatClock(cue.startFrame, fps, ",")} --> ${formatClock(cue.endFrame, fps, ",")}\n${cue.text}`).join("\n\n") + (cues.length ? "\n" : "");
}

function writeVtt(cues: readonly KavioCaptionCue[], fps: number): string {
  const body = cues.map(cue => `${formatClock(cue.startFrame, fps, ".")} --> ${formatClock(cue.endFrame, fps, ".")}\n${cue.text}`).join("\n\n");
  return `WEBVTT\n\n${body}${cues.length ? "\n" : ""}`;
}

function writeAss(cues: readonly KavioCaptionCue[], fps: number): string {
  const rows = cues.map(cue => {
    if (/[{}\\]/.test(cue.text)) throw fail("ASS_CONTROL_CODE_UNSUPPORTED", "ASS text cannot safely include braces or backslashes.");
    assertAssFrame(cue.startFrame, fps);
    assertAssFrame(cue.endFrame, fps);
    return `Dialogue: 0,${formatAssTime(cue.startFrame, fps)},${formatAssTime(cue.endFrame, fps)},Default,,0,0,0,,${cue.text.replace(/\n/g, "\\N")}`;
  });
  return `[Script Info]\nScriptType: v4.00+\n\n[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n${rows.join("\n")}${rows.length ? "\n" : ""}`;
}

function formatClock(frame: number, fps: number, separator: "," | "."): string {
  const milliseconds = Math.round(frame * 1000 / fps);
  if (!Number.isSafeInteger(milliseconds) || Math.round(milliseconds * fps / 1000) !== frame)
    throw fail("SUBTITLE_FRAME_OVERFLOW", "Frame is outside the safe millisecond timestamp range.");
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor(milliseconds / 60_000) % 60;
  const seconds = Math.floor(milliseconds / 1000) % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${separator}${String(milliseconds % 1000).padStart(3, "0")}`;
}

function formatAssTime(frame: number, fps: number): string {
  const centiseconds = Math.round(frame * 100 / fps);
  const hours = Math.floor(centiseconds / 360_000);
  const minutes = Math.floor(centiseconds / 6000) % 60;
  const seconds = Math.floor(centiseconds / 100) % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centiseconds % 100).padStart(2, "0")}`;
}

function normalizedLines(source: string): string[] {
  return source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
}

function toFrame(seconds: number, fps: number): number {
  const frame = Math.round(seconds * fps);
  if (!Number.isSafeInteger(frame) || frame < 0 || frame > MAX_FRAME) throw fail("SUBTITLE_FRAME_OVERFLOW", "Timestamp is outside Kavio's frame range.");
  return frame;
}

function assertFps(fps: number): void {
  if (!Number.isSafeInteger(fps) || fps <= 0 || fps > 240) throw fail("SUBTITLE_FPS_INVALID", "FPS must be a positive integer no greater than 240.");
}

function assertSource(source: string): void {
  if (typeof source !== "string") throw fail("SUBTITLE_SOURCE_INVALID", "Subtitle source must be text.");
  if (utf8Bytes(source) > MAX_SOURCE_BYTES) throw fail("SUBTITLE_SOURCE_TOO_LARGE", "Subtitle source exceeds the 4 MiB UTF-8 limit.");
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(source)) throw fail("SUBTITLE_CONTROL_CHARACTER", "Subtitle source contains unsupported control characters.");
}

function assertCues(cues: readonly KavioCaptionCue[]): void {
  if (!Array.isArray(cues) || cues.length > MAX_CUES) throw fail("SUBTITLE_CUE_LIMIT", `Use at most ${MAX_CUES} caption cues.`);
  for (const cue of cues) {
    if (cue === null || typeof cue !== "object") throw fail("SUBTITLE_CUE_INVALID", "Each cue must be an object.");
    if (!Number.isSafeInteger(cue.startFrame) || !Number.isSafeInteger(cue.endFrame) || cue.startFrame < 0 || cue.endFrame <= cue.startFrame)
      throw fail("SUBTITLE_FRAME_RANGE_INVALID", "Caption cues require non-negative integer startFrame and larger endFrame.");
    assertText(cue.text);
  }
}

function assertText(text: string, line?: number): void {
  if (typeof text !== "string" || !text.length) throw fail("SUBTITLE_TEXT_REQUIRED", "Cue text must be non-empty plain text.", line);
  if (utf8Bytes(text) > MAX_TEXT_LENGTH) throw fail("SUBTITLE_TEXT_TOO_LARGE", `Cue text exceeds ${MAX_TEXT_LENGTH} UTF-8 bytes.`, line);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) throw fail("SUBTITLE_CONTROL_CHARACTER", "Cue text contains unsupported control characters.", line);
  if (/\r|(?:^|\n)\s*(?:\n|$)/.test(text)) throw fail("SUBTITLE_BLANK_LINE_UNSUPPORTED", "Cue text cannot contain CR or blank lines because subtitle blocks would not round-trip.", line);
  if (/<\/?[A-Za-z][^>]*>/.test(text)) throw fail("SUBTITLE_FORMATTING_UNSUPPORTED", "Markup is unsupported; use plain text only.", line);
}

function assertCueCount(count: number): void {
  if (count > MAX_CUES) throw fail("SUBTITLE_CUE_LIMIT", `Use at most ${MAX_CUES} caption cues.`);
}

function assertFormat(format: unknown): asserts format is SubtitleFormat {
  if (format !== "srt" && format !== "vtt" && format !== "ass")
    throw fail("SUBTITLE_FORMAT_UNSUPPORTED", "Use one of: srt, vtt, ass.");
}

function assertAssFrame(frame: number, fps: number): void {
  const centiseconds = Math.round(frame * 100 / fps);
  if (!Number.isSafeInteger(centiseconds) || Math.round(centiseconds * fps / 100) !== frame)
    throw fail("ASS_TIME_PRECISION_UNSUPPORTED", "ASS stores centiseconds. The timestamp would move to another frame at this FPS.");
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function fail(code: string, message: string, line?: number): SubtitleFormatError {
  return new SubtitleFormatError(code, message, line);
}
