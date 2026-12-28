import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  PlaywrightDriver,
  type PlaywrightDriverOptions,
  type TrustedHtmlTimeline
} from "./playwright-driver.js";

export interface HtmlCompositionOptions {
  /** Browser-relative URLs mapped to trusted local files. No directory is served. */
  assets?: Record<string, string>;
  readyTimeoutMs?: number;
  executablePath?: string;
  /** Explicit inert block name to local HTML path map. Timings live on placeholders. */
  blocks?: Readonly<Record<string, string>>;
}

/** A deliberately small page surface for trusted SDK timeline callbacks. */
export interface TrustedHtmlPage {
  evaluate(expression: string): Promise<unknown>;
}

export interface HtmlTimelineClock {
  frame: number;
  fps: number;
  seconds: number;
}

export interface TrustedHtmlTimelineOptions extends HtmlCompositionOptions {
  /** Runs once in every isolated capture page after local HTML is loaded. */
  setup?: (page: TrustedHtmlPage) => void | Promise<void>;
  /** Runs for every requested frame in every isolated main or fork page. */
  seek: (page: TrustedHtmlPage, clock: Readonly<HtmlTimelineClock>) => void | Promise<void>;
  /** Per callback limit. Expiry rejects the render and revokes the page handle. Host work may continue. */
  timelineTimeoutMs?: number;
}

/**
 * Creates a seek callback for a GSAP-compatible paused timeline exposed on
 * `globalThis[name]`. GSAP itself is not bundled or loaded by Kavio.
 */
export function createGsapPausedTimelineSeek(name = "timeline"): TrustedHtmlTimelineOptions["seek"] {
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) throw new Error("Choose a simple global timeline name.");
  return async (page, clock) => {
    await page.evaluate(`(() => {
      const timeline = globalThis[${JSON.stringify(name)}];
      if (!timeline || typeof timeline.pause !== "function" || typeof timeline.time !== "function")
        throw new Error("Expected a paused GSAP-compatible timeline at ${name}.");
      timeline.pause();
      timeline.time(${JSON.stringify(clock.seconds)}, false);
    })()`);
  };
}

export type HtmlAssetMap = ReadonlyMap<string, { contentType: string; body: Uint8Array }>;

const mime: Record<string, string> = {
  css: "text/css", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf"
};

/** Static imports use an offline context. Active author code belongs in a
 * trusted renderHtmlFrame callback, never in the imported document. */
export async function createLocalHtmlDriver(path: string, options: HtmlCompositionOptions = {}): Promise<PlaywrightDriver> {
  if (options.blocks !== undefined && (options.blocks === null || typeof options.blocks !== "object" || Array.isArray(options.blocks)))
    throw new Error("HTML blocks must be an explicit name-to-local-path map.");
  return await createHtmlDriver(path, options, undefined, options.blocks !== undefined);
}

/**
 * SDK-only trusted local HTML mode. It remains offline and route-allowlisted,
 * but permits declared same-origin scripts and deterministic Node-side hooks.
 * CLI and MCP call createLocalHtmlDriver and cannot opt into this path.
 */
export async function createTrustedLocalHtmlDriver(
  path: string,
  options: TrustedHtmlTimelineOptions
): Promise<PlaywrightDriver> {
  if (options?.blocks !== undefined) throw new Error("HTML blocks require the static local HTML driver.");
  if (typeof options?.seek !== "function" || (options.setup !== undefined && typeof options.setup !== "function")) {
    throw new Error("Trusted HTML timelines require a seek function and an optional setup function.");
  }
  const timeline: TrustedHtmlTimeline = {
    seek: options.seek,
    ...(options.setup === undefined ? {} : { setup: options.setup }),
    ...(options.timelineTimeoutMs === undefined ? {} : { timeoutMs: options.timelineTimeoutMs })
  };
  return await createHtmlDriver(path, options, timeline, false);
}

async function createHtmlDriver(
  path: string,
  options: HtmlCompositionOptions,
  timeline: TrustedHtmlTimeline | undefined,
  blocksEnabled: boolean
): Promise<PlaywrightDriver> {
  const files = new Map<string, { contentType: string; body: Uint8Array }>();
  let total = 0;
  async function add(name: string, source: string, contentType: string) {
    const file = resolve(source);
    const info = await stat(file);
    if (!info.isFile() || (total += info.size) > 64 * 1024 * 1024) throw new Error("HTML imports require regular files totalling at most 64 MiB.");
    files.set("/" + name, { contentType, body: await readFile(file) });
  }
  await add("index.html", path, "text/html; charset=utf-8");
  let source = new TextDecoder().decode(files.get("/index.html")!.body);
  if (!timeline && (blocksEnabled || /<\/?kavio-block\b/i.test(source))) {
    source = await inlineHtmlBlocks(source, options.blocks ?? {}, () => total, size => { total += size; });
  }
  files.set("/index.html", { contentType: "text/html; charset=utf-8", body: new TextEncoder().encode(source) });
  if (!timeline && /<\s*(script|iframe|frame|object|embed|base|audio|video|canvas|form)\b|\son[a-z]+\s*=|<meta\b[^>]*http-equiv/i.test(source)) {
    throw new Error("Static HTML imports cannot contain scripts, event handlers, navigation, active embeds or timed media.");
  }
  for (const [name, file] of Object.entries(options.assets ?? {})) {
    const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
    const type = extension === "js" && timeline ? "text/javascript" : Object.hasOwn(mime, extension) ? mime[extension] : undefined;
    if (!type || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(name) || name.split("/").some(part => part === "." || part === "..")) {
      throw new Error(`Invalid or unsupported HTML asset name: ${name}`);
    }
    await add(name, file, type);
  }
  const driver: PlaywrightDriverOptions = { localHtml: files, ...(timeline && { trustedHtmlTimeline: timeline }), ...(blocksEnabled && { localHtmlBlocks: true }) };
  if (options.readyTimeoutMs !== undefined) driver.readyTimeoutMs = options.readyTimeoutMs;
  if (options.executablePath !== undefined) driver.executablePath = options.executablePath;
  return new PlaywrightDriver(driver);
}

const MAX_BLOCK_DEPTH = 16;
const MAX_BLOCKS = 128;
const MAX_BLOCK_BYTES = 8 * 1024 * 1024;
const blockName = /^[A-Za-z][\w.-]{0,63}$/;
const blockTag = /<kavio-block\s+([^>]*)>\s*<\/kavio-block\s*>/gi;

async function inlineHtmlBlocks(
  source: string,
  blocks: Readonly<Record<string, string>>,
  totalBytes: () => number,
  addBytes: (size: number) => void,
  stack: readonly string[] = [],
  count: { value: number } = { value: 0 },
  baseFrame = 0
): Promise<string> {
  if (stack.length > MAX_BLOCK_DEPTH) throw new Error(`HTML block nesting exceeds ${MAX_BLOCK_DEPTH} levels.`);
  if (/\sdata-kavio-block-(?:window|start|end)\s*=/i.test(source))
    throw new Error("HTML block timing attributes are reserved for generated windows.");
  // Iterate lazily so an oversized input cannot allocate a match array
  // proportional to the number of placeholders before the count check.
  const matches = source.matchAll(blockTag);
  function literal(fragment: string) {
    if (/<\/?kavio-block\b/i.test(fragment)) throw new Error("HTML block placeholders require a closing tag and name/start-frame/duration-frames attributes.");
    return fragment;
  }
  let output = "", cursor = 0;
  for (const match of matches) {
    output += literal(source.slice(cursor, match.index));
    cursor = match.index! + match[0].length;
    if (++count.value > MAX_BLOCKS) throw new Error(`HTML block count exceeds ${MAX_BLOCKS}.`);
    const attributes = parseBlockAttributes(match[1]!);
    const name = attributes.name;
    const startFrame = integerAttribute(attributes["start-frame"], "start-frame", name);
    const durationFrames = integerAttribute(attributes["duration-frames"], "duration-frames", name);
    if (!name || !blockName.test(name) || name === "constructor" || name === "toString" || !Object.hasOwn(blocks, name) || !blocks[name])
      throw new Error(`HTML block "${name ?? "(missing name)"}" is not declared in the block map.`);
    if (startFrame < 0 || durationFrames < 1) throw new Error(`HTML block "${name}" requires non-negative start-frame and positive duration-frames.`);
    if (stack.includes(name)) throw new Error(`HTML block cycle: ${[...stack, name].join(" -> ")}.`);
    const file = resolve(blocks[name]!);
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_BLOCK_BYTES || totalBytes() + info.size > 64 * 1024 * 1024)
      throw new Error(`HTML block "${name}" must be a regular local file within import size limits.`);
    addBytes(info.size);
    const absoluteStart = baseFrame + startFrame;
    const absoluteEnd = absoluteStart + durationFrames;
    if (!Number.isSafeInteger(absoluteEnd)) throw new Error(`HTML block "${name}" frame window exceeds the safe range.`);
    const nested = await inlineHtmlBlocks(extractHtmlBody(await readFile(file, "utf8")), blocks, totalBytes, addBytes, [...stack, name], count, absoluteStart);
    output += `<section data-kavio-block-window="${name}" data-kavio-block-start="${absoluteStart}" data-kavio-block-end="${absoluteEnd}">${nested}</section>`;
  }
  output += literal(source.slice(cursor));
  return output;
}

function parseBlockAttributes(value: string): Record<string, string> {
  const attributes: Record<string, string> = Object.create(null);
  const pattern = /([\w-]+)\s*=\s*(["'])([^"']*)\2(?:\s+|$)/gy;
  let cursor = 0;
  while (cursor < value.length) {
    const match = pattern.exec(value);
    if (!match) throw new Error("Expected quoted HTML block attributes.");
    const key = match[1]!.toLowerCase();
    if (!["name", "start-frame", "duration-frames"].includes(key) || Object.hasOwn(attributes, key))
      throw new Error(`Unknown or duplicate HTML block attribute "${key}".`);
    attributes[key] = match[3]!;
    cursor = pattern.lastIndex;
  }
  return attributes;
}

function integerAttribute(value: string | undefined, name: string, block: string | undefined): number {
  if (!/^(0|[1-9]\d*)$/.test(value ?? "")) throw new Error(`HTML block "${block ?? "(missing name)"}" requires integer ${name}.`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`HTML block "${block ?? "(missing name)"}" ${name} is outside the safe frame range.`);
  return parsed;
}

function extractHtmlBody(source: string): string {
  const body = /<body\b[^>]*>([\s\S]*)<\/body\s*>/i.exec(source);
  return body ? body[1]! : source;
}
