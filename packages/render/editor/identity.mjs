import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { inspectEdit } from "./operations.mjs";

export async function checksum(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// Order and multiplicity matter. Paths and edit decisions do not.
export function sourceDigest(hashes) {
  return createHash("sha256").update(JSON.stringify(["kavio-sources-v1", ...hashes])).digest("hex");
}

// IDs survive corrections, scene edits and relocation. Equal timestamps and
// identical recordings need occurrence counters to remain unambiguous.
export async function editIdentity(project, paths) {
  project = structuredClone(project);
  const { revision } = inspectEdit(project);
  const sources = project.sources ?? [project];
  if (!Array.isArray(paths) || paths.length !== sources.length)
    throw new Error("Provide one media path per project source in source order.");
  const hashes = new Map(), copies = new Map(), collisions = new Map();
  const assets = [];
  for (const [sourceIndex, path] of [...paths].entries()) {
    if (!hashes.has(path)) hashes.set(path, await checksum(path));
    const sha256 = hashes.get(path);
    const occurrence = copies.get(sha256) ?? 0;
    copies.set(sha256, occurrence + 1);
    assets.push({ sourceIndex, sha256, occurrence });
  }
  const words = project.words.map(({ start, end }, index) => {
    let lo = 0, hi = sources.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (sources[mid].offset <= start) lo = mid;
      else hi = mid;
    }
    const offset = sources[lo].offset ?? 0;
    if (start >= offset + sources[lo].duration || end > offset + sources[lo].duration + 1e-6)
      throw new Error("Word " + index + " lies outside its recording.");
    const { sha256, occurrence } = assets[lo];
    const key = [sha256, occurrence, Math.round((start - offset) * 1e6), Math.round((end - offset) * 1e6)].join("/");
    const ordinal = collisions.get(key) ?? 0;
    collisions.set(key, ordinal + 1);
    const id = createHash("sha256").update("word-v1/" + key + "/" + ordinal).digest("hex");
    return { index, sourceIndex: lo, id };
  });
  return { version: 1, revision, sourceDigest: sourceDigest(assets.map(asset => asset.sha256)), assets, words };
}
