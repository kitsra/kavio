import type { KavioDocument } from "@kitsra/kavio-schema";
export interface EditWord { word: string; start: number; end: number }
export interface EditMarker { id: string; name: string; color: string; start: number; duration?: number }
export interface EditSceneAudio {
  /** Reversible linear gain for this occurrence of a source recording. */
  audioGain?: number;
  /** Reversible scene-local silence; takes precedence over audioGain. */
  audioMuted?: boolean;
  /** Equal-power stereo pan: -1 left, 0 center, 1 right. */
  audioPan?: number;
  /** Local linear gain keys multiplied with audioGain during this scene. */
  audioEnvelope?: Array<{ frame: number; value: number }>;
}
export interface EditScene extends EditSceneAudio {
  id: string; start: number; end: number; sourceIndex?: number; motion?: unknown[];
}
export interface EditSource { source: string; audio: boolean; duration: number }
export interface EditBrand {
  fontFamily: string; captionScale: number; captionColor: string; highlightColor: string;
  lowerColor: string; lowerBackground: string;
}
export interface EditAudioClip {
  id: string; sourceIndex: number; offsetFrames: number; startFrame: number; durationFrames: number;
  volume?: number; muted?: boolean; pan?: number; fadeInFrames?: number; fadeOutFrames?: number;
}
export type EditProject = {
  audioClips?: EditAudioClip[];
  brand?: EditBrand;
  framing?: { version: 1; tracks: FramingKey[][] };
  width: number; height: number; duration: number; fps: number; captions?: boolean;
  scenes: EditScene[]; words: EditWord[]; markers?: EditMarker[]; waveform?: number[]; removedWordIndexes?: number[];
} & (({ version: 1 } & EditSource) | { version: 2; sources: (EditSource & { offset: number })[] });
export type EditOperation =
  | { op: "set_scene_audio"; id: string; controls: { [K in keyof EditSceneAudio]?: Exclude<EditSceneAudio[K], undefined> | null } }
  | { op: "set_audio_clips"; clips: EditAudioClip[] }
  | { op: "set_brand"; brand: EditBrand | null }
  | { op: "add_lower_third"; id: string; frame: number; durationFrames: number; text: string }
  | { op: "remove_words"; indexes: number[] }
  | { op: "insert_source" | "overwrite_source"; atFrame: number; sourceIndex: number; inFrame: number; durationFrames: number }
  | { op: "extract_range"; atFrame: number; durationFrames: number }
  | { op: "split_scene"; id: string; frame: number }
  | { op: "duplicate_scene"; id: string; count?: number; toIndex?: number }
  | { op: "join_scene"; id: string }
  | { op: "ripple_in" | "ripple_out" | "roll_edit" | "slip_scene" | "slide_scene"; id: string; deltaFrames: number }
  | { op: "trim_scene"; id: string; start: number; end: number }
  | { op: "set_scene_range"; id: string; start: number; end: number }
  | { op: "move_scene"; id: string; count?: number; toIndex: number }
  | { op: "remove_scene"; id: string; count?: number }
  | { op: "correct_word"; index: number; word: string }
  | { op: "set_captions"; enabled: boolean };
export interface EditRequest { baseRevision: string; operations: EditOperation[] }
export interface WordCutReview {
  /** Total neighboring words sharing removed frames, with up to 32 source word indexes. */
  sharedWordCount: number;
  sharedWordIndexes: number[];
  /** Affected placements and the first overlapping program range per placement, up to 32. */
  replayCount: number;
  replays: { lane: "scene" | "audioClip"; index: number; sourceIndex: number;
    startFrame: number; endFrame: number }[];
}
export interface EditInspection {
  wordCutReview?: WordCutReview;
  audioClips?: EditAudioClip[];
  revision: string; fps: number; frames: number; captions: boolean; wordCount: number;
  scenes: (Omit<EditScene, "motion"> & { sourceIndex: number; startFrame: number; durationFrames: number })[];
}
export interface EditDiff {
  sceneAudioChanged?: string[]; audioClipsChanged?: true; brandChanged?: true; motionChanged?: string[];
  removedWords?: number[]; added?: string[]; removed: string[]; trimmed: { id: string; from: [number, number]; to: [number, number] }[];
  correctedWords: number[]; reordered: boolean; captionsChanged: boolean;
}
export function validateProject(project: unknown): asserts project is EditProject;
export function inspectEdit(project: EditProject): EditInspection;
export function applyEdits(project: EditProject, request: EditRequest): EditProject;
export function editDiff(before: EditProject, after: EditProject): EditDiff;
export function composition(project: EditProject, sources: string[]): KavioDocument;
export interface EditReviewFrames {
  frames: number[]; totalCandidates: number; truncated: boolean;
}
export function planEdits(project: EditProject, request: EditRequest, sources?: string[], limits?: { maxBytes?: number; checkCandidate?: (candidate: Readonly<EditProject>) => void }): {
  project: EditProject; document: KavioDocument; summary: EditInspection & { baseRevision: string; diff: EditDiff; estimatedInvalidatedScenes: string[]; review: EditReviewFrames };
};
export interface DuplicateLowerThirdSuggestion {
  code: "DUPLICATE_LOWER_THIRD"; keepOperationIndex: number; omitOperationIndex: number;
  element: string; otherElement: string;
}
export function reviewEdits(...args: Parameters<typeof planEdits>): Promise<
  ReturnType<typeof planEdits>["summary"] & { audit: AuditReport | null; suggestions: DuplicateLowerThirdSuggestion[] }
>;
export function transcriptPage(project: EditProject, baseRevision: string, offset?: number, limit?: number): {
  revision: string; wordCount: number; words: (EditWord & { index: number })[]; nextOffset: number | null;
};
export interface MixSettings { targetLufs?: number; joinFadeMs?: number }
export interface MixReport extends MixSettings {
  integratedLufs: number | null; truePeakDbtp: number | null; silent: boolean;
  targetMet: boolean | null; reviewRequired: boolean;
}
export function manageCache(cache: string, options?: { maxBytes?: number; apply?: boolean }): Promise<{
  entries: number; bytes: number; selected: number; selectedBytes: number; removed: number; remainingBytes: number;
}>;
export function renderEdit(project: EditProject, sources: string[], cache: string, out: string,
  refresh?: boolean, reuseBrowser?: boolean, encoder?: "software" | "videotoolbox", mix?: MixSettings, sceneRenderer?: "auto" | "browser-overlay",
  expectedSourceDigest?: string
): Promise<{ sha256: string; sourceDigest: string; backends: Record<"ffmpeg-direct" | "browser-overlay", number>; mix?: MixReport; rendered: string[]; reused: string[]; soundtrackReused?: boolean; output: string; frames: number }>;
export interface AuditIssue {
  code: string; severity: "error" | "review"; element: string;
  startFrame: number; endFrame: number; hint: string;
  startDeltaSeconds?: number; endDeltaSeconds?: number; clippedSamples?: number;
  occurrences?: number; deltaSeconds?: number;
  otherElement?: string; overflowX?: number; overflowY?: number; family?: string;
}
export interface AuditReport {
  preset?: string; width?: number; height?: number;
  backend: "browser-overlay"; sampledFrames: number[]; issues: AuditIssue[]; passed: boolean;
}
export function auditComposition(document: KavioDocument, options?: {
  frames?: number[]; inset?: number; assetRoot?: string; preset?: string;
}): Promise<AuditReport>;

export function auditMedia(path: string, options?: { expectedSha256?: string }): Promise<{
  sha256?: string;
  backend: "ffmpeg"; fps: number; peak: number; clippedSamples: number;
  startDeltaSeconds: number; endDeltaSeconds: number; issues: AuditIssue[]; passed: boolean;
}>;
export function storyboardFrames(project: EditProject, limit?: number): number[];
export function createStoryboard(source: string, output: string, frames: number[], options?: {
  maxEdge?: number; signal?: AbortSignal; expectedSha256?: string;
}): Promise<{ sha256?: string; backend: "ffmpeg"; samples: {
  frame: number; file: string; width: number; height: number; sha256: string;
}[] }>;
export interface HistoryEntry {
  generation: number; revision: string; baseRevision?: string; restoreGeneration?: number;
}
export type CommitRequest = { generation: number; requestId: string; baseRevision: string } &
  ({ operations: EditOperation[]; restoreGeneration?: never } | { restoreGeneration: number; operations?: never });
export interface HistoryBudget { maxHistoryBytes?: number; maxGenerations?: number }
export interface HistoryLimits extends HistoryBudget { maxBytes?: number; checkCandidate?: (candidate: Readonly<EditProject>) => void }
export function editHistory(input: string, page?: { before?: number; limit?: number }, limits?: HistoryLimits):
  Promise<{ head: HistoryEntry; storage?: HistoryBudget & { generations: number; bytes: number }; inspection: EditInspection; entries: HistoryEntry[]; nextBefore: number | null }>;
export function commitEdit(input: string, request: CommitRequest, limits?: HistoryLimits):
  Promise<{ committed: HistoryEntry; head: HistoryEntry; replayed: boolean }>;
export function checkoutEdit(input: string, generation: number, output: string, limits?: HistoryLimits):
  Promise<HistoryEntry & { filename: string }>;

export function editIdentity(project: EditProject, paths: string[]): Promise<{
  version: 1; revision: string; sourceDigest: string;
  assets: { sourceIndex: number; sha256: string; occurrence: number }[];
  words: { index: number; sourceIndex: number; id: string }[];
}>;

export interface SpeakerTurn { start: number; end: number; speaker: string }
export interface SpeakerProvider {
  id: string; version: string;
  diarize(source: { path: string; sha256: string; duration: number }): SpeakerTurn[] | Promise<SpeakerTurn[]>;
}
export interface RecordingAnalysis {
  version: 1; revision: string; threshold: number;
  recordings: {
    sourceIndex: number; sha256: string; duration: number; reused: boolean;
    cuts: { time: number; score: number }[];
    speakers: null | { id: string; version: string; reused: boolean; turns: SpeakerTurn[] };
  }[];
}
export function rttmProvider(text: string): SpeakerProvider;
export function analyzeEdit(project: EditProject, paths: string[], cache: string, options?: {
  threshold?: number; providers?: (SpeakerProvider | null)[]; restricted?: boolean;
}): Promise<RecordingAnalysis>;
export function searchEdit(project: EditProject, baseRevision: string, query: string, options?: {
  offset?: number; limit?: number; analysis?: RecordingAnalysis; speaker?: string; maxBytes?: number;
}): {
  revision: string; nextOffset: number | null;
  matches: { first: number; last: number; sourceIndex: number; start: number; end: number;
    speakers: string[]; occurrences: { id: string; startFrame: number; endFrame: number }[] }[];
};
export function channelProvider(labels: string[], options?: { thresholdDb?: number; bridgeMs?: number; restricted?: boolean }): SpeakerProvider;
export function suggestEdits(project: EditProject, baseRevision: string, options?: {
  minPause?: number; padding?: number; fillers?: string[]; limit?: number;
}): { revision: string; reviewRequired: true; truncated: boolean;
  suggestions: { kind: "pause" | "filler"; sceneId: string; first: number; last: number;
    operation: { op: "extract_range"; atFrame: number; durationFrames: number } }[] };

export type FramingKey = { frame: number } & ({ wide: true } | { x: number; y: number; cut?: boolean });
export interface FramingInput {
  samples?: { time: number; faces: { x: number; y: number; width: number; height: number; speaker?: string }[] }[];
  zones?: { left: number; right: number; speaker: string }[];
  overrides?: ({ start: number; end: number } & ({ wide: true } | { x: number; y: number }))[];
}
export function reframeEdit(project: EditProject, paths: string[], options: {
  baseRevision: string; width?: number; height?: number; analysis?: RecordingAnalysis;
  sources?: FramingInput[]; vision?: boolean; cache?: string; checkCandidate?: (candidate: EditProject) => void;
}): Promise<{ project: EditProject; summary: EditInspection & { baseRevision: string;
  decisions: { frame: number; reason: string; wide: boolean }[][] } }>;

export function exportOtio(project: EditProject, urls: string[]): {
  timeline: Record<string, unknown>; losses: string[];
};
export function importOtio(timeline: unknown, options: {
  width: number; height: number; fps: number; recordings: (EditSource & { url: string })[];
}): { project: EditProject; losses: string[] };

export function migrateEdit(project: EditProject): Extract<EditProject, { version: 2 }>;

export interface BoundTranscript {
  format: "kavio-transcript-v1";
  sourceSha256: string;
  words: EditWord[];
}
export function transcribeRecording(source: string,
  transcribe: (path: string, audioOffset: number) => Promise<EditWord[]>): Promise<BoundTranscript>;

export type IngestOptions = {
  projectDir: string; fps?: number; padding?: number; minSilence?: number;
  captions?: boolean; removeWords?: number[]; restricted?: boolean;
} & (
  | { transcripts: (EditWord[] | BoundTranscript)[]; noSpeech?: never; transcribe?: never }
  | { noSpeech: true; transcripts?: never; transcribe?: never }
  | { transcribe: (path: string, audioOffset: number) => Promise<EditWord[]>; transcripts?: never; noSpeech?: never }
);
export function ingestEdit(paths: string[], options: IngestOptions): Promise<EditProject>;

export function diagnoseEditor(): Promise<{
  platform: string; arch: string;
  checks: { id: string; available: boolean; version?: string; evidence?: string; source?: string; code?: string; hint?: string }[];
  workflows: Record<"edit" | "render-video" | "render", { ready: boolean; blockers: string[] }>;
}>;

export type ExcerptOptions = {paddingSeconds?: number; maxGapSeconds?: number} & (
  | {analysis: RecordingAnalysis; speaker: string; sourceIndex: number}
  | {analysis?: never; speaker?: never; sourceIndex?: never}
);
export function createExcerptSelector(project: EditProject, baseRevision: string, queries: string[],
  options?: ExcerptOptions): {
  revision: string;
  choices: {choice: number; text: string}[];
  select(current: EditProject, selection: number[]): {
    first: number; last: number; sourceIndex: number;
    start: number; end: number; operations: EditOperation[];
  }[];
};

export type ExcerptSearch = ExcerptOptions & { queries: string[] };
export type ExcerptSelection = ExcerptSearch & { shortlistId: string; ids: number[] };
export interface ExcerptShortlist {
  revision: string; shortlistId: string; choices: {choice: number; text: string}[];
}
export interface ExcerptRequests {
  revision: string; shortlistId: string;
  excerpts: {first: number; last: number; start: number; end: number; sourceIndex: number; request: EditRequest}[];
}
export function excerptRequests(project: EditProject, baseRevision: string, input: ExcerptSelection): ExcerptRequests;
export function excerptRequests(project: EditProject, baseRevision: string, input: ExcerptSearch & {shortlistId?: never; ids?: never}): ExcerptShortlist;
export function excerptRequests(project: EditProject, baseRevision: string, input: ExcerptSearch | ExcerptSelection): ExcerptRequests | ExcerptShortlist;

export function formatProgramTimecode(frame: number, fps: number): string | undefined;
export function parseProgramTimecode(text: string, fps: number): number | undefined;
export function locateProgramFrame(project: EditProject, target: string | number): {
  frame: number; timecode: string; sceneIndex: number; sceneId: string;
  sceneFrame: number; sourceIndex: number; sourceFrame: number;
};

export function inspectRollEdit(project: EditProject, cutAfter: string, deltaFrames?: number): {
  cutAfter: string; deltaFrames: number;
  outgoing: ReturnType<typeof locateProgramFrame>; incoming: ReturnType<typeof locateProgramFrame>;
};
