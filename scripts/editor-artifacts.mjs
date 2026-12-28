// Detached signatures cover the exact manifest bytes. Trust must come from outside the bundle.
import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const packages = ["schema","core","builder","browser-renderer","render-worker","ffmpeg","render","cli","mcp"];
const digest = data => createHash("sha256").update(data).digest("hex");

async function checkedFile(dir, file) {
  const path = join(dir,file);
  assert.ok((await lstat(path)).isFile(), "Expected regular file "+file);
  return readFile(path);
}

function pythonArchives({inventory, pythonWheel, pythonSha256}) {
  // Earlier manifests recorded only the ZIP digest and carried no Python files.
  if (pythonWheel === undefined) return [];
  const version = inventory.find(entry=>entry.name==="cli")?.version;
  assert.match(version,/^[0-9]+\.[0-9]+\.[0-9]+$/);
  assert.equal(pythonWheel.version,version+".dev0");
  assert.equal(pythonWheel.file,`kitsra_kavio_editor-${version}.dev0-py3-none-any.whl`);
  assert.match(pythonWheel.sha256,/^[a-f0-9]{64}$/);
  assert.match(pythonSha256,/^[a-f0-9]{64}$/);
  return [pythonWheel,{file:"client.zip",sha256:pythonSha256}];
}

export async function writeArtifacts(dir, source, evidence) {
  await mkdir(dir,{mode:0o700});
  for (const {file} of evidence.inventory) assert.match(file,/^[a-zA-Z0-9._-]+\.tgz$/);
  for (const {file,sha256} of [...evidence.inventory,...pythonArchives(evidence)]) {
    const archive = await checkedFile(source,file);
    assert.equal(digest(archive),sha256,"Archive changed during smoke");
    await writeFile(join(dir,file),archive,{flag:"wx"});
  }
  await writeFile(join(dir,"manifest.json"),JSON.stringify({format:"kavio-editor-v1",...evidence},null,2)+"\n",{flag:"wx"});
}

export async function verifyArtifacts(dir, trustedKey, signature) {
  const bytes = await checkedFile(dir,"manifest.json");
  const key = createPublicKey(trustedKey);
  assert.equal(key.asymmetricKeyType,"ed25519");
  assert.ok(verify(null,bytes,key,signature),"Invalid manifest signature");
  const manifest = JSON.parse(bytes);
  assert.equal(manifest.format,"kavio-editor-v1");
  assert.match(manifest.source.commit,/^[a-f0-9]{40,64}$/);
  assert.match(manifest.source.lockSha256,/^[a-f0-9]{64}$/);
  assert.equal(typeof manifest.source.dirty,"boolean");
  assert.deepEqual(manifest.inventory.map(entry=>entry.name),packages);
  const expected = ["manifest.json"];
  for (const {file,name,version} of manifest.inventory) {
    assert.equal(file,`kitsra-kavio-${name}-${version}.tgz`);
    assert.match(file,/^[a-zA-Z0-9._-]+\.tgz$/);
  }
  for (const {file,sha256} of [...manifest.inventory,...pythonArchives(manifest)]) {
    assert.equal(digest(await checkedFile(dir,file)),sha256,"Checksum mismatch for "+file);
    expected.push(file);
  }
  assert.deepEqual((await readdir(dir)).sort(),expected.sort(),"Unexpected bundle contents");
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir,key,signature] = process.argv.slice(2);
  if (!signature) throw Error("Usage: node scripts/editor-artifacts.mjs DIR TRUSTED_PUBLIC_KEY.pem SIGNATURE");
  const manifest = await verifyArtifacts(dir,await readFile(key),await readFile(signature));
  assert.equal(manifest.source.dirty,false,"Local modifications present. Reject for release.");
  console.log(JSON.stringify({verified:true,source:manifest.source,inventory:manifest.inventory,pythonWheel:manifest.pythonWheel}));
}
