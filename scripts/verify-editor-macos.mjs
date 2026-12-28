// Rehearse staged provisioning in a new home on an existing Mac. System
// libraries and fonts remain present, so this cannot certify a clean VM.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { homedir, tmpdir, release } from "node:os";
import { isAbsolute, join } from "node:path";
import { portableModules } from "./portable-modules.mjs";
import { comparePackedCuts, checkPackedCaption } from "./editor-parity.mjs";

export async function rehearseMac(repo,root,local) {
  assert.equal(process.platform,"darwin");
  const dir=await mkdtemp(join(tmpdir(),"kavio-macos-home-"));
  const home=join(dir,"home"),bin=join(dir,"bin"),scratch=join(dir,"tmp");
  try {
    for(const folder of [home,bin,scratch]) await mkdir(folder);
    const modules=join(dir,"node_modules");
    await cp(join(root,"node_modules/@kitsra"),join(modules,"@kitsra"),{recursive:true});
    await portableModules(repo,modules,[["render","playwright"],["mcp","@modelcontextprotocol/sdk"]]);
    for(const file of ["take.mp4","words.json"]) await cp(join(root,file),join(dir,file));
    await cp(join(repo,"scripts/verify-editor-clean-consumer.mjs"),join(dir,"clean.mjs"));
    const env={HOME:home,PATH:bin,TMPDIR:scratch,NODE_PATH:"",PLAYWRIGHT_BROWSERS_PATH:join(home,"empty"),
      KAVIO_EDIT_ROOT:dir,KAVIO_NATIVE_BINARY:join(home,"absent-native")};
    const run=stage=>JSON.parse(execFileSync(process.execPath,["clean.mjs",stage,"darwin"],{
      cwd:dir,env,encoding:"utf8",timeout:120000,maxBuffer:4*1024*1024
    }));
    const before=run("before");
    for(const name of ["ffmpeg","ffprobe"]) {
      const file=execFileSync("/usr/bin/which",[name],{encoding:"utf8"}).trim();
      assert.ok(isAbsolute(file));
      await symlink(file,join(bin,name));
    }
    const after=run("after");
    assert.deepEqual(after.cuts.map(c=>c.folder),["silent","timed"]);
    assert.equal(after.cuts[1].revision,local.followUp);
    if (process.env.KAVIO_CHROMIUM_PATH) env.KAVIO_CHROMIUM_PATH=process.env.KAVIO_CHROMIUM_PATH;
    else env.PLAYWRIGHT_BROWSERS_PATH=process.env.PLAYWRIGHT_BROWSERS_PATH ||
      join(homedir(),"Library/Caches/ms-playwright");
    const browser=run("browser");
    assert.equal(browser.cut.revision,local.revision);
    for(const cut of [...after.cuts,browser.cut]) {
      const bytes=Buffer.from(cut.sample,"base64");
      delete cut.sample;
      assert.equal(createHash("sha256").update(bytes).digest("hex"),cut.sha256);
      const path=join(dir,cut.folder??"timed",cut.folder?"cut.mp4":"captioned.mp4");
      cut.comparison=comparePackedCuts(join(root,cut.folder?"silent/cut.mp4":"timed/cut.mp4"),path);
    }
    browser.cut.cue=checkPackedCaption(join(dir,"timed/cut.mp4"),join(dir,"timed/captioned.mp4"));
    return {scope:"fresh-home-existing-mac",kernel:release(),before,after,browser};
  } finally { await rm(dir,{recursive:true,force:true}); }
}
