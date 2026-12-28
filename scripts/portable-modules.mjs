// Reproduce only the selected runtime dependency closures from the existing
// pnpm virtual store. Preserve version-specific links and never resolve packages
// over the network. The guest has no access to the host's node_modules.
import assert from "node:assert/strict";
import { cp, mkdir, readdir, realpath, symlink } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

export async function portableModules(repo,destination,entries) {
  const store = await realpath(join(repo,"node_modules/.pnpm"));
  const copied = new Set();
  async function stage(source,link) {
    const target = await realpath(source);
    const path = relative(store,target);
    const [key,modules] = path.split(sep);
    assert.ok(key && key!==".." && modules==="node_modules","Expected a local pnpm dependency");
    const local = join(destination,".pnpm",path);
    await mkdir(dirname(link),{recursive:true});
    await symlink(relative(dirname(link),local),link);
    if (copied.has(key)) return;
    copied.add(key);
    const dir = join(store,key,"node_modules");
    const out = join(destination,".pnpm",key,"node_modules");
    await cp(target,local,{recursive:true,verbatimSymlinks:true});
    // Package dependencies are sibling symlinks. Scope directories may
    // contain both the package itself and links to other scoped packages.
    async function visit(folder) {
      for (const entry of await readdir(folder,{withFileTypes:true})) {
        if (entry.name.startsWith(".")) continue;
        const dep = join(folder,entry.name);
        if (entry.isSymbolicLink()) await stage(dep,join(out,relative(dir,dep)));
        else if (entry.isDirectory() && entry.name.startsWith("@")) await visit(dep);
      }
    }
    await visit(dir);
  }
  for (const [owner,name] of entries)
    await stage(join(repo,"packages",owner,"node_modules",name),join(destination,name));
}
