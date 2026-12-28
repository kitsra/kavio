import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import type { KavioCaptionCue, KavioDocument } from "@kitsra/kavio-schema";
import { importSubtitles } from "./subtitles.js";

const maxBytes = 4 * 1024 * 1024;

/** Materialize local sidecars once before backend selection. No implicit working-directory access. */
export async function resolveCaptionFiles(document: KavioDocument, root?: string): Promise<KavioDocument> {
  const layers = document.layers.slice();
  const cache = new Map<string, {cues:KavioCaptionCue[]; bytes:number}>();
  let base: string | undefined;
  let remaining = maxBytes;
  let cueCount = 0;
  for (const [index, layer] of layers.entries()) {
    if (layer.type !== "caption" || layer.source.kind === "inline") continue;
    const source = layer.source;
    const asset = document.assets[source.asset];
    const label = `layers[${index}].source (${source.asset})`;
    if (asset?.type !== "subtitle") throw new Error(`${label} requires a subtitle asset or inline cues.`);
    if (!root) throw new Error(`${label} needs an explicit subtitleRoot for local file access.`);
    const format = extname(asset.src).slice(1).toLowerCase();
    if ((format !== "srt" && format !== "vtt") || (source.kind !== "asset" && format !== source.kind))
      throw new Error(`${label} needs a matching .srt or .vtt file.`);
    base ??= await realpath(root);
    const file = await realpath(resolve(base, asset.src));
    const rel = relative(base, file);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep) || extname(file).toLowerCase() !== "." + format)
      throw new Error(`${label} must resolve to a matching subtitle file inside subtitleRoot.`);
    let entry = cache.get(file);
    if (!entry) {
      const info = await stat(file);
      if (!info.isFile() || info.size > remaining)
        throw new Error(`${label} requires regular subtitle files totaling at most 4 MiB.`);
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const actual = await handle.stat();
        if (actual.dev !== info.dev || actual.ino !== info.ino || actual.size !== info.size)
          throw new Error(`${label} changed while opening.`);
        const bytes = new Uint8Array(info.size + 1);
        let offset = 0;
        while (offset < bytes.length) {
          const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        if (offset !== info.size) throw new Error(`${label} changed while reading.`);
        const text = new TextDecoder("utf-8", {fatal:true}).decode(bytes.subarray(0,offset));
        entry = {cues: importSubtitles(text,format,document.composition.fps).cues, bytes:offset};
        cache.set(file,entry);
      } finally {
        await handle.close();
      }
    }
    remaining -= entry.bytes;
    if (remaining < 0) throw new Error(`${label} exceeds 4 MiB of resolved subtitle sources.`);
    const {cues} = entry;
    cueCount += cues.length;
    if (cueCount > 10_000) throw new Error(`${label} exceeds 10,000 resolved file cues per composition.`);
    layers[index] = {...layer, source:{kind:"inline", cues}};
  }
  return cache.size ? {...document, layers} : document;
}
