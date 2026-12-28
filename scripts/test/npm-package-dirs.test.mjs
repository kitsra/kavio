import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("publish injects npm readmes alongside Python without masking a missing npm manifest", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "kavio-readmes-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../sync-package-readmes.mjs", import.meta.url));
  const run = () => execFileSync(process.execPath, [cli, "--write"], { cwd, stdio: "pipe" });
  const dir = join(cwd, "packages");
  await mkdir(join(dir, "python"), { recursive: true });
  await writeFile(join(dir, "python/kavio_editor.py"), "");
  await mkdir(join(dir, "cli"));
  const file = join(dir, "cli/package.json");
  await writeFile(file, JSON.stringify({name:"@kitsra/kavio-cli"}));
  await writeFile(join(dir, "cli/README.md"), "# CLI");
  run();
  assert.equal(JSON.parse(await readFile(file, "utf8")).readme, "# CLI");
  await rm(file);
  assert.throws(run, /ENOENT/);
});
