import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, utimes, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withCacheLock, manageCache } from "../editor/cache.mjs";

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "kavio-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("pruning defaults to a report and removes oldest complete entries only", async (t) => {
  const root = await setup(t);
  for (const name of ["a", "b", "c"]) {
    const path = join(root, name.repeat(64));
    await mkdir(path);
    for (const file of ["video.mp4", "audio.wav", "checksums.json"])
      await writeFile(join(path, file), "1234");
    if (name === "c") await writeFile(join(path, "notes.md"), "keep");
    await utimes(path, 1, name === "b" ? 10 : 1);
  }
  await symlink(join(root, "b".repeat(64)), join(root, "d".repeat(64)), "dir");
  assert.equal((await manageCache(root, { maxBytes: 12 })).selected, 1);
  assert.equal((await readdir(root)).length, 4);
  await assert.rejects(manageCache(root, { apply: true }), /max-mb/);
  const pruned = await manageCache(root, { maxBytes: 12, apply: true });
  assert.equal(pruned.removed, 1);
  assert.equal(pruned.remainingBytes, 12);
  assert.deepEqual(
    (await readdir(root)).sort(),
    ["b", "c", "d"].map((n) => n.repeat(64))
  );
});

test("a second writer waits until release and errors cannot strand a lock", async (t) => {
  const root = await setup(t);
  let queued;
  const order = [];
  await withCacheLock(root, async () => {
    await assert.rejects(
      withCacheLock(root, async () => assert.fail(), 0),
      /Cache busy/
    );
    queued = withCacheLock(root, async () => order.push("second"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    order.push("first");
  });
  await queued;
  assert.deepEqual(order, ["first", "second"]);
  await assert.rejects(
    withCacheLock(root, async () => {
      throw new Error("failed stage");
    }),
    /failed stage/
  );
  assert.deepEqual(await readdir(root), []);
});
