import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stageNative } from "./linux-native-input.mjs";

test("only an entirely absent Linux build selects portable qualification",async()=>{
  assert.deepEqual(await stageNative(".","arm64"),["KAVIO_MIGRATION_PORTABLE=1","KAVIO_NATIVE_BINARY="]);
  await assert.rejects(stageNative(".","arm64","foo"),/SHA256/);
  await assert.rejects(stageNative(".","arm64",undefined,"0".repeat(64)),/reviewed local build/);
});

test("stage matching bytes without executing them, reject mismatches before copying",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-stage-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,"input");
  const bytes=Buffer.alloc(64);
  const digest=()=>createHash("sha256").update(bytes).digest("hex");
  await writeFile(path,bytes);
  await assert.rejects(stageNative(dir,"arm64",path,digest()),/ELF64/);
  bytes.set([127,69,76,70,2,1,1]);
  bytes.writeUInt16LE(3,16);
  bytes.writeUInt16LE(183,18);
  await writeFile(path,bytes);
  await symlink(path,path+"-link");
  await assert.rejects(stageNative(dir,"arm64",path+"-link",digest()),/regular/);
  await assert.rejects(stageNative(dir,"arm64",path,"0".repeat(64)),/digest/);
  await assert.rejects(stageNative(dir,"amd64",path,digest()),/architectures/);
  assert.deepEqual(await stageNative(dir,"arm64",path,digest()),
    ["KAVIO_MIGRATION_PORTABLE=0","KAVIO_NATIVE_BINARY=/tmp/test/kavio-native"]);
  assert.deepEqual(await readFile(join(dir,"kavio-native")),bytes);
});
