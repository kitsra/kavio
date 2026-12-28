import { open } from "node:fs/promises";
import { constants } from "node:fs";

interface MediaRequest { method?: string; headers: { range?: string } }
interface MediaResponse {
  statusCode: number;
  destroyed: boolean;
  setHeader(name: string, value: string): void;
  end(): void;
  destroy(): void;
  once(event: "close", callback: () => void): void;
}

export interface PreviewMediaFile { file: string; mime: string; dev: number; ino: number }

/** Serve a file from a trusted route table, checking the opened identity before streaming. */
export async function streamPreviewMedia(media: PreviewMediaFile, req: MediaRequest, res: MediaResponse) {
  const handle = await open(media.file, constants.O_RDONLY | constants.O_NONBLOCK).catch(()=>undefined);
  if (!handle) { res.statusCode=404; res.end(); return; }
  let transferred = false;
  try {
    const info = await handle.stat();
    const {size,dev,ino} = info;
    if (!info.isFile() || dev !== media.dev || ino !== media.ino || !size) { res.statusCode=404; res.end(); return; }
    const range = req.headers.range;
    let start = 0, end = size - 1;
    res.setHeader("accept-ranges","bytes");
    res.setHeader("cache-control","no-store");
    res.setHeader("x-content-type-options","nosniff");
    res.setHeader("cross-origin-resource-policy","same-origin");
    if (range !== undefined) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match?.[1]) {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end,Number(match[2]));
      } else if (match?.[2]) start = Math.max(0,size-Number(match[2]));
      else start = size;
      if (!Number.isSafeInteger(start) || start > end) {
        res.statusCode=416;
        res.setHeader("content-range","bytes */"+size);
        res.end();
        return;
      }
      res.statusCode=206;
      res.setHeader("content-range","bytes "+start+"-"+end+"/"+size);
    }
    res.setHeader("content-type",media.mime);
    res.setHeader("content-length",String(end-start+1));
    if (req.method === "HEAD") { res.end(); return; }
    if (res.destroyed) return;
    const stream = handle.createReadStream({start,end,autoClose:true});
    transferred = true;
    res.once("close",()=>stream.destroy());
    stream.once("error",()=>res.destroy());
    stream.pipe(res);
  } finally { if (!transferred) await handle.close(); }
}
