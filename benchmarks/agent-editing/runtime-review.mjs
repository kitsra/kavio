// Local, private attempt records. No media paths, digests or review notes
// belong in the aggregate cost report.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join,resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checksum } from "../../packages/render/editor/identity.mjs";

const files=["cold.mp4","revision.mp4"];
const write=(path,data)=>writeFile(path,JSON.stringify(data,null,2)+"\n",{flag:"wx",mode:0o600});
const chargeFields=["machineMicrosPerHour","storageMicros","providerMicros","transferMicros","reviewLaborMicros"];
const blankCharges=Object.fromEntries(chargeFields.map(key=>[key,null]));

export async function beginReview(dir) {
  await mkdir(dir,{mode:0o700});
  const id=randomUUID();
  await write(join(dir,"started.json"),{version:1,id});
  return async ({report,root,passed,starts,stage,sourceDigest,verified})=>{
    const machineMs=report.runs.reduce((n,r)=>n+r.elapsedMs,0);
    const record={version:1,id,passed,machineMs,runs:report.runs,sceneRenderer:report.sceneRenderer};
    if (!passed) record.failedStage=stage;
    else {
      record.sourceDigest=sourceDigest;
      record.starts=starts;
      record.fps=report.fps;
      record.digests={};
      for(const name of files) {
        const path=join(dir,name);
        await copyFile(join(root,name),path,constants.COPYFILE_EXCL);
        await chmod(path,0o600);
        record.digests[name]=await checksum(path);
        assert.ok(record.digests[name]===verified[name],"Export changed before retention");
      }
    }
    await write(join(dir,"attempt.json"),record);
    await write(join(dir,"review.json"),{id,decision:passed?"pending":"failed",currency:null,...blankCharges});
  };
}

const integer=n=>Number.isSafeInteger(n) && n>=0;
async function json(dir,name) {
  const path=join(dir,name);
  const info=await lstat(path);
  assert.ok(info.isFile() && info.size<=1024*1024,"Expected a bounded review record");
  return JSON.parse(await readFile(path,"utf8"));
}

// Scan the entire cohort so a failed run cannot disappear by omitting its
// pathname from an acceptance list. Never count an incomplete attempt.
export async function reviewCosts(root) {
  const ids=new Set();
  const totals={attempts:0,accepted:0,rejected:0,failed:0,machineMs:0,reviewLaborMicros:0};
  let machine=0n,other=0n;
  const entries=await readdir(root,{withFileTypes:true});
  assert.ok(entries.length>0,"Empty review cohort");
  for (const entry of entries) {
    assert.ok(entry.isDirectory(),"Use a dedicated directory containing only attempt directories");
    const dir=join(root,entry.name);
    const started=await json(dir,"started.json");
    const attempt=await json(dir,"attempt.json");
    const review=await json(dir,"review.json");
    const {id,passed,machineMs,runs}=attempt;
    assert.ok(typeof id==="string" && started.version===1 && attempt.version===1 &&
      started.id===id && id===review.id && !ids.has(id),"Duplicate or mismatched attempt");
    ids.add(id);
    assert.ok(typeof passed==="boolean" && integer(machineMs) && Array.isArray(runs) &&
      runs.every(row=>integer(row.elapsedMs)) && runs.reduce((n,r)=>n+r.elapsedMs,0)===machineMs,"Invalid machine time");
    if (passed) {
      assert.deepEqual(runs.map(r=>r.name),["ingest","inspect","cold","repeat","apply","revision"]);
      assert.ok(["accepted","rejected"].includes(review.decision),"A human decision is required");
      for(const name of files) {
        const path=join(dir,name);
        assert.ok((await lstat(path)).isFile() && await checksum(path)===attempt.digests[name],
          "Review export has changed");
      }
    } else assert.equal(review.decision,"failed");
    assert.ok(typeof review.currency==="string" && /^[A-Z]{3}$/.test(review.currency) &&
      chargeFields.every(key=>integer(review[key])),"Supply currency and all charges in integer millionths");
    totals.currency??=review.currency;
    assert.equal(totals.currency,review.currency,"Mixed currencies");
    totals.attempts++;
    totals[review.decision]++;
    totals.machineMs+=machineMs;
    totals.reviewLaborMicros+=review.reviewLaborMicros;
    machine+=BigInt(machineMs)*BigInt(review.machineMicrosPerHour);
    other+=BigInt(review.storageMicros)+BigInt(review.transferMicros)+BigInt(review.providerMicros);
  }
  // Aggregate before rounding to the nearest millionth of a currency unit.
  const numerator=machine+other*3600000n;
  totals.machineMicros=Number((machine+1800000n)/3600000n);
  totals.operatingMicros=totals.machineMicros+Number(other);
  const denominator=BigInt(totals.accepted)*3600000n;
  totals.perAcceptedMicros=denominator ? Number((numerator+denominator/2n)/denominator) : null;
  assert.ok(Object.values(totals).every(v=>typeof v!=="number" || integer(v)),"Cost total out of range");
  return totals;
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length,3,"Supply a private cohort directory");
  console.log(JSON.stringify(await reviewCosts(process.argv[2]),null,2));
}
