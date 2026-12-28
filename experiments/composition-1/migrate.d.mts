import type { KavioDocument, KavioAudioTrack, KavioExportPreset, KavioLayerOverride } from "../../packages/schema/dist/index.js";

export type CandidateDocument = Omit<KavioDocument, "version"> & { version: "1.0-rc.9" };
type WithoutHold<T> = T extends object ? {
  [K in keyof T]: K extends "easing" ? Exclude<T[K],"hold"> : WithoutHold<T[K]>
} : T;
type OlderDocument = WithoutHold<KavioDocument>;
export type EighthCandidate = Omit<OlderDocument,"version"> & { version:"1.0-rc.8" };
type SeventhLayer = OlderDocument["layers"][number] & {
  mask?: { source: {kind:"asset"}; invert?:false } | { source: {kind:"shape"|"procedural"} } | null;
};
export type SeventhCandidate = Omit<OlderDocument,"version"|"layers"> & {
  version:"1.0-rc.7";
  layers:SeventhLayer[];
};
type SixthLayer = SeventhLayer & { mask?: {source:{mode?:"alpha"}} | null };
export type SixthCandidate = Omit<OlderDocument,"version"|"layers"> & {
  version:"1.0-rc.6";
  layers:SixthLayer[];
};
type FifthLayer = SixthLayer & { style?: { gradient?: never } };
type PriorExports<Style> = Array<Omit<KavioExportPreset,"layerOverrides"> & {
  layerOverrides?: Record<string,WithoutHold<KavioLayerOverride> & {style?: Style}>;
}>;
type PriorDocument = Omit<OlderDocument,"version"|"layers"|"exports">;
export type FifthCandidate = PriorDocument & {
  version:"1.0-rc.5";
  layers:FifthLayer[];
  exports:PriorExports<{gradient?:never}>;
};
type PriorLayer = FifthLayer & { shape?: "rect"; style?: { direction?: never } };
type BeforeLayout = PriorDocument & {
  layers: PriorLayer[];
  exports:PriorExports<{gradient?:never; direction?:never}>;
};
export type FourthCandidate = BeforeLayout & {version: "1.0-rc.4"};
type BeforeMix = Omit<BeforeLayout, "audioMix"> & { audioMix?: never };
export type ThirdCandidate = BeforeMix & { version: "1.0-rc.3" };
type PriorFields = Omit<BeforeMix, "layers" | "audio" | "assets"> & {
  assets: Record<string, Exclude<KavioDocument["assets"][string], {type:"subtitle"}>>;
  audio?: Array<KavioAudioTrack & { pan?: never }>;
  layers: Array<PriorLayer & { blendMode?: never; gradient?: never }>;
};
export type SecondCandidate = PriorFields & { version: "1.0-rc.2" };
export type PreviousCandidate = Omit<PriorFields, "audio"> & {
  version: "1.0-rc.1";
  audio?: Array<Omit<KavioAudioTrack, "volumeEnvelope"> & { volumeEnvelope?: never; pan?: never }>;
};
type Input = KavioDocument | CandidateDocument | EighthCandidate | SeventhCandidate | SixthCandidate | FifthCandidate | FourthCandidate | ThirdCandidate | SecondCandidate | PreviousCandidate;
export declare function convert<T extends Input["version"]>(input: Input, target: T): {
  fromVersion: Input["version"];
  toVersion: T;
  changed: boolean;
  losses: never[];
  document: Extract<Input, {version: T}>;
};
