// Create a rehearsal only. Never label a supplied recording as cleared.
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checksum } from "../../packages/render/editor/identity.mjs";
import { localModel } from "./local-planner.mjs";
import { syntheticInterview, titles, topics } from "./select-interview.mjs";

const [, , name,dir]=process.argv;
const {metadata}=await localModel(name,false);
execFileSync(process.execPath,[fileURLToPath(new URL("./interview-fixture.mjs",import.meta.url)),dir],
  {stdio:"inherit",timeout:180000});
const file=name=>join(dir,name);
const input=JSON.parse(await readFile(file("brief.json")));
input.words=syntheticInterview().words;
input.clips.forEach((clip,i)=>{clip.title=titles[i];});
input.revision={start:900.5,end:903.5,index:1127,word:"Kai"};
input.localSelection={topics,queries:["grant","recruited","plastic"]};
await writeFile(file("brief.json"),JSON.stringify(input,null,2)+"\n");
await writeFile(file("approval.json"),JSON.stringify({
  version:1,kind:"generated",allowLocalQuotes:true,model:name,modelDigest:metadata.digest,
  sourceSha256:await checksum(file("interview.mp4")),briefSha256:await checksum(file("brief.json"))
},null,2)+"\n",{flag:"wx",mode:0o600});
