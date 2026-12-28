import type { HistoryBudget } from "@kitsra/kavio-render/editor";
import { editTools } from "./edit-tools.js";
import {
  inspectComposition,
  createProxyHandler,
  inspectVideoFrameHandler,
  inspectHtmlHandler,
  inspectAudioHandler,
  convertSubtitlesHandler,
  convertOtioHandler,
  listExportPresets,
  migrateComposition,
  planRender,
  renderHandler,
  resolveProps,
  validateComposition,
  type RenderHandlerDeps
} from "./handlers.js";
import { prompts } from "./prompts.js";
import { resources } from "./resources.js";
import type { Catalog, JsonSchema, ToolDefinition } from "./types.js";

export interface CreateCatalogOptions {
  render?: RenderHandlerDeps;
  editRoot?: string;
  editCache?: string;
  editHistoryLimits?: HistoryBudget;
}

const documentSchema: JsonSchema = { type: "object", description: "A Kavio composition document." };

function documentInput(extra: Record<string, JsonSchema> = {}): JsonSchema {
  return {
    type: "object",
    properties: { document: documentSchema, ...extra },
    required: ["document"],
    additionalProperties: false
  };
}

function batchInput(extra: Record<string, JsonSchema> = {}): JsonSchema {
  return {
    type: "object",
    properties: {
      document: documentSchema,
      props: { type: "object", description: "Prop values for a single render." },
      presets: { type: "array", items: { type: "string" }, description: "Export preset names." },
      rows: { type: "array", description: "Batch prop rows: [{ id?, props? }]." },
      html: { type: "string", description: "Local static HTML file for browser-overlay graphics." },
      htmlBlocks: { type: "object", additionalProperties: {type:"string"}, description: "Reusable block names mapped to local HTML paths." },
      htmlAssets: { type: "object", description: "Map from relative browser URLs to local file paths." },
      nativeCheckpoints: { type:"boolean", description:"Cache verified native CPU ranges in the job output directory. Maximum 512 MiB raw RGB." },
      hybridStatic: { type: "boolean", description: "Capture static browser-only graphics once with explicit native mode." },
      nativeTimeoutMs: {type:"integer", minimum:1, maximum:2147483647, description:"Per-job deadline for native frame generation in milliseconds. Defaults to 120000."},
      compositor: { type: "string", enum: ["cpu", "metal", "prefer-metal"] },
      decoder: { type: "string", enum: ["software", "software-prefetch", "videotoolbox"] },
      encoder: { type: "string", enum: ["software", "videotoolbox"] },
      renderMode: { type: "string", enum: ["auto", "browser-overlay", "ffmpeg-direct", "native"], description: "Defaults to auto. Local HTML uses the browser. Native requires a compiled Rust binary." },
      ...extra
    },
    required: ["document"],
    additionalProperties: false
  };
}

// Claude Code omits tools with top-level oneOf from its MCP catalog.
// Keep the two call shapes exclusive while exposing an object at the root.
function alternatives(left: string[], right: string[], leftOptional: string[] = [], rightOptional: string[] = []) {
  const forbid = (keys: string[]) => Object.fromEntries(keys.map(key => [key, false]));
  return {
    if: { required: [left[0]] },
    then: { required: left, properties: forbid([...right, ...rightOptional]) },
    else: { required: right, properties: forbid([...left, ...leftOptional]) }
  };
}

/** Build the Kavio tool/resource/prompt catalog (the single source of truth). */
export function createCatalog(options: CreateCatalogOptions = {}): Catalog {
  const renderDeps = options.render ?? {};

  const tools: ToolDefinition[] = [
    ...editTools(options.editRoot ?? process.env.KAVIO_EDIT_ROOT, options.editCache ?? process.env.KAVIO_EDIT_CACHE, options.editHistoryLimits),
    {
      name: "validate_composition",
      description: "Validate a Kavio composition; returns path-keyed errors for repair.",
      inputSchema: documentInput(),
      handler: validateComposition
    },
    {
      name: "inspect_composition",
      description: "Summarize a composition: dimensions, fps, duration, counts, and transition overlap windows.",
      inputSchema: documentInput(),
      handler: inspectComposition
    },
    {
      name: "migrate_composition",
      description: "Migrate a composition to the latest Kavio schema version.",
      inputSchema: documentInput(),
      handler: migrateComposition
    },
    {
      name: "resolve_props",
      description: "Resolve {{prop}} placeholders in a composition using the given prop values.",
      inputSchema: documentInput({ props: { type: "object", description: "Prop values." } }),
      handler: resolveProps
    },
    {
      name: "list_export_presets",
      description: "List the standard Kavio social export presets shared with the builder SDK.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: listExportPresets
    },
    {
      name: "inspect_html",
      description: "Inspect offline HTML at selected frames for overflow, contrast, visibility, broken animation and frame replay differences.",
      inputSchema: { ...documentInput({ html: { type: "string" }, htmlAssets: { type: "object" }, htmlBlocks: { type: "object", additionalProperties: {type:"string"} }, preset: { type: "string" },
        frames: { type: "array", minItems: 1, maxItems: 12, items: { type: "integer", minimum: 0 } } }), required: ["document", "html"] },
      handler: inspectHtmlHandler
    },
    {
      name: "convert_otio",
      description: "Convert picture cuts and independent audio lanes with explicit URLs to OpenTimelineIO or import a timeline with a recording catalog. Returns losses and never opens media.",
      inputSchema: {type:"object",properties:{
        project:{type:"object"},urls:{type:"array",items:{type:"string"}},
        timeline:{type:"object"},catalog:{type:"object"}
      },...alternatives(["project", "urls"], ["timeline", "catalog"]),additionalProperties:false},
      handler: convertOtioHandler
    },
    {
      name: "convert_subtitles",
      description: "Convert plain SRT, VTT or ASS text to inline Kavio cues, or inline cues to subtitle text. Returns warnings and writes no files.",
      inputSchema: { type: "object", properties: {
        fps: { type: "integer", minimum: 1 }, format: { type: "string", enum: ["srt", "vtt", "ass"] },
        text: { type: "string" }, cues: { type: "array", items: { type: "object" } }
      }, required: ["fps", "format"], ...alternatives(["text"], ["cues"]), additionalProperties: false },
      handler: convertSubtitlesHandler
    },
    {
      name: "inspect_audio_loudness",
      description: "Measure integrated loudness, range and true peak of a local media file without modifying it.",
      inputSchema: { type: "object", properties: { source: { type: "string" } }, required: ["source"], additionalProperties: false },
      handler: inspectAudioHandler
    },
    {
      name: "inspect_video_frame",
      description: "Measure luma and black/white sample counts on a zero-based frame of a local video. Optionally include 256-bin RGB and luma histograms.",
      inputSchema: { type: "object", properties: { source: { type: "string" }, frame: { type: "integer", minimum: 0 }, histogram: { type: "boolean" } },
        required: ["source", "frame"], additionalProperties: false },
      handler: inspectVideoFrameHandler
    },
    {
      name: "create_video_proxy",
      description: "Create one MP4 (H.264) or WebM (VP8) editing copy with filename and maxEdge, or a preview ladder with directory and maxEdges. Outputs stay under renders without replacing existing files.",
      inputSchema: { type: "object", properties: { source: { type: "string" }, filename: { type: "string" }, maxEdge: { type: "integer" },
        directory: {type:"string",pattern:"^[a-zA-Z0-9_-]+$"},
        format: {type:"string",enum:["mp4","webm"]},
        inputColor: { type:"string",enum:["srgb-bt601","srgb-bt709"], description:"Explicit SDR interpretation for untagged video. Conflicting tags fail." },
        maxEdges: {type:"array",minItems:1,maxItems:6,uniqueItems:true,items:{type:"integer",minimum:64,maximum:3840,multipleOf:2}} },
        required: ["source"], ...alternatives(["filename"], ["directory"], ["maxEdge"], ["maxEdges"]), additionalProperties: false },
      handler: createProxyHandler
    },
    {
      name: "plan_render",
      description: "Expand template x rows x presets, select a rendering backend per job, and explain why. Always available.",
      inputSchema: batchInput(),
      handler: planRender
    },
    {
      name: "render",
      description:
        "Render a composition using the selected renderer and FFmpeg. Returns BINARY_MISSING when required render binaries are unavailable.",
      inputSchema: batchInput({ outDir: { type: "string", description: "Output directory (default: renders)." } }),
      handler: (input) => renderHandler(input, renderDeps)
    }
  ];

  return { tools, resources, prompts };
}
