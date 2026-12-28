import { lstat, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectEdit } from "../../packages/render/editor/index.mjs";
import { checksum, sourceDigest } from "../../packages/render/editor/identity.mjs";
import { checkApproval, digest } from "./interview-selection.mjs";

const labels=["clip1","clip2","clip3","short","final"];
const criteria=["pacing","captions","framing","speaker","brand"];
const text=value=>typeof value==="string" && value.trim().length>0;
function requireReview(condition,message) {
  if (!condition) throw Error(message);
}

// Keep comments, reviewer identifiers, paths and source hashes local.
export function scoreReview(review,evidence) {
  requireReview(review?.version===1 && text(review.reviewer) &&
    Number.isSafeInteger(review.interventions) && review.interventions>=0 &&
    (!review.interventions || text(review.interventionNotes)),"Complete the reviewer and intervention record.");
  requireReview(Array.isArray(review.exports) && review.exports.length===labels.length &&
    Array.isArray(evidence.rows) && evidence.rows.length===labels.length,"Expected all five exports.");
  const rejected=Object.fromEntries(criteria.map(name=>[name,0]));
  let accepted=0;
  for (const [i,label] of labels.entries()) {
    const row=review.exports[i],original=evidence.rows[i];
    requireReview(row?.label===label && original?.label===label &&
      row.sha256===original.sha256 && row.revision===original.revision,"Mismatched review artifact.");
    requireReview(criteria.every(key=>typeof row[key]==="boolean"),"Complete every review criterion.");
    const failures=criteria.filter(key=>!row[key]);
    if (failures.length) {
      requireReview(text(row.notes) && Number.isSafeInteger(row.issueFrame) &&
        row.issueFrame>=0 && row.issueFrame<original.frames,"Give the first affected output frame and a reason.");
      for (const key of failures) rejected[key]++;
    } else accepted++;
  }
  return {version:1,kind:evidence.kind,exports:labels.length,accepted,rejected,
    interventions:review.interventions,decision:accepted===labels.length?"accepted":"rejected"};
}

export async function reviewInterview(dir,brief,approvalFile) {
  const file=name=>join(dir,name);
  async function bytes(name) {
    const info=await lstat(file(name));
    requireReview(info.isFile() && info.size<=32*1024*1024,"Expected a bounded review file.");
    return readFile(file(name));
  }
  const evidence=JSON.parse(await bytes("evidence.json"));
  const approval=JSON.parse(await readFile(approvalFile));
  const briefBytes=await readFile(brief);
  checkApproval(approval,briefBytes,evidence.sourceSha256);
  const selection=await bytes("selection.json");
  const report=JSON.parse(selection);
  requireReview(evidence.version===2 && evidence.sourceUnchanged===true && evidence.originalsUnchanged===true &&
    evidence.briefSha256===approval.briefSha256 && evidence.kind===approval.kind &&
    evidence.sourceDigest===sourceDigest([approval.sourceSha256]) && evidence.selectionSha256===digest(selection) &&
    report.status==="passed" && report.kind===approval.kind && report.modelDigest===approval.modelDigest &&
    report.sourceSha256===approval.sourceSha256 && report.briefSha256===approval.briefSha256 &&
    Array.isArray(report.missedTopics) && !report.missedTopics.length,"Unverified interview selection.");
  const original=resolve(dirname(brief),JSON.parse(briefBytes).media);
  requireReview(await checksum(original)===approval.sourceSha256,"Source changed since approval.");
  const result=scoreReview(JSON.parse(await bytes("review.json")),evidence);
  for (const [index,label] of labels.entries()) {
    const row=evidence.rows[index];
    const project=inspectEdit(JSON.parse(await bytes(label+".json")));
    const video=file(label+".mp4");
    requireReview(project.revision===row.revision && project.frames===row.frames &&
      (await lstat(video)).isFile() && await checksum(video)===row.sha256,"A reviewed project or export changed.");
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const result=await reviewInterview(...process.argv.slice(2));
    console.log(JSON.stringify(result));
    if (result.decision==="rejected") process.exitCode=1;
  } catch {
    console.error("Review incomplete or inconsistent. Check approval, selection, artifacts and all five decisions.");
    process.exitCode=1;
  }
}
