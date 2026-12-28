import { readdir } from "node:fs/promises";
import { join } from "node:path";

// Both metadata validation and publishing must inspect the same workspaces.
// Keep a missing manifest fatal except for the source-only Python client.
export async function npmPackageDirs(root) {
  const dirs = [];
  for (const entry of await readdir(join(root, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join("packages", entry.name);
    if (entry.name === "python") {
      const files = await readdir(join(root, dir));
      if (files.includes("kavio_editor.py") && !files.includes("package.json")) continue;
    }
    dirs.push(dir);
  }
  return dirs.sort();
}
