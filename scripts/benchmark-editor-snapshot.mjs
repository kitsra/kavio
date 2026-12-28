// Snapshot the built workspace so local rebuilds cannot change scene cache
// fingerprints between the forced, cached and partially modified renders.
import { cp, mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
assert.ok(process.argv[2],"Supply a fresh output directory");
const dest=resolve(process.argv[2]);
await mkdir(dest,{recursive:true});
const snapshot=join(dest,"workspace");
await mkdir(snapshot);
await writeFile(join(snapshot,"package.json"),JSON.stringify({private:true,type:"module"}));
await mkdir(join(snapshot,"node_modules/@kitsra"),{recursive:true});
for (const name of ["schema","builder","core","browser-renderer","ffmpeg","render-worker","render","cli"]) {
  const pkg=join("packages",name), target=join(snapshot,pkg);
  await mkdir(target,{recursive:true});
  for (const dir of ["package.json","dist",...(["render","cli"].includes(name)?["editor"]:[])])
    await cp(join(pkg,dir),join(target,dir),{recursive:true});
  await symlink(target,join(snapshot,"node_modules/@kitsra/kavio-"+name),"dir");
}
for (const name of ["playwright","ffmpeg-static"]) {
  await symlink(await realpath(join("packages/render/node_modules",name)),join(snapshot,"node_modules",name),"dir");
}
for (const path of ["bin/kavio.js","scripts/benchmark-editor.mjs"])
  await cp(path,join(snapshot,path));
const result=spawnSync(process.execPath,["scripts/benchmark-editor.mjs",dest,"--regression"],{cwd:snapshot,stdio:"inherit"});
if (result.error) throw result.error;
process.exitCode=result.status ?? 1;
