import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function check(valid) {
  if (!valid) throw Error("Invalid or incomplete onboarding cohort.");
}
function fields(value,names) {
  check(value && Object.keys(value).length===names.length && names.every(k=>Object.hasOwn(value,k)));
}

// One pre-registered cohort per host, platform, build and observation method.
// Slot numbers are local to the observation. No identifiers leave the input.
export function onboarding(input) {
  fields(input,["version","slots","attempts"]);
  const {slots,attempts}=input;
  check(input.version===1 && Number.isSafeInteger(slots) && slots>0 && slots<=10000 &&
    Array.isArray(attempts) && attempts.length===slots);
  const seen=new Set(),seconds=[];
  let installed=0,exported=0,revised=0,rescued=0,independent=0;
  for (const row of attempts) {
    fields(row,["slot","installed","firstEditSeconds","revisionVerified","rescued"]);
    const {slot,firstEditSeconds:time,revisionVerified}=row;
    check(Number.isSafeInteger(slot) && slot>0 && slot<=slots && !seen.has(slot));
    seen.add(slot);
    check([row.installed,revisionVerified,row.rescued].every(x=>typeof x==="boolean"));
    check(time===null ? !revisionVerified : row.installed && Number.isFinite(time) && time>0);
    if (row.installed) installed++;
    if (time!==null) {
      exported++;
      if (!row.rescued) seconds.push(time);
    }
    if (revisionVerified) revised++;
    if (row.rescued) rescued++;
    if (revisionVerified && !row.rescued) independent++;
  }
  seconds.sort((a,b)=>a-b);
  const n=seconds.length;
  return {version:1,slots,installed,exported,revised,independent,rescued,
    installRate:installed/slots,completionRate:independent/slots,rescueRate:rescued/slots,
    unassistedFirstEditSeconds:{count:n,
      median:n ? (seconds[Math.floor((n-1)/2)]+seconds[Math.floor(n/2)])/2 : null,
      p90:n ? seconds[Math.ceil(0.9*n)-1] : null}};
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    check(process.argv.length===3);
    const input=JSON.parse(await readFile(process.argv[2],"utf8"));
    console.log(JSON.stringify(onboarding(input),null,2));
  } catch {
    console.error("Expected one complete onboarding cohort. Check the slot numbers, fields and outcomes.");
    process.exitCode=1;
  }
}
