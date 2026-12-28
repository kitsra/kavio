import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packages, verifyArtifacts, writeArtifacts } from "../editor-artifacts.mjs";

test("detached signature pins manifest, ordered inventory and exact archives", async t => {
  const temp = await mkdtemp(join(tmpdir(),"artifact-test-"));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const bundle = join(temp,"bundle");
  const inventory = [];
  for (const name of packages) {
    const file = "kitsra-kavio-"+name+"-1.0.0.tgz";
    await writeFile(join(temp,file),name);
    inventory.push({file,name,version:"1.0.0",sha256:createHash("sha256").update(name).digest("hex")});
  }
  const source = {commit:"a".repeat(40),lockSha256:"b".repeat(64),dirty:false};
  await writeArtifacts(bundle,temp,{inventory,source});
  await assert.rejects(writeArtifacts(bundle,temp,{inventory,source}),{code:"EEXIST"});
  const manifest = join(bundle,"manifest.json");
  const bytes = await readFile(manifest);
  const {publicKey,privateKey} = generateKeyPairSync("ed25519");
  const signature = sign(null,bytes,privateKey);
  const pem = publicKey.export({format:"pem",type:"spki"});
  const check = () => verifyArtifacts(bundle,pem,signature);
  assert.deepEqual((await check()).inventory,inventory);
  await assert.rejects(verifyArtifacts(bundle,pem,sign(null,bytes,generateKeyPairSync("ed25519").privateKey)),/Invalid manifest signature/);
  await writeFile(manifest,bytes+" ");
  await assert.rejects(check(),/Invalid manifest signature/);
  await writeFile(manifest,bytes);
  const extra = join(bundle,"extra.tgz");
  await writeFile(extra,"extra");
  await assert.rejects(check(),/Unexpected bundle contents/);
  await rm(extra);
  const first = join(bundle,inventory[0].file);
  await writeFile(first,"changed");
  await assert.rejects(check(),/Checksum mismatch/);
  await rm(first);
  await symlink(join(temp,inventory[0].file),first);
  await assert.rejects(check(),/Expected regular file/);
});

test("signed Python candidates bind both archives to the CLI version", async t => {
  const temp = await mkdtemp(join(tmpdir(),"python-artifacts-"));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const archive = async file => {
    await writeFile(join(temp,file),file);
    return {file,sha256:createHash("sha256").update(file).digest("hex")};
  };
  const inventory = await Promise.all(packages.map(async name=>({
    name,version:"1.2.3",...await archive("kitsra-kavio-"+name+"-1.2.3.tgz")
  })));
  const source = {commit:"a".repeat(40),lockSha256:"b".repeat(64),dirty:true};
  const pythonWheel = {version:"1.2.3.dev0",...await archive("kitsra_kavio_editor-1.2.3.dev0-py3-none-any.whl")};
  const pythonSha256 = (await archive("client.zip")).sha256;
  const evidence = {source,inventory,pythonWheel,pythonSha256};
  const bundle = join(temp,"bundle");
  await writeArtifacts(bundle,temp,evidence);
  const {publicKey,privateKey} = generateKeyPairSync("ed25519");
  const pem = publicKey.export({format:"pem",type:"spki"});
  const signature = sign(null,await readFile(join(bundle,"manifest.json")),privateKey);
  const verify = () => verifyArtifacts(bundle,pem,signature);
  assert.deepEqual((await verify()).pythonWheel,pythonWheel);
  for (const file of [pythonWheel.file,"client.zip"]) {
    const path = join(bundle,file);
    await writeFile(path,"modified");
    await assert.rejects(verify(),/Checksum mismatch/);
    await rm(path);
    await assert.rejects(verify(),{code:"ENOENT"});
    await symlink(join(temp,file),path);
    await assert.rejects(verify(),/Expected regular file/);
    await rm(path);
    await writeFile(path,file);
  }
  for (const [field,value] of [["version","1.2.4.dev0"],["file","../client.zip"]]) {
    await assert.rejects(writeArtifacts(join(temp,field),temp,{
      ...evidence,pythonWheel:{...pythonWheel,[field]:value}
    }),{code:"ERR_ASSERTION"});
  }
  await writeFile(join(temp,pythonWheel.file),"swapped");
  await assert.rejects(writeArtifacts(join(temp,"changed"),temp,evidence),/Archive changed/);
});
