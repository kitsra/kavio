import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../",import.meta.url));
const maxBuffer = 32 * 1024 * 1024;

// Archive only the trusted runtime, directly to a pipe. Even a supervisor
// killed mid-archive leaves no staging directory for a later process to clean.
async function archive(signal) {
  const files = ["experiments/isolated-jobs/worker.mjs"];
  for (const name of ["render","schema","core","ffmpeg","browser-renderer","render-worker","builder"]) {
    signal.throwIfAborted();
    const src = "packages/"+name;
    files.push(src+"/package.json");
    for (const sub of name === "render" ? ["dist","editor"] : ["dist"]) {
      for (const file of await readdir(join(repo,src,sub),{withFileTypes:true})) {
        if (file.isFile() && /\.m?js$/.test(file.name) && file.name !== "self-check.js")
          files.push(src+"/"+sub+"/"+file.name);
      }
    }
  }
  for (const file of files.filter(path=>path.endsWith("package.json") || path===files[0]))
    if (!(await lstat(join(repo,file))).isFile()) throw Error("Expected regular runtime files");
  signal.throwIfAborted();
  return execFileSync("tar",["--no-recursion","--no-xattrs","--no-acls","--numeric-owner","-cf","-",...files],{
    cwd:repo,maxBuffer,timeout:10000,env:{...process.env,COPYFILE_DISABLE:"1"}
  });
}

// Lengths come from the supervisor. The guest extracts only the runtime tar.
// Job bytes never enter a command line or the tar parser.
const unpack = `
  const fs = require("node:fs");
  const data = fs.readFileSync(0);
  const end = 8 + data.readUInt32BE(0);
  const start = end + data.readUInt32BE(4);
  if (start >= data.length) throw Error("Truncated job");
  require("node:child_process").execFileSync("tar",["-xf","-"],{input:data.subarray(8,end)});
  fs.renameSync("experiments/isolated-jobs/worker.mjs","worker.mjs");
  fs.mkdirSync("node_modules/@kitsra",{recursive:true});
  for (const name of fs.readdirSync("packages"))
    fs.renameSync("packages/"+name,"node_modules/@kitsra/kavio-"+name);
  fs.writeFileSync("cuts.json",data.subarray(end,start));
  fs.writeFileSync("input.mp4",data.subarray(start));
`;

export function dockerWorker(image) {
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw Error("Expected a trusted local image ID");
  return async (input,signal)=>{
    const runtime = await archive(signal);
    const cuts = Buffer.from(JSON.stringify(input.ranges));
    const header = Buffer.alloc(8);
    header.writeUInt32BE(runtime.length);
    header.writeUInt32BE(cuts.length,4);
    const payload = Buffer.concat([header,runtime,cuts,input.media]);
    signal.throwIfAborted();
    const name = "kavio-job-"+randomUUID();
    const args = ["run","--name",name,"--pull=never","--rm","-i","--network","none","--read-only",
      "--cap-drop=ALL","--security-opt=no-new-privileges","--user","1000:1000","--memory","1g","--cpus","2",
      "--pids-limit","128","--tmpfs","/tmp:rw,noexec,nosuid,nodev,size=512m,mode=1777","-e","HOME=/tmp","-e","NODE_PATH=",
      "--entrypoint","timeout",image,"-k","2","55","/bin/sh","-ec",
      'mkdir /tmp/job; cd /tmp/job; node -e "$1"; exec node worker.mjs',"job",unpack];
    try {
      return await new Promise((resolve,reject)=>{
        const child = execFile("docker",args,{signal,maxBuffer,encoding:"buffer",timeout:60000},
          (error,stdout)=>error ? reject(error) : resolve(stdout));
        child.stdin.on("error",()=>{}); // Early exit is reported by the child callback.
        child.stdin.end(payload);
      });
    } catch (error) {
      // The CLI can exit before the daemon removes the container.
      await new Promise(done=>execFile("docker",["rm","-f",name],{timeout:10000},done));
      throw error;
    }
  };
}
