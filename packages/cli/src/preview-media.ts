import { realpath, stat } from "node:fs/promises";
import { dirname, extname, relative, resolve, isAbsolute, sep } from "node:path";
import type { PreviewMediaFile } from "@kitsra/kavio-render";
export { streamPreviewMedia } from "@kitsra/kavio-render";
import type { KavioDocument } from "@kitsra/kavio-schema";

const types: Record<string,string> = {
  ".mp4":"video/mp4", ".mov":"video/quicktime", ".webm":"video/webm", ".m4v":"video/mp4",
  ".wav":"audio/wav", ".mp3":"audio/mpeg", ".m4a":"audio/mp4", ".aac":"audio/aac",
  ".ogg":"audio/ogg", ".flac":"audio/flac", ".opus":"audio/ogg",
  ".jpg":"image/jpeg", ".jpeg":"image/jpeg", ".png":"image/png", ".gif":"image/gif", ".webp":"image/webp",
  ".woff":"font/woff", ".woff2":"font/woff2", ".ttf":"font/ttf", ".otf":"font/otf"
};
export async function previewMedia(input: KavioDocument, file: string) {
  const root = await realpath(dirname(file));
  const document = structuredClone(input);
  const routes = new Map<string,PreviewMediaFile>();
  for (const asset of Object.values(document.assets)) {
    if (/^data:/i.test(asset.src)) continue;
    const candidate = resolve(root,asset.src);
    const mime = types[extname(candidate).toLowerCase()];
    // Never let an unresolved path turn into an arbitrary browser request.
    asset.src = "/media/unavailable";
    if (!mime) continue;
    const actual = await realpath(candidate).catch(()=>undefined);
    if (!actual) continue;
    const rel = relative(root,actual);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) continue;
    const info = await stat(actual).catch(()=>undefined);
    if (!info?.isFile() || !info.size) continue;
    asset.src = "/media/" + routes.size;
    routes.set(asset.src,{file:actual,mime,dev:info.dev,ino:info.ino});
  }
  return { document, routes };
}
