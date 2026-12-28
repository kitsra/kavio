import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Accept only an explicitly selected local build and its independently supplied
// digest. Never execute it on the host. Check the target against Docker's image.
export async function stageNative(dir,arch,path,digest) {
  if (path === undefined && digest === undefined) return ["KAVIO_MIGRATION_PORTABLE=1","KAVIO_NATIVE_BINARY="];
  assert.ok(path,"Set KAVIO_TEST_LINUX_NATIVE to the reviewed local build");
  assert.match(digest??"",/^[0-9a-f]{64}$/,"Set KAVIO_TEST_LINUX_NATIVE_SHA256");
  const info=await lstat(path);
  assert.ok(info.isFile() && info.size>=64 && info.size<=64*1024*1024,"Expected a regular native executable under 64 MiB");
  const bytes=await readFile(path);
  assert.equal(createHash("sha256").update(bytes).digest("hex"),digest,"Unexpected Linux renderer digest");
  assert.ok(bytes.subarray(0,7).equals(Buffer.from([127,69,76,70,2,1,1])) &&
    [2,3].includes(bytes.readUInt16LE(16)),"Expected a little-endian ELF64 executable");
  const machine = new Map([["arm64",183],["amd64",62]]).get(arch);
  assert.equal(bytes.readUInt16LE(18),machine,"Linux renderer and container architectures must match");
  await writeFile(join(dir,"kavio-native"),bytes,{mode:0o700,flag:"wx"});
  return ["KAVIO_MIGRATION_PORTABLE=0","KAVIO_NATIVE_BINARY=/tmp/test/kavio-native"];
}
