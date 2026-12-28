#!/usr/bin/env node

import { previewMedia, streamPreviewMedia } from "./preview-media.js";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve, dirname } from "node:path";
import { socialMediaPresets, type SocialMediaPresetDefinition } from "@kitsra/kavio-builder";
import { compileTransitionOverlapWindows } from "@kitsra/kavio-core";
import {
  schemaVersion,
  validateComposition,
  type KavioDocument,
  type KavioExportCodec,
  type KavioError,
  type ValidationResult
} from "@kitsra/kavio-schema";
import {
  isNativeTimeoutMs,
  getDirectRenderSupport,
  getNativeRenderSupport,
  inspectRenderBackends,
  createLocalHtmlDriver,
  inspectLocalHtml,
  loadBrowserRendererSources,
  getDirectTransitionSupport,
  resolveCaptionFiles,
  renderBatch,
  type RenderBatchInput,
  type RenderBatchOptions,
  type RenderBatchRow
} from "@kitsra/kavio-render";
import type { RenderCompositionMode, RenderEncoder } from "@kitsra/kavio-render";

declare const process: {
  argv: string[];
  cwd(): string;
  exitCode?: number;
  stdout: { write(value: string): void };
  stderr: { write(value: string): void };
};

type CliCommand = "help" | "validate" | "inspect" | "migrate" | "preview" | "render" | "presets";

interface ParsedArgs {
  command: CliCommand;
  file?: string;
  json: boolean;
  exportName?: string;
  allExports: boolean;
  propsFile?: string;
  batchFile?: string;
  outDir?: string;
  concurrency?: number;
  captureParallelism?: number;
  renderMode?: RenderCompositionMode;
  hybridStatic?: boolean;
  nativeCheckpoints?: boolean;
  encoder?: RenderEncoder;
  html?: string;
  htmlAssets?: string;
  htmlBlocks?: string;
  nativeTimeoutMs?: number;
  compositor?: "cpu" | "metal" | "prefer-metal";
  decoder?: "software" | "software-prefetch" | "videotoolbox";
  codec?: KavioExportCodec;
  failFast: boolean;
  continueOnFrameError: boolean;
}

interface CliFailure {
  command: CliCommand | "unknown";
  ok: false;
  errors: KavioError[];
}

interface ValidateOutput {
  command: "validate";
  ok: boolean;
  file: string;
  version?: string;
  errors: KavioError[];
}

interface InspectSummary {
  file: string;
  version: string;
  composition: {
    width: number;
    height: number;
    fps: number;
    durationFrames: number;
    durationSeconds: number;
    background?: string;
    colorSpace?: string;
  };
  props: {
    count: number;
  };
  assets: {
    count: number;
    types: Record<string, number>;
  };
  layers: {
    count: number;
    types: Record<string, number>;
  };
  masks: MaskSummary;
  tracks: {
    count: number;
    clipCount: number;
    transitionWindows: TransitionWindowSummary[];
  };
  audio: {
    count: number;
  };
  exports: {
    count: number;
    names: string[];
  };
  renderBackends: ReturnType<typeof inspectRenderBackends>;
  nativeRender: ReturnType<typeof getNativeRenderSupport>;
  directRender: {
    eligible: boolean;
    recommendedMode: "ffmpeg-direct" | "browser-overlay";
    reason: string;
  };
}

interface MaskSummary {
  count: number;
  shapeCount: number;
  assetMasks: MaskAssetSummary[];
  proceduralMasks: ProceduralMaskSummary[];
  invertedCount: number;
}

interface MaskAssetSummary {
  layerId: string;
  asset: string;
  mode: string;
  width?: number;
  height?: number;
}

interface ProceduralMaskSummary {
  layerId: string;
  type: string;
  seed: number;
  direction?: string;
  width?: number;
  height?: number;
}

interface TransitionWindowSummary {
  trackId: string;
  previousClipId: string;
  previousLayerId: string;
  nextClipId: string;
  nextLayerId: string;
  startFrame: number;
  endFrame: number;
  durationFrames: number;
  transitionType: string;
  renderSupport: {
    browser: { supported: true };
    ffmpegDirect: { supported: true; filter: string } | { supported: false; reason: string };
  };
}

interface InspectOutput {
  command: "inspect";
  ok: true;
  summary: InspectSummary;
}

interface MigrateOutput {
  command: "migrate";
  ok: true;
  file: string;
  changed: boolean;
  fromVersion: string;
  toVersion: string;
  document: unknown;
}

interface PreviewOutput {
  command: "preview";
  ok: true;
  file: string;
  url: string;
  renderer: PreviewRendererStatus;
  summary: InspectSummary;
}

interface PresetsOutput {
  command: "presets";
  ok: true;
  presets: readonly SocialMediaPresetDefinition[];
}

interface PresetOutput {
  command: "presets";
  ok: true;
  preset: SocialMediaPresetDefinition;
}

interface PreviewRendererStatus {
  available: boolean;
  mode: "browser-renderer" | "placeholder";
  reason?: string;
}

interface PreviewAssets {
  renderer: PreviewRendererStatus;
  browserRendererSource?: string;
  coreSource?: string;
}

interface LoadedJson {
  filePath: string;
  document: unknown;
}

const commands = new Set(["validate", "inspect", "migrate", "preview", "render", "presets"]);
const VALUE_FLAGS = new Set(["--export", "--props", "--batch", "--out", "--concurrency", "--capture-parallelism", "--render-mode", "--html", "--html-assets", "--html-blocks", "--compositor", "--native-timeout-ms", "--decoder", "--encoder", "--codec"]);

async function main(argv: readonly string[]): Promise<number> {
  const action = argv[0] === "--json" ? argv[1] : argv[0];
  if (action === "doctor") {
    const { doctorMain } = await import("../editor/doctor.mjs");
    return doctorMain(argv);
  }
  if (action && ["otio-export", "otio-import", "subtitles", "storyboard", "audit-media", "audit", "loudness", "scopes", "proxy", "transcribe", "edit", "edit-history", "edit-checkout", "edit-commit", "edit-inspect", "edit-identity", "edit-analyze", "edit-search", "edit-excerpts", "edit-suggest", "edit-reframe", "edit-transcript", "edit-apply", "edit-review", "captions", "edit-cache", "edit-render"].includes(action)) {
    const { editorMain } = await import("../editor/index.mjs");
    return editorMain(argv);
  }
  const parsed = parseArgs(argv);

  if ("errors" in parsed) {
    emitFailure(parsed, parsed.command === "unknown" ? argv.includes("--json") : false);
    return 1;
  }

  if (parsed.command === "help") {
    writeStdout(helpText());
    return 0;
  }

  if (parsed.command === "presets") {
    return runPresets(parsed.file, parsed.json);
  }

  if (parsed.file === undefined) {
    emitFailure(
      {
        command: parsed.command,
        ok: false,
        errors: [
          cliError(
            "CLI_FILE_REQUIRED",
            "",
            `Missing file argument for kavio ${parsed.command}.`,
            `Usage: kavio ${parsed.command} <file>`
          )
        ]
      },
      parsed.json
    );
    return 1;
  }

  switch (parsed.command) {
    case "validate":
      return await runValidate(parsed.file, parsed.json);
    case "inspect":
      return await runInspect(parsed.file, parsed.json, parsed);
    case "migrate":
      return await runMigrate(parsed.file, parsed.json);
    case "preview":
      return await runPreview(parsed.file, parsed.json);
    case "render":
      return await runRender(parsed);
  }

  return 0;
}

function runPresets(name: string | undefined, json: boolean): number {
  if (name !== undefined) {
    const preset = findSocialMediaPreset(name);
    if (preset === undefined) {
      emitFailure(
        {
          command: "presets",
          ok: false,
          errors: [
            cliError(
              "CLI_UNKNOWN_PRESET",
              "",
              `Unknown social media preset: ${name}`,
              `Run kavio presets to list supported preset ids.`
            )
          ]
        },
        json
      );
      return 1;
    }

    if (json) {
      const output: PresetOutput = { command: "presets", ok: true, preset };
      writeJson(output);
    } else {
      writeJson(preset.preset);
    }
    return 0;
  }

  if (json) {
    const output: PresetsOutput = { command: "presets", ok: true, presets: socialMediaPresets };
    writeJson(output);
  } else {
    writeSocialMediaPresets(socialMediaPresets);
  }
  return 0;
}

function parseArgs(argv: readonly string[]): ParsedArgs | CliFailure {
  let json = false;
  let help = false;
  let allExports = false;
  let failFast = false;
  let continueOnFrameError = false;
  let exportName: string | undefined;
  let propsFile: string | undefined;
  let batchFile: string | undefined;
  let outDir: string | undefined;
  let concurrency: number | undefined;
  let captureParallelism: number | undefined;
  let renderMode: RenderCompositionMode | undefined;
  let hybridStatic = false;
  let nativeCheckpoints = false;
  let encoder: RenderEncoder | undefined;
  let html: string | undefined;
  let htmlAssets: string | undefined;
  let htmlBlocks: string | undefined;
  let nativeTimeoutMs: number | undefined;
  let compositor: "cpu" | "metal" | "prefer-metal" | undefined;
  let decoder: "software" | "software-prefetch" | "videotoolbox" | undefined;
  let codec: KavioExportCodec | undefined;
  const positional: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--native-checkpoints") { nativeCheckpoints = true; continue; }
    if (arg === "--hybrid-static") { hybridStatic = true; continue; }
    if (arg === "--all-exports") {
      allExports = true;
      continue;
    }
    if (arg === "--fail-fast") {
      failFast = true;
      continue;
    }
    if (arg === "--continue-on-frame-error") {
      continueOnFrameError = true;
      continue;
    }

    if (VALUE_FLAGS.has(arg)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        return flagFailure(`Option ${arg} requires a value.`);
      }
      index += 1;

      if (arg === "--export") {
        exportName = value;
      } else if (arg === "--props") {
        propsFile = value;
      } else if (arg === "--batch") {
        batchFile = value;
      } else if (arg === "--out") {
        outDir = value;
      } else if (arg === "--render-mode") {
        if (value !== "auto" && value !== "browser-overlay" && value !== "ffmpeg-direct" && value !== "native") {
          return flagFailure("--render-mode must be auto, browser-overlay, ffmpeg-direct, or native.");
        }
        renderMode = value;
      } else if (arg === "--codec") {
        const name = value === "h265" ? "hevc" : value;
        if (name !== "h264" && name !== "hevc" && name !== "av1" && name !== "vp9" && name !== "prores") {
          return flagFailure("--codec must be h264, hevc (h265), av1, vp9, or prores.");
        }
        codec = name;
      } else if (arg === "--html") {
        html = value;
      } else if (arg === "--html-assets") {
        htmlAssets = value;
      } else if (arg === "--html-blocks") {
        htmlBlocks = value;
      } else if (arg === "--native-timeout-ms") {
        if (!/^\d+$/.test(value) || !isNativeTimeoutMs(Number(value))) return flagFailure("--native-timeout-ms requires an integer from 1 through 2147483647.");
        nativeTimeoutMs = Number(value);
      } else if (arg === "--compositor") {
        if (value !== "cpu" && value !== "metal" && value !== "prefer-metal") return flagFailure("--compositor must be cpu or metal, or prefer-metal to allow fallback.");
        compositor = value;
      } else if (arg === "--decoder") {
        if (value !== "software" && value !== "software-prefetch" && value !== "videotoolbox") return flagFailure("--decoder must be software, software-prefetch or videotoolbox.");
        decoder = value;
      } else if (arg === "--encoder") {
        if (value !== "software" && value !== "videotoolbox") {
          return flagFailure("--encoder must be software or videotoolbox.");
        }
        encoder = value;
      } else {
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed < 1) {
          return flagFailure(`${arg} must be a positive integer.`);
        }
        if (arg === "--capture-parallelism") {
          captureParallelism = parsed;
        } else {
          concurrency = parsed;
        }
      }
      continue;
    }

    if (arg.startsWith("-")) {
      return flagFailure(`Unknown option: ${arg}`);
    }

    positional.push(arg);
  }

  if (help || positional.length === 0) {
    return { command: "help", json, allExports, failFast, continueOnFrameError };
  }

  const [command, file] = positional;

  if (command === undefined || !commands.has(command)) {
    return {
      command: "unknown",
      ok: false,
      errors: [
        cliError(
          "CLI_UNKNOWN_COMMAND",
          "",
          command === undefined ? "Missing command." : `Unknown command: ${command}`,
          "Run kavio --help for supported commands."
        )
      ]
    };
  }

  if (positional.length > 2) {
    return {
      command: command as CliCommand,
      ok: false,
      errors: [
        cliError(
          "CLI_TOO_MANY_ARGUMENTS",
          "",
          `Too many arguments for kavio ${command}.`,
          `Usage: kavio ${command} <file>`
        )
      ]
    };
  }

  const parsed: ParsedArgs = { command: command as CliCommand, json, allExports, failFast, continueOnFrameError };
  if (codec !== undefined) {
    if (command !== "render") return flagFailure("--codec applies only to render.");
    parsed.codec = codec;
  }
  if (file !== undefined) {
    parsed.file = file;
  }
  if (exportName !== undefined) {
    parsed.exportName = exportName;
  }
  if (propsFile !== undefined) {
    parsed.propsFile = propsFile;
  }
  if (batchFile !== undefined) {
    parsed.batchFile = batchFile;
  }
  if (outDir !== undefined) {
    parsed.outDir = outDir;
  }
  if (concurrency !== undefined) {
    parsed.concurrency = concurrency;
  }
  if (captureParallelism !== undefined) {
    parsed.captureParallelism = captureParallelism;
  }
  if (renderMode !== undefined) {
    parsed.renderMode = renderMode;
  }
  if (nativeCheckpoints) {
    if (command !== "render" || renderMode !== "native") return flagFailure("--native-checkpoints requires render --render-mode native.");
    parsed.nativeCheckpoints = true;
  }
  if (hybridStatic) {
    if (command !== "render" || renderMode !== "native") return flagFailure("--hybrid-static requires render --render-mode native.");
    parsed.hybridStatic = true;
  }
  if (htmlBlocks !== undefined && !html) return flagFailure("--html-blocks requires --html.");
  if (htmlAssets !== undefined && !html) return flagFailure("--html-assets requires --html.");
  if (html !== undefined) {
    if ((command !== "render" && command !== "inspect") || (renderMode && renderMode !== "browser-overlay")) return flagFailure("--html requires browser-overlay rendering.");
    parsed.html = html;
    if (htmlAssets !== undefined) parsed.htmlAssets = htmlAssets;
    if (htmlBlocks !== undefined) parsed.htmlBlocks = htmlBlocks;
  }
  if (nativeTimeoutMs !== undefined) {
    if (command !== "render" || html !== undefined || (renderMode !== "native" && renderMode !== "auto")) return flagFailure("--native-timeout-ms requires render --render-mode native or auto.");
    parsed.nativeTimeoutMs = nativeTimeoutMs;
  }
  if (compositor !== undefined) {
    if (command !== "render" || renderMode !== "native") return flagFailure("--compositor requires render --render-mode native.");
    parsed.compositor = compositor;
  }
  if (decoder !== undefined) parsed.decoder = decoder;
  if (encoder !== undefined) {
    parsed.encoder = encoder;
  }
  return parsed;
}

function flagFailure(message: string): CliFailure {
  return {
    command: "unknown",
    ok: false,
    errors: [cliError("CLI_UNKNOWN_FLAG", "", message, "Run kavio --help for supported options.")]
  };
}

async function runValidate(file: string, json: boolean): Promise<number> {
  const loaded = await loadJson(file);

  if (!loaded.ok) {
    emitFailure({ command: "validate", ok: false, errors: [loaded.error] }, json);
    return 1;
  }

  const validation = validateComposition(loaded.document);
  const output: ValidateOutput = {
    command: "validate",
    ok: validation.ok,
    file: loaded.filePath,
    errors: validation.errors
  };
  const version = readVersion(loaded.document);

  if (version !== undefined) {
    output.version = version;
  }

  if (json) {
    writeJson(output);
  } else if (validation.ok) {
    writeStdout(`Valid Kavio composition: ${loaded.filePath}\n`);
  } else {
    writeValidationErrors("Invalid Kavio composition", loaded.filePath, validation);
  }

  return validation.ok ? 0 : 1;
}

async function readHtmlMap(flag: "--html-assets" | "--html-blocks", file?: string): Promise<Record<string, string>> {
  const assets: unknown = file ? JSON.parse(await readFile(resolve(file), "utf8")) : {};
  if (!isRecord(assets) || !Object.values(assets).every(value => typeof value === "string")) {
    throw new Error(`${flag} expects a JSON object mapping names to local file paths.`);
  }
  return assets as Record<string, string>;
}

async function htmlFileOptions(parsed: ParsedArgs) {
  return {
    assets: await readHtmlMap("--html-assets", parsed.htmlAssets),
    ...(parsed.htmlBlocks && {blocks: await readHtmlMap("--html-blocks", parsed.htmlBlocks)})
  };
}

async function runInspect(file: string, json: boolean, parsed: ParsedArgs): Promise<number> {
  const loaded = await loadJson(file);

  if (!loaded.ok) {
    emitFailure({ command: "inspect", ok: false, errors: [loaded.error] }, json);
    return 1;
  }

  const validation = validateComposition(loaded.document);

  if (!validation.ok) {
    if (json) {
      writeJson({
        command: "inspect",
        ok: false,
        file: loaded.filePath,
        errors: validation.errors
      });
    } else {
      writeValidationErrors("Cannot inspect invalid Kavio composition", loaded.filePath, validation);
    }

    return 1;
  }

  if (parsed.html !== undefined) {
    try {
      const report = await inspectLocalHtml(loaded.document as KavioDocument, parsed.html, {
        ...await htmlFileOptions(parsed),
        ...(parsed.exportName && { preset: parsed.exportName })
      });
      if (json) writeJson({ command: "inspect", ok: true, html: report });
      else {
        writeStdout(`Checked HTML at frames ${report.frames.join(", ")}. ${report.findings.length} findings.\n`);
        for (const f of report.findings) writeStdout(`Frame ${f.frame} · ${f.target} · ${f.code} · ${f.hint}\n`);
      }
      return 0;
    } catch (error) {
      emitFailure({ command: "inspect", ok: false, errors: [cliError("HTML_INSPECTION_FAILED", "html", errorMessage(error), "Check the HTML and declared assets.")] }, json);
      return 1;
    }
  }
  let document: KavioDocument;
  try {
    document = await resolveCaptionFiles(loaded.document as KavioDocument, dirname(loaded.filePath));
  } catch (error) {
    emitFailure({command:"inspect", ok:false, errors:[cliError("CLI_FILE_READ_FAILED", loaded.filePath,
      errorMessage(error), "Check the local subtitle path, format and cue timestamps.")]}, json);
    return 1;
  }
  const summary = inspectDocument(loaded.filePath, document);
  const output: InspectOutput = { command: "inspect", ok: true, summary };

  if (json) {
    writeJson(output);
  } else {
    writeInspection(summary);
  }

  return 0;
}

async function runMigrate(file: string, json: boolean): Promise<number> {
  const loaded = await loadJson(file);

  if (!loaded.ok) {
    emitFailure({ command: "migrate", ok: false, errors: [loaded.error] }, json);
    return 1;
  }

  const version = readVersion(loaded.document);

  if (version === undefined) {
    emitFailure(
      {
        command: "migrate",
        ok: false,
        errors: [
          cliError(
            "CLI_MIGRATION_VERSION_REQUIRED",
            "version",
            "Cannot migrate a document without a string version.",
            `Current supported schema version is ${schemaVersion}.`
          )
        ]
      },
      json
    );
    return 1;
  }

  if (version !== schemaVersion) {
    emitFailure(
      {
        command: "migrate",
        ok: false,
        errors: [
          cliError(
            "CLI_MIGRATION_UNSUPPORTED_VERSION",
            "version",
            `No migration path is available from ${version} to ${schemaVersion}.`,
            "This CLI currently supports the no-op 0.1 to 0.1 migration path."
          )
        ]
      },
      json
    );
    return 1;
  }

  const validation = validateComposition(loaded.document);

  if (!validation.ok) {
    if (json) {
      writeJson({
        command: "migrate",
        ok: false,
        file: loaded.filePath,
        fromVersion: version,
        toVersion: schemaVersion,
        errors: validation.errors
      });
    } else {
      writeValidationErrors("Cannot migrate invalid Kavio composition", loaded.filePath, validation);
    }

    return 1;
  }

  const output: MigrateOutput = {
    command: "migrate",
    ok: true,
    file: loaded.filePath,
    changed: false,
    fromVersion: version,
    toVersion: schemaVersion,
    document: loaded.document
  };

  if (json) {
    writeJson(output);
  } else {
    writeStderr(`No migration needed: ${loaded.filePath} is already schema ${schemaVersion}.\n`);
    writeJson(loaded.document);
  }

  return 0;
}

async function runPreview(file: string, json: boolean): Promise<number> {
  const loaded = await loadJson(file);

  if (!loaded.ok) {
    emitFailure({ command: "preview", ok: false, errors: [loaded.error] }, json);
    return 1;
  }

  const validation = validateComposition(loaded.document);

  if (!validation.ok) {
    if (json) {
      writeJson({
        command: "preview",
        ok: false,
        file: loaded.filePath,
        errors: validation.errors
      });
    } else {
      writeValidationErrors("Cannot preview invalid Kavio composition", loaded.filePath, validation);
    }

    return 1;
  }

  let document: KavioDocument;
  try {
    document = await resolveCaptionFiles(loaded.document as KavioDocument, dirname(loaded.filePath));
  } catch (error) {
    emitFailure({command:"preview", ok:false, errors:[cliError("CLI_FILE_READ_FAILED", loaded.filePath,
      errorMessage(error), "Check the local subtitle path, format and cue timestamps.")]}, json);
    return 1;
  }
  const summary = inspectDocument(loaded.filePath, document);
  const assets = await loadPreviewAssets();
  const media = await previewMedia(document, loaded.filePath);
  const server = createServer((request, response) => {
    const address = server.address();
    if (!address || typeof address === "string" || request.headers.host !== "127.0.0.1:" + address.port) {
      sendText(response,403,"Invalid preview host."); return;
    }
    response.setHeader("content-security-policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'");
    const route = media.routes.get(normalizeRequestPath(request.url));
    const task = route && (request.method === "GET" || request.method === "HEAD")
      ? streamPreviewMedia(route, request, response)
      : servePreviewRequest(request, response, media.document, summary, assets);
    void task.catch((error: unknown) => {
      response.statusCode = 500;
      response.setHeader("content-type", "text/plain; charset=utf-8");
      response.end(`Preview server error: ${errorMessage(error)}\n`);
    });
  });
  const port = await listenOnLocalhost(server);
  const url = `http://127.0.0.1:${port}/`;
  const output: PreviewOutput = {
    command: "preview",
    ok: true,
    file: loaded.filePath,
    url,
    renderer: assets.renderer,
    summary
  };

  if (json) {
    writeJson(output);
  } else {
    writeStdout(`Kavio preview: ${url}\n`);
    writeStdout(`Composition: ${loaded.filePath}\n`);
    writeStdout(`Renderer: ${formatPreviewRendererStatus(assets.renderer)}\n`);
    writeStdout("Press Ctrl+C to stop the preview server.\n");
  }

  return 0;
}

async function runRender(parsed: ParsedArgs): Promise<number> {
  const file = parsed.file;
  if (file === undefined) {
    emitFailure(
      {
        command: "render",
        ok: false,
        errors: [cliError("CLI_FILE_REQUIRED", "", "Missing file argument for kavio render.", "Usage: kavio render <file>")]
      },
      parsed.json
    );
    return 1;
  }

  const loaded = await loadJson(file);
  if (!loaded.ok) {
    emitFailure({ command: "render", ok: false, errors: [loaded.error] }, parsed.json);
    return 1;
  }

  const rows = await resolveRenderRows(parsed);
  if (!rows.ok) {
    emitFailure({ command: "render", ok: false, errors: [rows.error] }, parsed.json);
    return 1;
  }

  const input: RenderBatchInput = { template: loaded.document as KavioDocument, rows: rows.rows };
  const codec = parsed.codec;
  if (codec !== undefined && Array.isArray(input.template?.exports)) {
    input.template = {
      ...input.template,
      exports: input.template.exports.map(preset =>
        parsed.exportName === undefined || parsed.exportName === preset?.name ? { ...preset, codec } : preset)
    };
  }
  if (parsed.exportName !== undefined) {
    input.presets = [parsed.exportName];
  }

  const options: RenderBatchOptions = {
    subtitleRoot: dirname(loaded.filePath),
    outDir: parsed.outDir ?? "renders",
    failFast: parsed.failFast,
    continueOnFrameError: parsed.continueOnFrameError
  };
  if (parsed.hybridStatic) options.hybridStatic = true;
  if (parsed.nativeCheckpoints) options.nativeCheckpoints = true;
  if (parsed.renderMode !== undefined) {
    options.renderMode = parsed.renderMode;
  }
  if (parsed.nativeTimeoutMs !== undefined) options.nativeTimeoutMs = parsed.nativeTimeoutMs;
  if (parsed.compositor !== undefined) options.compositor = parsed.compositor;
  if (parsed.decoder !== undefined) options.decoder = parsed.decoder;
  if (parsed.encoder !== undefined) {
    options.encoder = parsed.encoder;
  }
  if (parsed.concurrency !== undefined) {
    options.concurrency = parsed.concurrency;
  }
  if (parsed.captureParallelism !== undefined) {
    options.captureParallelism = parsed.captureParallelism;
  }

  let results;
  try {
    if (parsed.html !== undefined) {
      options.driver = await createLocalHtmlDriver(parsed.html, await htmlFileOptions(parsed));
    }
    results = await renderBatch(input, options);
  } catch (error) {
    emitFailure(
      {
        command: "render",
        ok: false,
        errors: [cliError("CLI_RENDER_FAILED", "", errorMessage(error), "Check export preset names and render inputs.")]
      },
      parsed.json
    );
    return 1;
  }

  const succeeded = results.filter((item) => item.result.ok).length;
  const ok = results.length > 0 && succeeded === results.length;

  if (parsed.json) {
    writeJson({
      command: "render",
      ok,
      total: results.length,
      succeeded,
      outputs: results.map((item) =>
        item.result.ok
          ? {
              id: item.id,
              outputName: item.outputName,
              ok: true,
              outputPath: item.result.outputPath,
              renderMode: item.result.timings.renderMode,
              ...(item.result.native && { native: item.result.native })
            }
          : { id: item.id, outputName: item.outputName, ok: false, errors: item.result.errors }
      )
    });
  } else {
    for (const item of results) {
      if (item.result.ok) {
        writeStdout(`Rendered ${item.result.outputPath} (${item.result.timings.renderMode})\n`);
      } else {
        writeStderr(`Failed ${item.outputName}:\n`);
        for (const error of item.result.errors) {
          const path = error.path.length > 0 ? ` at ${error.path}` : "";
          writeStderr(`  - [${error.code}]${path} ${error.message}\n`);
        }
      }
    }
    writeStdout(`${succeeded}/${results.length} renders succeeded.\n`);
  }

  return ok ? 0 : 1;
}

async function resolveRenderRows(
  parsed: ParsedArgs
): Promise<{ ok: true; rows: RenderBatchRow[] } | { ok: false; error: KavioError }> {
  if (parsed.batchFile !== undefined) {
    const batch = await loadJson(parsed.batchFile);
    if (!batch.ok) {
      return { ok: false, error: batch.error };
    }
    if (!Array.isArray(batch.document)) {
      return {
        ok: false,
        error: cliError("CLI_BATCH_INVALID", "", "Batch file must be a JSON array of prop rows.", 'Each row is { "id"?: string, "props"?: object }.')
      };
    }
    return { ok: true, rows: batch.document as RenderBatchRow[] };
  }

  if (parsed.propsFile !== undefined) {
    const props = await loadJson(parsed.propsFile);
    if (!props.ok) {
      return { ok: false, error: props.error };
    }
    if (typeof props.document !== "object" || props.document === null || Array.isArray(props.document)) {
      return {
        ok: false,
        error: cliError("CLI_PROPS_INVALID", "", "Props file must be a JSON object.", 'Provide { "propName": value, ... }.')
      };
    }
    const propValues = props.document as NonNullable<RenderBatchRow["props"]>;
    return { ok: true, rows: [{ props: propValues }] };
  }

  return { ok: true, rows: [{}] };
}

async function loadJson(file: string): Promise<{ ok: true } & LoadedJson | { ok: false; error: KavioError }> {
  const filePath = resolve(process.cwd(), file);

  try {
    const source = await readFile(filePath, "utf8");

    try {
      return { ok: true, filePath, document: JSON.parse(source) as unknown };
    } catch (error) {
      return {
        ok: false,
        error: cliError(
          "CLI_JSON_PARSE_FAILED",
          filePath,
          `Failed to parse JSON: ${errorMessage(error)}`,
          "Check the file for invalid JSON syntax."
        )
      };
    }
  } catch (error) {
    return {
      ok: false,
      error: cliError(
        "CLI_FILE_READ_FAILED",
        filePath,
        `Failed to read file: ${errorMessage(error)}`,
        "Check that the path exists and is readable."
      )
    };
  }
}

async function loadPreviewAssets(): Promise<PreviewAssets> {
  try {
    const { browserRendererSource, coreSource } = await loadBrowserRendererSources();

    return {
      browserRendererSource,
      coreSource,
      renderer: {
        available: true,
        mode: "browser-renderer"
      }
    };
  } catch (error) {
    return {
      renderer: {
        available: false,
        mode: "placeholder",
        reason: `Browser renderer package output is not available: ${errorMessage(error)}`
      }
    };
  }
}

function listenOnLocalhost(server: Server): Promise<number> {
  return new Promise((resolveListen, rejectListen) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      if (isListenAddress(address)) {
        resolveListen(address.port);
        return;
      }

      rejectListen(new Error("Preview server did not return a TCP address."));
    });
  });
}

function isListenAddress(value: unknown): value is { port: number } {
  return isRecord(value) && typeof value.port === "number";
}

async function servePreviewRequest(
  request: IncomingMessage,
  response: ServerResponse,
  document: KavioDocument,
  summary: InspectSummary,
  assets: PreviewAssets
): Promise<void> {
  const path = normalizeRequestPath(request.url);

  if (request.method !== undefined && request.method !== "GET" && request.method !== "HEAD") {
    sendText(response, 405, "Method not allowed.\n");
    return;
  }

  if (path === "/" || path === "/index.html") {
    sendHtml(response, renderPreviewHtml(summary, assets.renderer));
    return;
  }

  if (path === "/composition.json") {
    sendJson(response, document);
    return;
  }

  if (path === "/healthz") {
    sendJson(response, {
      ok: true,
      command: "preview",
      renderer: assets.renderer
    });
    return;
  }

  if (path === "/vendor/browser-renderer/index.js" && assets.browserRendererSource !== undefined) {
    sendJavaScript(response, assets.browserRendererSource);
    return;
  }

  if (path === "/vendor/core/index.js" && assets.coreSource !== undefined) {
    sendJavaScript(response, assets.coreSource);
    return;
  }

  sendText(response, 404, "Not found.\n");
}

function normalizeRequestPath(url: string | undefined): string {
  return (url ?? "/").split("?", 1)[0] ?? "/";
}

function inspectDocument(filePath: string, document: KavioDocument): InspectSummary {
  const fps = Number(document.composition.fps);
  const durationSeconds = fps > 0 ? document.composition.durationFrames / fps : 0;
  const composition: InspectSummary["composition"] = {
    width: document.composition.width,
    height: document.composition.height,
    fps,
    durationFrames: document.composition.durationFrames,
    durationSeconds
  };

  if (document.composition.background !== undefined) {
    composition.background = document.composition.background;
  }

  if (document.composition.colorSpace !== undefined) {
    composition.colorSpace = document.composition.colorSpace;
  }

  const directSupport = getDirectRenderSupport(document);
  return {
    file: filePath,
    version: document.version,
    composition,
    props: {
      count: document.props === undefined ? 0 : Object.keys(document.props).length
    },
    assets: {
      count: Object.keys(document.assets).length,
      types: countTypes(Object.values(document.assets))
    },
    layers: {
      count: document.layers.length,
      types: countTypes(document.layers)
    },
    masks: inspectMasks(document),
    tracks: {
      count: document.tracks === undefined ? 0 : document.tracks.length,
      clipCount: document.tracks === undefined ? 0 : document.tracks.reduce((total, track) => total + track.clips.length, 0),
      transitionWindows: compileTransitionOverlapWindows(document.tracks).map((window) => {
        const direct = getDirectTransitionSupport(window.transition);
        return {
          trackId: window.trackId,
          previousClipId: window.previousClipId,
          previousLayerId: window.previousLayerId,
          nextClipId: window.nextClipId,
          nextLayerId: window.nextLayerId,
          startFrame: window.startFrame,
          endFrame: window.endFrame,
          durationFrames: window.durationFrames,
          transitionType: window.transition.type,
          renderSupport: {
            browser: { supported: true as const },
            ffmpegDirect: direct.ok ? { supported: true as const, filter: direct.filter } : { supported: false as const, reason: direct.reason }
          }
        };
      })
    },
    audio: {
      count: document.audio === undefined ? 0 : document.audio.length
    },
    exports: {
      count: document.exports.length,
      names: document.exports.map((entry, index) => readName(entry) ?? `export-${index + 1}`)
    },
    renderBackends: inspectRenderBackends(document),
    nativeRender: getNativeRenderSupport(document),
    directRender: directSupport.ok
      ? {
          eligible: true,
          recommendedMode: "ffmpeg-direct",
          reason: "Eligible for FFmpeg-direct rendering; use --render-mode ffmpeg-direct to skip browser capture."
        }
      : {
          eligible: false,
          recommendedMode: "browser-overlay",
          reason: `Use browser-overlay because FFmpeg-direct is unavailable${directSupport.layerId === undefined ? "" : ` at layer "${directSupport.layerId}"`}: ${directSupport.reason}.`
        }
  };
}

function inspectMasks(document: KavioDocument): MaskSummary {
  const summary: MaskSummary = {
    count: 0,
    shapeCount: 0,
    assetMasks: [],
    proceduralMasks: [],
    invertedCount: 0
  };

  for (const layer of document.layers) {
    const mask = layer.mask;
    if (!mask) {
      continue;
    }

    summary.count += 1;
    if (mask.invert === true) {
      summary.invertedCount += 1;
    }

    switch (mask.source.kind) {
      case "shape":
        summary.shapeCount += 1;
        break;
      case "asset":
        summary.assetMasks.push(withResolution({
          layerId: layer.id,
          asset: mask.source.asset,
          mode: mask.source.mode ?? "alpha"
        }, mask.source.resolution));
        break;
      case "procedural":
        summary.proceduralMasks.push(withResolution({
          layerId: layer.id,
          type: mask.source.type,
          seed: mask.source.seed,
          ...(mask.source.direction === undefined ? {} : { direction: mask.source.direction })
        }, mask.source.resolution));
        break;
    }
  }

  return summary;
}

function withResolution<T extends MaskAssetSummary | ProceduralMaskSummary>(
  summary: Omit<T, "width" | "height">,
  resolution: { width: number; height: number } | undefined
): T {
  return (
    resolution === undefined
      ? summary
      : {
          ...summary,
          width: resolution.width,
          height: resolution.height
        }
  ) as T;
}

function countTypes(items: readonly unknown[]): Record<string, number> {
  const counts: Record<string, number> = {};

  for (const item of items) {
    const type = readType(item) ?? "unknown";
    counts[type] = (counts[type] ?? 0) + 1;
  }

  return counts;
}

function readVersion(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.version !== "string") {
    return undefined;
  }

  return value.version;
}

function readType(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.type !== "string") {
    return undefined;
  }

  return value.type;
}

function readName(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.name !== "string") {
    return undefined;
  }

  return value.name;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function writeInspection(summary: InspectSummary): void {
  writeStdout(`Kavio composition: ${summary.file}\n`);
  writeStdout(`Version: ${summary.version}\n`);
  writeStdout(
    `Size: ${summary.composition.width}x${summary.composition.height} @ ${summary.composition.fps}fps\n`
  );
  writeStdout(
    `Duration: ${summary.composition.durationFrames} frames (${summary.composition.durationSeconds.toFixed(2)}s)\n`
  );
  writeStdout(`Props: ${summary.props.count}\n`);
  writeStdout(`Assets: ${summary.assets.count}${formatTypeCounts(summary.assets.types)}\n`);
  writeStdout(`Layers: ${summary.layers.count}${formatTypeCounts(summary.layers.types)}\n`);
  writeStdout(
    `Masks: ${summary.masks.count} (shape: ${summary.masks.shapeCount}, asset: ${summary.masks.assetMasks.length}, procedural: ${summary.masks.proceduralMasks.length}, inverted: ${summary.masks.invertedCount})\n`
  );
  for (const mask of summary.masks.assetMasks) {
    writeStdout(`  - asset ${mask.asset} on ${mask.layerId}, ${mask.mode}${formatResolution(mask.width, mask.height)}\n`);
  }
  for (const mask of summary.masks.proceduralMasks) {
    writeStdout(`  - procedural ${mask.type} on ${mask.layerId}, seed ${mask.seed}${formatResolution(mask.width, mask.height)}\n`);
  }
  writeStdout(`Tracks: ${summary.tracks.count} (${summary.tracks.clipCount} clips, ${summary.tracks.transitionWindows.length} transition windows)\n`);
  for (const window of summary.tracks.transitionWindows) {
    const direct = window.renderSupport.ffmpegDirect;
    writeStdout(
      `  - ${window.trackId}: ${window.previousClipId} -> ${window.nextClipId}, ${window.transitionType}, frames ${window.startFrame}-${window.endFrame - 1} (${direct.supported ? `FFmpeg ${direct.filter}` : "browser only"})\n`
    );
  }
  writeStdout(`Audio: ${summary.audio.count}\n`);
  writeStdout(
    `Direct render: ${summary.directRender.eligible ? "eligible" : "ineligible"} (${summary.directRender.recommendedMode}) — ${summary.directRender.reason}\n`
  );
  writeStdout(`Exports: ${summary.exports.count}\n`);

  for (const exportName of summary.exports.names) {
    writeStdout(`  - ${exportName}\n`);
  }
}

function formatResolution(width: number | undefined, height: number | undefined): string {
  return width === undefined || height === undefined ? "" : `, ${width}x${height}`;
}

function writeSocialMediaPresets(presets: readonly SocialMediaPresetDefinition[]): void {
  writeStdout("Kavio social media export presets:\n");
  for (const preset of presets) {
    writeStdout(
      `  ${preset.id.padEnd(24)} ${preset.label.padEnd(24)} ${String(preset.width).padStart(4)}x${String(preset.height).padEnd(4)} ${preset.aspectRatio.padEnd(4)} export: ${preset.defaultName}\n`
    );
  }
  writeStdout("\nUse `kavio presets <id>` to print a copy/pasteable export preset JSON object.\n");
  writeStdout("Use `kavio presets --json` to print the full machine-readable preset catalog.\n");
}

function findSocialMediaPreset(name: string): SocialMediaPresetDefinition | undefined {
  const normalized = normalizePresetName(name);
  return socialMediaPresets.find(
    (preset) => normalizePresetName(preset.id) === normalized || normalizePresetName(preset.defaultName) === normalized
  );
}

function normalizePresetName(value: string): string {
  return value.trim().toLowerCase().replaceAll(/[\s_]+/g, "-");
}

function renderPreviewHtml(summary: InspectSummary, renderer: PreviewRendererStatus): string {
  const frameCount = Math.max(1, summary.composition.durationFrames);
  const initialScale = Math.min(1, 720 / summary.composition.height, 960 / summary.composition.width);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Kavio Preview</title>
  ${renderer.available ? `<script type="importmap">{"imports":{"@kitsra/kavio-core":"/vendor/core/index.js"}}</script>` : ""}
  <style>
    :root {
      color-scheme: dark;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #101820;
      color: #f5f7fa;
    }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      grid-template-columns: minmax(260px, 320px) 1fr;
    }
    aside {
      border-right: 1px solid #26313d;
      padding: 20px;
      background: #151f29;
    }
    main {
      display: grid;
      place-items: center;
      min-width: 0;
      padding: 24px;
    }
    h1 {
      margin: 0 0 16px;
      font-size: 20px;
      font-weight: 650;
    }
    dl {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 8px 12px;
      margin: 0 0 18px;
      font-size: 13px;
    }
    dt {
      color: #a7b3c0;
    }
    dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .status {
      border: 1px solid #334150;
      padding: 12px;
      background: #101820;
      font-size: 13px;
      line-height: 1.45;
    }
    .viewport {
      display: grid;
      place-items: center;
      max-width: 100%;
      overflow: auto;
    }
    #stage {
      width: ${summary.composition.width}px;
      height: ${summary.composition.height}px;
      transform: scale(${initialScale});
      transform-origin: center;
      background: #0b0f14;
      box-shadow: 0 24px 80px rgba(0, 0, 0, 0.45);
    }
    #placeholder {
      box-sizing: border-box;
      width: 100%;
      height: 100%;
      display: grid;
      align-content: center;
      justify-items: center;
      gap: 12px;
      padding: 32px;
      text-align: center;
      color: #d9e2ec;
      background:
        linear-gradient(90deg, rgba(255,255,255,.06) 1px, transparent 1px),
        linear-gradient(rgba(255,255,255,.06) 1px, transparent 1px),
        #0b0f14;
      background-size: 48px 48px;
    }
    code {
      color: #b7f7d5;
    }
    @media (max-width: 760px) {
      body {
        grid-template-columns: 1fr;
      }
      aside {
        border-right: 0;
        border-bottom: 1px solid #26313d;
      }
    }
  </style>
</head>
<body>
  <aside>
    <h1>Kavio Preview</h1>
    <dl>
      <dt>File</dt><dd>${escapeHtml(summary.file)}</dd>
      <dt>Version</dt><dd>${escapeHtml(summary.version)}</dd>
      <dt>Size</dt><dd>${summary.composition.width}x${summary.composition.height}</dd>
      <dt>Frames</dt><dd>${summary.composition.durationFrames} @ ${summary.composition.fps}fps</dd>
      <dt>Layers</dt><dd>${summary.layers.count}${escapeHtml(formatTypeCounts(summary.layers.types))}</dd>
      <dt>Assets</dt><dd>${summary.assets.count}${escapeHtml(formatTypeCounts(summary.assets.types))}</dd>
    </dl>
    <div class="status" id="status">${escapeHtml(formatPreviewRendererStatus(renderer))}</div>
  </aside>
  <main>
    <div id="transport"></div>
    <div class="viewport">
      <div id="stage">
        <div id="placeholder">
          <strong>Preview shell ready</strong>
          <span>Loaded ${frameCount} frame${frameCount === 1 ? "" : "s"} from <code>/composition.json</code>.</span>
        </div>
      </div>
    </div>
  </main>
  <script type="application/json" id="kavio-summary">${escapeHtml(JSON.stringify(summary))}</script>
  ${
    renderer.available
      ? `<script type="module">
const status = document.getElementById("status");
const stage = document.getElementById("stage");
try {
  const composition = await fetch("/composition.json").then((response) => response.json());
  const { createBrowserPreviewController } = await import("/vendor/browser-renderer/index.js");
  const player = createBrowserPreviewController({ root: stage, controlsRoot: document.getElementById("transport"),
    onAudioError: (id, message) => { status.textContent = "Audio " + id + " · " + message; } });
  await player.loadComposition(composition);
  window.addEventListener("pagehide", () => player.destroy(), { once:true });
  status.textContent = Object.values(composition.assets).some(asset => asset.src === "/media/unavailable")
    ? "Some media is unavailable. Use declared local files inside the composition folder."
    : "Browser preview ready.";
} catch (error) {
  status.textContent = "Preview placeholder active. Browser renderer package output was found, but could not run in this shell: " + String(error instanceof Error ? error.message : error);
}
</script>`
      : ""
  }
</body>
</html>
`;
}

function formatPreviewRendererStatus(renderer: PreviewRendererStatus): string {
  if (renderer.available) {
    return "browser-renderer package output available";
  }

  return renderer.reason === undefined ? "placeholder preview shell" : `placeholder preview shell (${renderer.reason})`;
}

function sendHtml(response: ServerResponse, value: string): void {
  send(response, 200, "text/html; charset=utf-8", value);
}

function sendJson(response: ServerResponse, value: unknown): void {
  send(response, 200, "application/json; charset=utf-8", `${JSON.stringify(value, null, 2)}\n`);
}

function sendJavaScript(response: ServerResponse, value: string): void {
  send(response, 200, "text/javascript; charset=utf-8", value);
}

function sendText(response: ServerResponse, statusCode: number, value: string): void {
  send(response, statusCode, "text/plain; charset=utf-8", value);
}

function send(response: ServerResponse, statusCode: number, contentType: string, value: string): void {
  response.statusCode = statusCode;
  response.setHeader("content-type", contentType);
  response.setHeader("cache-control", "no-store");
  response.end(value);
}

function writeValidationErrors(title: string, filePath: string, validation: ValidationResult): void {
  writeStderr(`${title}: ${filePath}\n`);

  for (const error of validation.errors) {
    const path = error.path.length > 0 ? ` at ${error.path}` : "";
    const hint = error.hint === undefined ? "" : ` Hint: ${error.hint}`;
    writeStderr(`  - [${error.code}]${path} ${error.message}${hint}\n`);
  }
}

function emitFailure(failure: CliFailure, json: boolean): void {
  if (json) {
    writeJson(failure);
    return;
  }

  for (const error of failure.errors) {
    const hint = error.hint === undefined ? "" : `\n${error.hint}`;
    writeStderr(`${error.message}${hint}\n`);
  }
}

function cliError(code: string, path: string, message: string, hint?: string): KavioError {
  const error: KavioError = {
    code,
    severity: "error",
    message,
    path,
    stage: "io",
    retryable: false
  };

  if (hint !== undefined) {
    error.hint = hint;
  }

  return error;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function formatTypeCounts(counts: Record<string, number>): string {
  const entries = Object.entries(counts);

  if (entries.length === 0) {
    return "";
  }

  return ` (${entries.map(([type, count]) => `${type}: ${count}`).join(", ")})`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return character;
    }
  });
}

function helpText(): string {
  return `Kavio CLI

Usage:
  kavio --help
  kavio [--json] validate <file>
  kavio [--json] inspect <file>
  kavio [--json] migrate <file>
  kavio [--json] preview <file>
  kavio [--json] render <file> [render options]
  kavio [--json] presets [preset-id]
  kavio transcribe <video> [--out words.json] [--bind-source]
  kavio edit <video> [more videos...] --out <new-folder> [--help]
  kavio edit-history <edit.json> [--before 20] [--limit 20]
  kavio edit-commit <edit.json> --ops <commit.json>
  kavio edit-checkout <edit.json> --generation 1 --out <revision.json>
  kavio edit-inspect <edit.json> [--at <frame-or-timecode> | --cut-after <scene-id> [--delta-frames N]]
  kavio edit-identity <edit.json>
  kavio edit-analyze <edit.json> [--threshold 0.3] [--rttm turns.rttm | --channels host,guest] [--out analysis.json]
  kavio edit-reframe <edit.json> --revision <token> --out <portrait.json> [--vision] [--analysis analysis.json] [--config framing.json]
  kavio edit-suggest <edit.json> --revision <token> [--min-pause 0.8] [--padding 0.15] [--fillers um,uh] [--limit 50]
  kavio edit-excerpts <edit.json> --revision <token> --request-stdin [--analysis <report.json>]
  kavio edit-search <edit.json> --revision <token> --query <phrase> [--analysis analysis.json] [--speaker label] [--offset 0] [--limit 20]
  kavio edit-transcript <edit.json> --revision <token> [--offset 0] [--limit 50]
  kavio edit-apply <edit.json> --ops <request.json> (--dry-run [--audit-changes] | --out <revision.json>)
  kavio edit-review <edit.json> --serve [--proxy 0=preview.webm ...]
  kavio edit-review <edit.json> --out <review.html>
  kavio captions <edit.json> --out <composition.json>
  kavio edit-cache <edit.json> [--max-mb 512 [--apply]]
  kavio doctor [--require edit|render-video|render|transcribe|native] [--json]
  kavio storyboard <video> [--expected-sha256 digest] --out <new-folder> (--frames 0,15,30 | --project <edit.json> [--revision token]) [--max-edge 640]
  kavio audit-media <video> [--expected-sha256 digest]
  kavio audit <composition.json> [--export name] [--frames 0,15,30] [--inset 24]
  kavio otio-export <edit.json> --urls <urls.json> --out <new.otio>
  kavio otio-import <timeline.otio> --catalog <recordings.json> --out <new.json>
  kavio subtitles <file.srt|file.vtt|file.ass|cues.json> --fps 30 --out <new-file>
  kavio loudness <media>
  kavio scopes <video> [--frame 0] [--out <report.html>]
  kavio proxy <video> --out <proxy.mp4|proxy.webm> [--max-edge 960] [--input-color srgb-bt601|srgb-bt709]
  kavio proxy <video> --out <new-folder> --edges 640,960,1280 [--format mp4|webm] [--input-color srgb-bt601|srgb-bt709]
  kavio edit-render <edit.json> --out <cut.mp4> [--revision <token>] [--source-digest <digest>] [--private-cache] [--refresh] [--encoder software|videotoolbox] [--target-lufs -16] [--join-fade-ms 5] [--scene-renderer auto|browser-overlay]

Options:
  --json       Emit machine-readable JSON for CI and repair loops.
  -h, --help   Show this help.

Render options:
  --export <name>            Render one named export preset.
  --all-exports              Render every export preset (default).
  --props <file.json>        Prop values for a single render.
  --batch <file.json>        Array of prop rows -> rows x presets.
  --out <dir>                Output directory (default: renders).
  --concurrency <n>          Parallel jobs (default: 1).
  --capture-parallelism <n>  Parallel browser capture pages per job.
  --render-mode <mode>       auto, browser-overlay, ffmpeg-direct, or native.
  --codec <name>             Override selected exports with h264, hevc (h265), av1, vp9, or prores.
  --html <file>              Import an offline static HTML graphics plane.
  --html-assets <file>       JSON map from browser URLs to local asset paths.
  --html-blocks <file>       JSON map from reusable block names to local HTML paths.
  --native-checkpoints       Reuse verified native CPU ranges in the output directory (512 MiB raw limit).
  --hybrid-static            Capture browser-only static graphics once in native mode.
  --native-timeout-ms <ms>   Native frame generation deadline per job (default 120000, native or auto).
  --compositor <name>        cpu (default), metal (required) or prefer-metal (allow CPU) (--render-mode native).
  --decoder <name>           software (default), software-prefetch or videotoolbox (native macOS, H.264 or eligible HEVC, standalone HEVC requires tagged SDR Main).
  --encoder <name>           software (default) or videotoolbox (macOS h264 or hevc).
  --fail-fast                Abort the batch on first job failure.
  --continue-on-frame-error  Tolerate per-frame capture failures.

Commands:
  validate     Validate a Kavio composition JSON file.
  inspect      Print a composition summary.
  migrate      Write the latest-schema JSON document to stdout.
  preview      Start a local browser preview server.
  render       Render a composition to MP4 (browser capture + FFmpeg).
  presets      List social media export presets or print one export JSON object.
`;
}

function writeJson(value: unknown): void {
  writeStdout(`${JSON.stringify(value, null, 2)}\n`);
}

function writeStdout(value: string): void {
  process.stdout.write(value);
}

function writeStderr(value: string): void {
  process.stderr.write(value);
}

void main(process.argv.slice(2))
  .then((exitCode) => {
    process.exitCode = exitCode;
  })
  .catch((error: unknown) => {
    writeStderr(`Unexpected CLI failure: ${errorMessage(error)}\n`);
    process.exitCode = 1;
  });
