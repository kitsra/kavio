import { lstat, mkdir, open, readFile, readdir, rm, unlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

// Readers need their entries until the FFmpeg join finishes. Serialize mutations
// per project, including pruning, while allowing different projects to run in parallel.
export async function withCacheLock(cache, work, waitMs = 120000) {
  await mkdir(cache, { recursive: true });
  if (!(await lstat(cache)).isDirectory()) throw new Error("Cache must be a local directory, not a symlink.");
  const path = join(cache, ".writer.lock");
  const deadline = Date.now() + waitMs;
  let handle;
  while (!handle) {
    try {
      handle = await open(path, "wx", 0o600);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (Date.now() >= deadline) {
        const owner = await readFile(path, "utf8").catch(() => "unknown");
        throw new Error("Cache busy. Check writer PID " + owner + " before removing a stale lock: " + path);
      }
      await sleep(100);
    }
  }
  try {
    await handle.writeFile(String(process.pid));
    return await work();
  } finally {
    await handle.close();
    await unlink(path);
  }
}

export async function markUsed(folder) {
  const now = new Date();
  await utimes(folder, now, now);
}

// Unknown files, symlinks, partial entries and work directories are never pruned.
async function entries(cache) {
  const rows = [];
  for (const dir of await readdir(cache, { withFileTypes: true })) {
    if (dir.isFile() && /^mix-[0-9a-f]{64}-[0-9a-f]{64}\.m4a$/.test(dir.name)) {
      const path = join(cache, dir.name);
      const info = await lstat(path);
      rows.push({ path, bytes:info.size, lastUsed:info.mtimeMs });
      continue;
    }
    if (!dir.isDirectory() || !/^[0-9a-f]{64}$/.test(dir.name)) continue;
    const path = join(cache, dir.name);
    const files = await readdir(path, { withFileTypes: true });
    if (
      files.length !== 3 ||
      !files.every(
        (file) => file.isFile() && ["audio.wav", "video.mp4", "checksums.json"].includes(file.name)
      )
    )
      continue;
    const stats = await Promise.all(files.map((file) => lstat(join(path, file.name))));
    rows.push({ path, bytes: stats.reduce((n, s) => n + s.size, 0), lastUsed: (await lstat(path)).mtimeMs });
  }
  return rows.sort((a, b) => a.lastUsed - b.lastUsed);
}

export async function manageCache(cache, { maxBytes, apply = false } = {}) {
  if ((apply || maxBytes !== undefined) && (!Number.isSafeInteger(maxBytes) || maxBytes < 0))
    throw new Error("Specify a nonnegative cache size with --max-mb before pruning.");
  return withCacheLock(cache, async () => {
    const rows = await entries(cache);
    const bytes = rows.reduce((n, row) => n + row.bytes, 0);
    let remaining = bytes,
      selected = 0;
    for (const row of rows) {
      if (maxBytes === undefined || remaining <= maxBytes) break;
      if (apply) await rm(row.path, { recursive: true });
      remaining -= row.bytes;
      selected++;
    }
    return {
      entries: rows.length,
      bytes,
      selected,
      selectedBytes: bytes - remaining,
      removed: apply ? selected : 0,
      remainingBytes: apply ? remaining : bytes,
    };
  });
}
