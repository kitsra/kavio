import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

// Decode exactly the bytes checked, even if the caller replaces the source
// between ffprobe and FFmpeg. Never publish the private verification copy.
export async function withVerifiedMedia(source, expected, signal, inspect) {
  if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected))
    throw Object.assign(new Error("Expected the lowercase SHA-256 from the render result."), { code: "INVALID_EDIT" });
  signal?.throwIfAborted();
  const info = await stat(source);
  if (!info.isFile() || !Number.isSafeInteger(info.size) || !info.size)
    throw Object.assign(new Error("Expected a nonempty local export."), { code: "EXPORT_MISMATCH" });
  const dir = await mkdtemp(join(tmpdir(), "kavio-verify-"));
  try {
    const path = join(dir, "snapshot.mp4");
    const hash = createHash("sha256");
    let bytes = 0;
    await pipeline(createReadStream(source), async function* (chunks) {
      for await (const chunk of chunks) {
        bytes += chunk.length;
        if (bytes > info.size) throw mismatch();
        hash.update(chunk);
        yield chunk;
      }
    }, createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal });
    if (bytes !== info.size || hash.digest("hex") !== expected) throw mismatch();
    return await inspect(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function mismatch() {
  return Object.assign(new Error("Export differs from the render result. Locate the original output or render again."),
    { code: "EXPORT_MISMATCH" });
}
