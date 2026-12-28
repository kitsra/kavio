// Compare one bounded settlement window in a single agreed micro-unit.
// Callers supply trusted supervisor receipts and independently aggregated
// provider costs. Never accept these inputs on the tenant HTTP surface.
import { isDeepStrictEqual } from "node:util";

function requireInput(ok,code) {
  if (!ok) throw Object.assign(new Error(code),{code});
}

export function reconcile(receipts,statement,admissions) {
  for (const batch of [receipts,statement,admissions])
    requireInput(Array.isArray(batch) && batch.length<=8192,"INVALID_BATCH");
  const jobs=new Map(), costs=new Map();
  const validKey=row=>typeof row?.id==="string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(row.id) &&
    typeof row.tenant==="string" && /^[a-zA-Z0-9_-]{1,80}$/.test(row.tenant);
  const amount=n=>Number.isSafeInteger(n) && n>=0;
  let replayed=0;
  for (const row of receipts) {
    requireInput(validKey(row) && row.version===1 && typeof row.usage?.partial==="boolean" &&
      amount(row.estimatedMicros) && ["worker","storage","outputReads"].every(k=>amount(row.costMicros?.[k])) &&
      row.costMicros.worker+row.costMicros.storage+row.costMicros.outputReads===row.estimatedMicros,"INVALID_RECEIPT");
    if (jobs.has(row.id)) {
      requireInput(isDeepStrictEqual(row,jobs.get(row.id)),"CONFLICTING_RECEIPT");
      replayed++;
    } else jobs.set(row.id,row);
  }
  for (const row of statement) {
    requireInput(validKey(row) && amount(row.providerMicros),"INVALID_STATEMENT");
    requireInput(!costs.has(row.id),"DUPLICATE_COST");
    costs.set(row.id,row);
  }
  const seen=new Set();
  let partial=0, missingCosts=0, missingReceipts=0, matched=0;
  let estimatedMicros=0, providerMicros=0, absoluteErrorMicros=0;
  for (const entry of admissions) {
    requireInput(validKey(entry) && !seen.has(entry.id),"INVALID_ADMISSION");
    seen.add(entry.id);
    const row=jobs.get(entry.id), cost=costs.get(entry.id);
    if (!row) missingReceipts++;
    if (!cost) missingCosts++;
    if (row?.usage.partial) partial++;
    requireInput((!row || row.tenant===entry.tenant) && (!cost || cost.tenant===entry.tenant),"TENANT_MISMATCH");
    jobs.delete(entry.id);
    costs.delete(entry.id);
    if (!row || !cost || row.usage.partial) continue;
    matched++;
    estimatedMicros+=row.estimatedMicros;
    providerMicros+=cost.providerMicros;
    absoluteErrorMicros+=Math.abs(cost.providerMicros-row.estimatedMicros);
    requireInput([estimatedMicros,providerMicros,absoluteErrorMicros].every(amount),"TOTAL_OVERFLOW");
  }
  return {complete:matched>0 && matched===admissions.length && !jobs.size && !costs.size,
    matched,partial,missingCosts,missingReceipts,unexpectedReceipts:jobs.size,unexpectedCosts:costs.size,replayed,estimatedMicros,providerMicros,
    differenceMicros:providerMicros-estimatedMicros,absoluteErrorMicros};
}
