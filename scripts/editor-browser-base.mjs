// Optional local rehearsal. Recover the exact bare OS layer without a registry
// request, Dockerfile, image build, package installation or a persistent tag.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const digest = value => "sha256:"+createHash("sha256").update(value).digest("hex");
const limit = 256 * 1024 * 1024;
const docker = (args, options={}) => execFileSync("docker",args,{timeout:120000,encoding:"utf8",...options}).trim();

export function readOsLayer(read, expected) {
  assert.match(expected,/^sha256:[a-f0-9]{64}$/);
  const manifest = JSON.parse(read("manifest.json"));
  assert.equal(manifest.length,1,"Expected a single-platform local image archive");
  const file = manifest[0].Layers[0];
  assert.match(file,/^blobs\/sha256\/[a-f0-9]{64}$/);
  const blob = read(file);
  assert.equal(digest(blob),"sha256:"+file.split("/").at(-1),"Unexpected OS blob");
  const layer = blob[0]===31 && blob[1]===139 ? gunzipSync(blob,{maxOutputLength:limit}) : blob;
  assert.equal(digest(layer),expected,"OS layer differs from the reviewed image");
  return layer;
}

export async function withLocalBrowserBase(donor, check) {
  assert.match(donor,/^sha256:[a-f0-9]{64}$/);
  const [image] = JSON.parse(docker(["image","inspect",donor]));
  assert.equal(image.Id,donor);
  assert.equal(image.Os,"linux");
  const dir = await mkdtemp(join(tmpdir(),"kavio-browser-base-"));
  const file = join(dir,"image.tar");
  try {
    docker(["image","save","-o",file,donor]);
    const layer = readOsLayer(name=>execFileSync("tar",["-xOf",file,name],{maxBuffer:limit,timeout:60000}),
      image.RootFS.Layers[0]);
    const label = "kavio.temporary="+randomUUID();
    const id = docker(["image","import","--platform","linux/"+image.Architecture,
      "--change","LABEL "+label,"-"],{input:layer});
    assert.match(id,/^sha256:[a-f0-9]{64}$/);
    // The unique label gives this run its own image even with concurrent checks.
    try {
      return await check(id);
    } finally {
      docker(["image","rm",id]);
    }
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}
