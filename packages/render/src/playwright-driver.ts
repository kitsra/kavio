import { env } from "node:process";
import { isExecutableFile } from "./binaries.js";
import { inspectDom, type HtmlFinding } from "./html-layout.js";
import type { HtmlAssetMap, HtmlTimelineClock, TrustedHtmlPage } from "./html-composition.js";
import { Buffer } from "node:buffer";
import {
  createBrowserViewport,
  createPngFrameCapture,
  DEFAULT_CHROMIUM_LAUNCH_OPTIONS,
  type BrowserDriver,
  type BrowserFrameCapture,
  type BrowserFrameCaptureOptions,
  type BrowserOpenOptions,
  type BrowserViewport
} from "@kitsra/kavio-render-worker";
import type { KavioDocument } from "@kitsra/kavio-schema";
import { renderError } from "./errors.js";
import { createRenderHarnessServer, type RenderHarnessServer } from "./harness-server.js";

// Minimal structural view of the Playwright API surface we use. Playwright is
// loaded via a non-literal dynamic import so its own `.d.ts` (which requires
// @types/node) is never pulled into this no-@types/node project.
interface PlaywrightPage {
  goto(url: string, options?: { timeout?: number; waitUntil?: "domcontentloaded" }): Promise<unknown>;
  evaluate(expression: string): Promise<unknown>;
  setContent(html: string): Promise<unknown>;
  waitForFunction(expression: string, arg?: unknown, options?: { timeout?: number }): Promise<unknown>;
  screenshot(options?: { type?: "png"; omitBackground?: boolean }): Promise<Uint8Array>;
  close(): Promise<void>;
}

interface PlaywrightCdpSession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

interface LocalRoute {
  request(): { url(): string };
  fulfill(options: { status: number; contentType: string; body: Uint8Array; headers: Record<string, string> }): Promise<void>;
  abort(): Promise<void>;
}

interface PlaywrightContext {
  route?(pattern: string, callback: (route: LocalRoute) => Promise<void>): Promise<void>;
  newPage(): Promise<PlaywrightPage>;
  newCDPSession(page: PlaywrightPage): Promise<PlaywrightCdpSession>;
  close(): Promise<void>;
}

interface PlaywrightBrowser {
  newContext(options?: { offline?: boolean; serviceWorkers?: "block"; viewport?: { width: number; height: number }; deviceScaleFactor?: number }): Promise<PlaywrightContext>;
  version(): string;
  close(): Promise<void>;
}

interface PlaywrightChromium {
  launch(options?: { headless?: boolean; args?: readonly string[]; executablePath?: string }): Promise<PlaywrightBrowser>;
}

interface PlaywrightModule {
  chromium: PlaywrightChromium;
}

async function loadChromium(): Promise<PlaywrightChromium> {
  const specifier = "playwright";
  try {
    const mod = (await import(specifier)) as unknown as PlaywrightModule;
    return mod.chromium;
  } catch {
    throw renderError({
      code: "BINARY_MISSING",
      stage: "render",
      message: "Playwright (bundled Chromium) is not available.",
      hint: "Install render browser binaries with 'corepack pnpm run install:render-browsers'."
    });
  }
}

export interface PlaywrightDriverOptions {
  /** Snapshot created by createLocalHtmlDriver. */
  localHtml?: HtmlAssetMap;
  deviceScaleFactor?: number;
  readyTimeoutMs?: number;
  executablePath?: string;
  /** Render deterministic body markup for a frame instead of using Kavio's DOM harness. */
  renderHtmlFrame?: HtmlFrameRenderer;
  /** CSS installed once for custom HTML frame rendering. */
  htmlStyles?: string;
  /** Internal trusted-SDK local HTML hook; static imports never set this. */
  trustedHtmlTimeline?: TrustedHtmlTimeline;
  /** Internal marker for locally inlined inert HTML block frame windows. */
  localHtmlBlocks?: boolean;
}

export type HtmlFrameRenderer = (frame: number, composition: KavioDocument) => string | Promise<string>;

export interface TrustedHtmlTimeline {
  setup?: (page: TrustedHtmlPage) => void | Promise<void>;
  seek: (page: TrustedHtmlPage, clock: Readonly<HtmlTimelineClock>) => void | Promise<void>;
  timeoutMs?: number;
}

/** Worker-local Chromium pool. Each driver still owns an isolated context and harness. */
export class PlaywrightSession {
  private readonly browsers: Promise<PlaywrightBrowser>[] = [];
  private launches = 0;
  private closed = false;

  constructor(
    private readonly options: PlaywrightDriverOptions = {},
    private readonly launcher: () => Promise<PlaywrightBrowser> = () => launchBrowser(options.executablePath),
    private readonly singleProcess = false
  ) {}

  get launchCount(): number {
    return this.launches;
  }

  createDriver(): PlaywrightDriver {
    if (this.closed) {
      throw new Error("PlaywrightSession.createDriver called after close().");
    }
    return new PlaywrightDriver(this.options, this);
  }

  async browser(index: number): Promise<PlaywrightBrowser> {
    if (this.closed) {
      throw new Error("PlaywrightSession browser requested after close().");
    }
    if (this.singleProcess) index = 0;
    let browser = this.browsers[index];
    if (browser === undefined) {
      browser = this.launcher().then((launched) => {
        this.launches += 1;
        return launched;
      });
      this.browsers[index] = browser;
    }
    return browser;
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    const browsers = await Promise.allSettled(this.browsers);
    const closes = await Promise.allSettled(
      browsers.flatMap((result) => result.status === "fulfilled" ? [result.value.close()] : [])
    );
    const failure = closes.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failure !== undefined) {
      throw failure.reason;
    }
  }
}

/**
 * Concrete BrowserDriver backed by Playwright + bundled Chromium. Launches with
 * the deterministic flags, serves the headless harness page, and captures one
 * transparent PNG per frame. Real binaries are exercised only in the gated e2e.
 */
export class PlaywrightDriver implements BrowserDriver {
  private context: PlaywrightContext | null = null;
  private page: PlaywrightPage | null = null;
  private cdp: PlaywrightCdpSession | null = null;
  private server: RenderHarnessServer | null = null;
  private viewport: BrowserViewport | null = null;
  private readonly deviceScaleFactor: number;
  private readonly readyTimeoutMs: number;
  private readonly renderHtmlFrame: HtmlFrameRenderer | undefined;
  private readonly htmlStyles: string;
  private readonly localHtml: HtmlAssetMap | undefined;
  private readonly trustedHtmlTimeline: TrustedHtmlTimeline | undefined;
  private readonly localHtmlBlocks: boolean;
  private readonly executablePath: string | undefined;
  private readonly sharedSession: PlaywrightSession | undefined;
  private session: PlaywrightSession | null = null;
  private forkIndex = 1;
  private observedLaunches = 0;
  private composition: KavioDocument | null = null;

  /** Chromium version string, available after open() for render metadata. */
  chromiumVersion: string | null = null;

  constructor(options: PlaywrightDriverOptions = {}, session?: PlaywrightSession) {
    this.deviceScaleFactor = options.deviceScaleFactor ?? 1;
    this.readyTimeoutMs = options.readyTimeoutMs ?? 30_000;
    if (options.localHtml && options.renderHtmlFrame) throw new Error("Choose a static HTML project or a frame callback.");
    this.localHtml = options.localHtml;
    this.trustedHtmlTimeline = options.trustedHtmlTimeline;
    this.localHtmlBlocks = options.localHtmlBlocks === true;
    if (this.localHtmlBlocks && !this.localHtml) throw new Error("HTML block windows require an isolated local HTML page.");
    if (this.trustedHtmlTimeline && !this.localHtml) throw new Error("Trusted HTML timelines require an isolated local HTML page.");
    if (this.trustedHtmlTimeline && (!Number.isFinite(this.trustedHtmlTimeline.timeoutMs ?? 5_000) || (this.trustedHtmlTimeline.timeoutMs ?? 5_000) <= 0))
      throw new Error("Choose a positive trusted HTML timeline timeout.");
    this.renderHtmlFrame = options.renderHtmlFrame;
    this.htmlStyles = options.htmlStyles ?? "";
    this.executablePath = options.executablePath;
    this.sharedSession = session;
  }

  /** Chromium launches observed by this driver's session, for non-wall-clock timing diagnostics. */
  get browserLaunches(): number {
    return this.session?.launchCount ?? this.sharedSession?.launchCount ?? this.observedLaunches;
  }

  /** A separate Kavio stage in the same browser for interleaved graphics. */
  createSibling(): PlaywrightDriver {
    if (!this.usesKavioRenderHarness || !this.session) throw new Error("Open a Kavio stage before requesting a sibling.");
    return this.session.createDriver();
  }

  /** True when frames come from Kavio's stage, which can paint an opaque composition background. */
  get usesKavioRenderHarness(): boolean {
    return this.renderHtmlFrame === undefined && !this.localHtml;
  }

  async open(composition: KavioDocument, options: BrowserOpenOptions = {}): Promise<void> {
    const viewport = options.viewport ?? createBrowserViewport(composition, this.deviceScaleFactor);
    this.viewport = viewport;
    const fps = composition.exports.length === 1 ? composition.exports[0]?.fps : undefined;
    this.composition = !this.usesKavioRenderHarness && fps !== undefined
      ? { ...composition, composition: { ...composition.composition, fps } }
      : composition;

    this.session = this.sharedSession ?? new PlaywrightSession({
      deviceScaleFactor: this.deviceScaleFactor,
      readyTimeoutMs: this.readyTimeoutMs,
      ...(this.executablePath && { executablePath: this.executablePath })
    });
    this.forkIndex = 1;
    const browser = await this.session.browser(0);
    this.chromiumVersion = browser.version();
    this.context = await browser.newContext({
        ...(this.localHtml && { offline: true, serviceWorkers: "block" as const }),
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: viewport.deviceScaleFactor
    });
    try {
      this.page = await this.context.newPage();

      if (this.localHtml) {
        await openLocalHtml(this.context, this.page, this.localHtml, this.trustedHtmlTimeline, this.readyTimeoutMs);
      } else if (this.renderHtmlFrame === undefined) {
        this.server = await createRenderHarnessServer({ composition });
        await this.page.goto(this.server.url);
        await this.page.waitForFunction("window.__kavioReady === true", undefined, { timeout: this.readyTimeoutMs });
      } else {
        await this.page.setContent(createHtmlShell(this.htmlStyles));
      }
      this.cdp = await createFastScreenshotSession(this.context, this.page);
    } catch (error) {
      const failedContext = this.context;
      this.context = null;
      this.page = null;
      this.cdp = null;
      await failedContext?.close();
      throw error;
    }
  }

  async renderFrame(frame: number, options: BrowserFrameCaptureOptions = {}): Promise<BrowserFrameCapture> {
    if (this.page === null || this.viewport === null) {
      throw renderError({
        code: "RENDER_FRAME_FAILED",
        stage: "render",
        message: "PlaywrightDriver.renderFrame called before open()."
      });
    }

    const prepareFrame = this.localHtml
      ? () => prepareHtmlFrame(this.page!, undefined, this.readyTimeoutMs, frame, this.composition!.composition.fps, this.trustedHtmlTimeline, this.localHtmlBlocks)
      : this.renderHtmlFrame === undefined ? undefined
      : () => prepareHtmlFrame(this.page!, this.renderHtmlFrame!(frame, this.composition!), this.readyTimeoutMs, frame, this.composition!.composition.fps);
    return renderFrameOnPage(this.page, this.cdp, this.viewport, frame, options, prepareFrame);
  }

  /** Inspect the last sampled offline HTML frame without advancing its clock. */
  async inspectHtmlLayout(frame: number): Promise<HtmlFinding[]> {
    if (!this.localHtml || !this.page || !Number.isSafeInteger(frame)) throw new Error("Open an offline HTML page before inspection.");
    return await this.page.evaluate(`(${inspectDom.toString()})(${frame})`) as HtmlFinding[];
  }

  /**
   * Open a sibling context against this driver's harness server. The session
   * assigns one retained Chromium process per capture worker because Chromium
   * serializes screenshot capture inside one process.
   */
  async fork(): Promise<BrowserDriver> {
    const { server, session, viewport, composition } = this;
    if (session === null || viewport === null || composition === null || (this.usesKavioRenderHarness && server === null)) {
      throw renderError({
        code: "RENDER_FAILED",
        stage: "render",
        message: "PlaywrightDriver.fork called before open()."
      });
    }
    const browserIndex = this.forkIndex;
    this.forkIndex += 1;
    const browser = await session.browser(browserIndex);
    let context: PlaywrightContext | null = null;
    try {
      context = await browser.newContext({
        ...(this.localHtml && { offline: true, serviceWorkers: "block" as const }),
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: viewport.deviceScaleFactor
      });
      const page = await context.newPage();
      if (this.localHtml) {
        await openLocalHtml(context, page, this.localHtml, this.trustedHtmlTimeline, this.readyTimeoutMs);
      } else if (this.renderHtmlFrame === undefined) {
        await page.goto(server!.url);
        await page.waitForFunction("window.__kavioReady === true", undefined, { timeout: this.readyTimeoutMs });
      } else {
        await page.setContent(createHtmlShell(this.htmlStyles));
      }
      const cdp = await createFastScreenshotSession(context, page);
      return new PlaywrightForkDriver(
        context,
        page,
        cdp,
        viewport,
        this.readyTimeoutMs,
        composition.composition.fps,
        Boolean(this.localHtml),
        this.trustedHtmlTimeline,
        this.localHtmlBlocks,
        this.renderHtmlFrame === undefined
          ? undefined
          : (frame) => this.renderHtmlFrame!(frame, composition)
      );
    } catch (error) {
      await context?.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    const context = this.context;
    const server = this.server;
    const session = this.session;
    this.context = null;
    this.page = null;
    this.server = null;
    this.viewport = null;
    this.session = null;
    this.composition = null;

    const jobCleanup = await Promise.allSettled([
      ...(context === null ? [] : [context.close()]),
      ...(server === null ? [] : [server.close()])
    ]);
    let failure = jobCleanup.find((result): result is PromiseRejectedResult => result.status === "rejected")?.reason;
    if (session !== null) {
      this.observedLaunches = session.launchCount;
    }
    if (session !== null && this.sharedSession === undefined) {
      try {
        await session.close();
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) {
      throw failure;
    }
  }
}

/** Fork of a PlaywrightDriver: an isolated context on a session worker browser. */
class PlaywrightForkDriver implements BrowserDriver {
  constructor(
    private readonly context: PlaywrightContext,
    private readonly page: PlaywrightPage,
    private readonly cdp: PlaywrightCdpSession | null,
    private readonly viewport: BrowserViewport,
    private readonly readyTimeoutMs: number,
    private readonly fps: number,
    private readonly localHtml: boolean,
    private readonly trustedHtmlTimeline: TrustedHtmlTimeline | undefined,
    private readonly localHtmlBlocks: boolean,
    private readonly renderHtmlFrame?: (frame: number) => string | Promise<string>
  ) {}

  async open(): Promise<void> {
    throw renderError({
      code: "RENDER_FAILED",
      stage: "render",
      message: "Forked Playwright drivers are already open."
    });
  }

  async renderFrame(frame: number, options: BrowserFrameCaptureOptions = {}): Promise<BrowserFrameCapture> {
    const prepareFrame = this.localHtml
      ? () => prepareHtmlFrame(this.page, undefined, this.readyTimeoutMs, frame, this.fps, this.trustedHtmlTimeline, this.localHtmlBlocks)
      : this.renderHtmlFrame === undefined ? undefined
      : () => prepareHtmlFrame(this.page, this.renderHtmlFrame!(frame), this.readyTimeoutMs, frame, this.fps);
    return renderFrameOnPage(this.page, this.cdp, this.viewport, frame, options, prepareFrame);
  }

  async close(): Promise<void> {
    await this.context.close();
  }
}

export interface BrowserSession {
  readonly driver: BrowserDriver;
  readonly chromiumVersion: string | null;
  close(): Promise<void>;
}

/** Share one lazy Chromium process across sequential renders and their isolated capture contexts. */
export function createBrowserSession(options: PlaywrightDriverOptions = {}): BrowserSession {
  const session = new PlaywrightSession(options, undefined, true);
  const driver = session.createDriver();
  return {
    driver,
    get chromiumVersion() { return driver.chromiumVersion; },
    close: () => session.close()
  };
}

async function launchBrowser(executablePath = env.KAVIO_CHROMIUM_PATH): Promise<PlaywrightBrowser> {
  // Playwright may allocate profile directories before rejecting a missing override.
  if (executablePath && !(await isExecutableFile(executablePath))) {
    throw renderError({
      code: "BINARY_MISSING",
      stage: "render",
      message: "The configured Chromium executable is missing or cannot be executed.",
      hint: "Correct executablePath or KAVIO_CHROMIUM_PATH, or remove the override to use Playwright Chromium."
    });
  }
  const chromium = await loadChromium();
  try {
    return await chromium.launch({
      headless: DEFAULT_CHROMIUM_LAUNCH_OPTIONS.headless,
      args: DEFAULT_CHROMIUM_LAUNCH_OPTIONS.args,
      ...(executablePath && { executablePath })
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (missingBrowserExecutable(message)) {
      throw renderError({
        code: "BINARY_MISSING",
        stage: "render",
        message: "Playwright Chromium is not installed for Kavio rendering.",
        hint: "Install render browser binaries with 'corepack pnpm run install:render-browsers'."
      });
    }
    throw renderError({
      code: "RENDER_FAILED",
      stage: "render",
      message: `Failed to launch Playwright Chromium: ${message}`
    });
  }
}

/**
 * Prepare a raw CDP screenshot session: the transparent-background override is
 * applied once here instead of per page.screenshot() call, and captures use
 * Page.captureScreenshot with optimizeForSpeed (fastest PNG compression level;
 * identical decoded pixels, so encoded outputs stay deterministic). Returns
 * null when CDP is unavailable so capture falls back to page.screenshot().
 */
async function createFastScreenshotSession(
  context: PlaywrightContext,
  page: PlaywrightPage
): Promise<PlaywrightCdpSession | null> {
  try {
    const session = await context.newCDPSession(page);
    await session.send("Emulation.setDefaultBackgroundColorOverride", {
      color: { r: 0, g: 0, b: 0, a: 0 }
    });
    return session;
  } catch {
    return null;
  }
}

// Some desktop Chromium builds return backing-surface pixels through raw CDP.
// Once observed, keep that page on Playwright's viewport-aware capture path.
const viewportFallback = new WeakSet<PlaywrightCdpSession>();
function matchesViewport(bytes: Uint8Array, viewport: BrowserViewport): boolean {
  if (bytes.byteLength < 24) return false;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return header.getUint32(16) === Math.round(viewport.width * viewport.deviceScaleFactor) &&
    header.getUint32(20) === Math.round(viewport.height * viewport.deviceScaleFactor);
}

async function renderFrameOnPage(
  page: PlaywrightPage,
  cdp: PlaywrightCdpSession | null,
  viewport: BrowserViewport,
  frame: number,
  options: BrowserFrameCaptureOptions,
  prepareFrame?: () => Promise<void>
): Promise<BrowserFrameCapture> {
  const omitBackground = options.omitBackground ?? true;
  const evaluateStart = performance.now();
  if (prepareFrame === undefined) {
    await page.evaluate(`window.__kavio.renderFrame(${frame})`);
  } else {
    await prepareFrame();
  }
  const screenshotStart = performance.now();
  let bytes: Uint8Array;
  if (cdp !== null && omitBackground && !viewportFallback.has(cdp)) {
    const result = (await cdp.send("Page.captureScreenshot", {
      format: "png",
      optimizeForSpeed: true
    })) as { data: string };
    bytes = Buffer.from(result.data, "base64");
    if (!matchesViewport(bytes, viewport)) {
      viewportFallback.add(cdp);
      bytes = await page.screenshot({ type: "png", omitBackground });
    }
  } else {
    bytes = await page.screenshot({ type: "png", omitBackground });
  }
  if (!matchesViewport(bytes, viewport)) {
    throw renderError({
      code: "RENDER_FRAME_FAILED", stage: "render",
      message: "Chromium returned a screenshot that does not match the requested viewport."
    });
  }
  const screenshotEnd = performance.now();

  return createPngFrameCapture({
    frame,
    bytes,
    viewport,
    omitBackground,
    timing: { evaluateMs: screenshotStart - evaluateStart, screenshotMs: screenshotEnd - screenshotStart }
  });
}

async function openLocalHtml(
  context: PlaywrightContext,
  page: PlaywrightPage,
  files: HtmlAssetMap,
  timeline: TrustedHtmlTimeline | undefined,
  readyTimeoutMs: number
): Promise<void> {
  if (!context.route) throw new Error("Local HTML requires browser request interception.");
  const origin = "https://kavio.invalid";
  const missing = new Set<string>();
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    const file = url.origin === origin ? files.get(url.pathname) : undefined;
    if (!file) {
      if (url.pathname !== "/favicon.ico") missing.add(url.pathname);
      return route.abort();
    }
    // Playwright requires Buffer for binary route responses, including in-memory assets.
    const body = Buffer.from(file.body);
    await route.fulfill({ status: 200, contentType: file.contentType, body, headers: {
      "Content-Security-Policy": `default-src 'none'; script-src ${timeline ? "'self'" : "'none'"}; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; base-uri 'none'; form-action 'none'; connect-src 'none'; media-src 'none'`,
      "X-Content-Type-Options": "nosniff"
    } });
  });
  await page.goto(origin + "/index.html", { timeout: readyTimeoutMs, waitUntil: "domcontentloaded" });
  if (missing.size) throw new Error("Undeclared local HTML assets: " + [...missing].join(", "));
  if (timeline?.setup) await runTrustedTimelineCallback("setup", page, guardedPage => timeline.setup!(guardedPage), timeline.timeoutMs ?? readyTimeoutMs);
}

async function prepareHtmlFrame(
  page: PlaywrightPage,
  markup: string | Promise<string> | undefined,
  readyTimeoutMs: number,
  frame: number,
  fps: number,
  timeline?: TrustedHtmlTimeline,
  localBlocks = false
): Promise<void> {
  const body = await markup;
  if (body !== undefined) await page.evaluate(`document.body.innerHTML = ${JSON.stringify(body)}`);
  // Force style resolution before querying animations. Seek every page and
  // fork independently so capture order and wall time cannot advance CSS.
  await page.evaluate(`(() => {
    if (${localBlocks ? "true" : "false"}) for (const block of document.querySelectorAll("[data-kavio-block-window]")) {
      const start = Number(block.getAttribute("data-kavio-block-start"));
      const end = Number(block.getAttribute("data-kavio-block-end"));
      block.hidden = ${frame} < start || ${frame} >= end;
      // Author CSS can override the default display rule for [hidden].
      if (block.hidden) block.style.setProperty("display", "none", "important");
      else block.style.removeProperty("display");
    }
    document.body.getBoundingClientRect();
    for (const animation of document.getAnimations()) {
      const target = animation.effect?.target;
      const block = ${localBlocks ? "true" : "false"} && target instanceof Element ? target.closest("[data-kavio-block-window]") : null;
      const start = block ? Number(block.getAttribute("data-kavio-block-start")) : 0;
      animation.pause();
      animation.currentTime = ${JSON.stringify(frame * 1000 / fps)} - (${localBlocks ? "true" : "false"} && block ? start * ${JSON.stringify(1000 / fps)} : 0);
    }
  })()`);
  if (timeline) {
    const clock: HtmlTimelineClock = Object.freeze({ frame, fps, seconds: frame / fps });
    await runTrustedTimelineCallback("seek", page, guardedPage => timeline.seek(guardedPage, clock), timeline.timeoutMs ?? readyTimeoutMs);
  }
  await page.waitForFunction("document.fonts.status === 'loaded'", undefined, { timeout: readyTimeoutMs });
  await page.waitForFunction("Array.from(document.images).every((image) => image.complete)", undefined, {
    timeout: readyTimeoutMs
  });
  await page.evaluate(`(() => {
    const broken = Array.from(document.images).find(image => image.naturalWidth === 0);
    if (broken) throw new Error("Unable to decode HTML frame image: " + broken.src.slice(0, 256));
    const failed = Array.from(document.fonts).find(font => font.status === "error");
    if (failed) throw new Error("Unable to load HTML frame font: " + failed.family);
  })()`);
}

async function runTrustedTimelineCallback(
  phase: "setup" | "seek",
  page: TrustedHtmlPage,
  callback: (guardedPage: TrustedHtmlPage) => void | Promise<void>,
  timeoutMs: number
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  const guardedPage: TrustedHtmlPage = {
    evaluate(expression) {
      if (!active) return Promise.reject(new Error(`Trusted HTML timeline ${phase} callback expired.`));
      return page.evaluate(expression);
    }
  };
  try {
    await Promise.race([
      Promise.resolve().then(() => callback(guardedPage)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Trusted HTML timeline ${phase} timed out after ${timeoutMs}ms.`)), timeoutMs);
      })
    ]);
  } finally {
    active = false;
    if (timer !== undefined) clearTimeout(timer);
  }
}

function createHtmlShell(styles: string): string {
  const safeStyles = styles.replaceAll("</style", "<\\/style");
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}${safeStyles}</style></head><body></body></html>`;
}

function missingBrowserExecutable(message: string): boolean {
  return message.includes("Executable doesn't exist") || message.includes("playwright install");
}
