import { randomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { extname } from "node:path";
import { streamPreviewMedia } from "@kitsra/kavio-render";
import { reviewHtml, validateProject } from "./project.mjs";

const formats = new Map(Object.entries({
  ".mp4":"video/mp4", ".mov":"video/quicktime", ".m4v":"video/mp4", ".webm":"video/webm",
  ".wav":"audio/wav", ".mp3":"audio/mpeg", ".m4a":"audio/mp4", ".ogg":"audio/ogg",
  ".opus":"audio/ogg", ".flac":"audio/flac", ".aac":"audio/aac",
}));

// The CLI resolves the validated project's recording list before starting this
// read-only server. No request path is ever passed to the filesystem.
export async function serveReview(project, files, proxies = new Map()) {
  validateProject(project);
  if (files.length !== (project.sources?.length ?? 1)) throw new Error("Recording count mismatch.");
  const root = "/" + randomBytes(24).toString("hex") + "/";
  const routes = new Map();
  for (const [index,original] of files.entries()) {
    const proxy = proxies.get(index);
    const file = proxy?.file ?? original;
    const mime = formats.get(extname(file).toLowerCase());
    const info = await lstat(file);
    if (proxy && (proxy.dev !== info.dev || proxy.ino !== info.ino)) throw new Error("Proxy replaced before serving.");
    if (!mime || !info.isFile() || !info.size) throw new Error("Expected a regular local audio or video recording.");
    routes.set(root + "media/" + index, {file,mime,dev:info.dev,ino:info.ino});
  }
  const html = Buffer.from(await reviewHtml(project, [...routes.keys()], [...proxies.keys()]));
  let host;
  const server = createServer((req,res) => {
    res.setHeader("cache-control","no-store");
    res.setHeader("referrer-policy","no-referrer");
    res.setHeader("cross-origin-resource-policy","same-origin");
    res.setHeader("x-content-type-options","nosniff");
    res.setHeader("content-security-policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src 'self' blob:; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== "http://" + host)) {
      res.writeHead(403).end();
    } else if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405,{allow:"GET, HEAD"}).end();
    } else if (req.url === root) {
      res.writeHead(200,{"content-type":"text/html; charset=utf-8","content-length":html.length});
      res.end(req.method === "HEAD" ? undefined : html);
    } else if (routes.has(req.url)) {
      streamPreviewMedia(routes.get(req.url), req, res).catch(() => {
        if (res.headersSent) res.destroy();
        else res.writeHead(500).end();
      });
    } else res.writeHead(404).end();
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  host = "127.0.0.1:" + server.address().port;
  return {url:"http://" + host + root, close:() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  })};
}
