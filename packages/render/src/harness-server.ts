import { streamPreviewMedia, type PreviewMediaFile } from "./preview-media.js";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { getCanvasDimensions } from "@kitsra/kavio-core";
import { createRenderHarnessHtml } from "@kitsra/kavio-browser-renderer";
import type { KavioAssetDefinition, KavioDocument } from "@kitsra/kavio-schema";

/** Resolve from the render package, which declares both runtime dependencies. */
export async function loadBrowserRendererSources(): Promise<{ coreSource: string; browserRendererSource: string }> {
  const [coreSource, browserRendererSource] = await Promise.all([
    readFile(new URL(import.meta.resolve("@kitsra/kavio-core")), "utf8"),
    readFile(new URL(import.meta.resolve("@kitsra/kavio-browser-renderer")), "utf8")
  ]);
  return { coreSource, browserRendererSource };
}

export interface RenderHarnessServer {
  url: string;
  close(): Promise<void>;
}

export interface CreateRenderHarnessServerOptions {
  composition: KavioDocument;
}

/**
 * Tiny localhost static server that feeds the headless render harness page to
 * Chromium: the shared harness HTML, `/composition.json`, and the vendored
 * `@kitsra/kavio-core` and `@kitsra/kavio-browser-renderer` ESM bundles.
 */
export async function createRenderHarnessServer(
  options: CreateRenderHarnessServerOptions
): Promise<RenderHarnessServer> {
  const { composition, assets } = await prepareHarnessComposition(options.composition);
  const dimensions = getCanvasDimensions(composition.composition);
  const html = createRenderHarnessHtml({
    width: dimensions.width,
    height: dimensions.height,
    fps: composition.composition.fps,
    durationFrames: composition.composition.durationFrames
  });
  const compositionJson = `${JSON.stringify(composition)}\n`;

  const { coreSource, browserRendererSource } = await loadBrowserRendererSources();

  const server = createServer((request, response) => {
    handleRequest(request, response, { html, compositionJson, coreSource, browserRendererSource, assets });
  });

  const port = await listenOnLocalhost(server);

  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => closeServer(server)
  };
}

interface HarnessAssets {
  html: string;
  compositionJson: string;
  coreSource: string;
  browserRendererSource: string;
  assets: Map<string, PreviewMediaFile>;
}

function handleRequest(request: IncomingMessage, response: ServerResponse, assets: HarnessAssets): void {
  const path = (request.url ?? "/").split("?", 1)[0] ?? "/";

  if (path === "/" || path === "/index.html") {
    send(response, 200, "text/html; charset=utf-8", assets.html);
    return;
  }

  if (path === "/composition.json") {
    send(response, 200, "application/json; charset=utf-8", assets.compositionJson);
    return;
  }

  if (path === "/vendor/core/index.js") {
    send(response, 200, "text/javascript; charset=utf-8", assets.coreSource);
    return;
  }

  if (path === "/vendor/browser-renderer/index.js") {
    send(response, 200, "text/javascript; charset=utf-8", assets.browserRendererSource);
    return;
  }

  const assetId = assetIdFromPath(path);
  if (assetId !== null) {
    const asset = assets.assets.get(assetId);
    if (asset === undefined) {
      send(response, 404, "text/plain; charset=utf-8", "Not found.\n");
      return;
    }
    void streamPreviewMedia(asset, request, response).catch(() => response.destroy());
    return;
  }

  send(response, 404, "text/plain; charset=utf-8", "Not found.\n");
}

function send(response: ServerResponse, statusCode: number, contentType: string, value: string): void {
  response.statusCode = statusCode;
  response.setHeader("content-type", contentType);
  response.setHeader("cache-control", "no-store");
  response.end(value);
}

async function prepareHarnessComposition(composition: KavioDocument) {
  const assets = new Map<string, PreviewMediaFile>();
  const clone = JSON.parse(JSON.stringify(composition)) as KavioDocument;

  for (const [assetId, asset] of Object.entries(clone.assets)) {
    const localPath = localAssetPath(asset.src);
    if (localPath === null) {
      continue;
    }

    const servedId = encodeURIComponent(assetId);
    const info = await stat(localPath).catch(() => undefined);
    if (info?.isFile()) {
      assets.set(servedId, { file: localPath, mime: contentTypeForPath(localPath, asset), dev: info.dev, ino: info.ino });
    }
    asset.src = `/assets/${servedId}`;
  }

  return { composition: clone, assets };
}

function localAssetPath(src: string): string | null {
  if (src.startsWith("/")) {
    return src;
  }

  if (src.startsWith("file://")) {
    try {
      return decodeURIComponent(new URL(src).pathname);
    } catch {
      return null;
    }
  }

  return null;
}

function assetIdFromPath(path: string): string | null {
  if (!path.startsWith("/assets/")) {
    return null;
  }
  return path.slice("/assets/".length);
}

function contentTypeForPath(path: string, asset: KavioAssetDefinition): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".png")) {
    return "image/png";
  }
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
    return "image/jpeg";
  }
  if (lower.endsWith(".webp")) {
    return "image/webp";
  }
  if (lower.endsWith(".svg")) {
    return "image/svg+xml";
  }
  if (lower.endsWith(".mp4")) {
    return "video/mp4";
  }
  if (lower.endsWith(".webm")) {
    return "video/webm";
  }
  if (lower.endsWith(".wav")) {
    return "audio/wav";
  }
  if (lower.endsWith(".mp3")) {
    return "audio/mpeg";
  }
  if (lower.endsWith(".woff2")) {
    return "font/woff2";
  }
  if (lower.endsWith(".woff")) {
    return "font/woff";
  }
  return asset.type === "font" ? "font/woff2" : "application/octet-stream";
}

function listenOnLocalhost(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address !== null && typeof address === "object" && typeof address.port === "number") {
        resolve(address.port);
        return;
      }
      reject(new Error("Harness server did not return a TCP address."));
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}
