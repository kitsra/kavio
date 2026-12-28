// The trusted issuer signs a complete short-lived grant set. A supervisor
// gets only the pinned public key, never the issuer's signing key.
import { createHash, sign, verify, X509Certificate } from "node:crypto";

const version="kavio-worker-grants-v1";
const limit=512*1024;
const identifier=value=>typeof value==="string" && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const permissions=new Set(["submit","read","output","run","cancel","purge"]);

export const knownAction=action=>permissions.has(action);

function check(ok) {
  if (!ok) throw Object.assign(new Error("Invalid service grant policy."),{code:"INVALID_POLICY"});
}

function validate(policy,audience,now) {
  check(policy?.version===version && identifier(audience) && policy.audience===audience &&
    Number.isSafeInteger(policy.generation) && policy.generation>0 &&
    Number.isSafeInteger(now) && Number.isSafeInteger(policy.issuedAt) && Number.isSafeInteger(policy.expires) &&
    policy.issuedAt<=now && now<policy.expires && policy.expires-policy.issuedAt<=60000 &&
    Array.isArray(policy.grants) && policy.grants.length<=1024);
  const seen=new Set();
  for (const grant of policy.grants) {
    check(typeof grant?.leaf==="string" && /^([A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(grant.leaf) &&
      !seen.has(grant.leaf) && identifier(grant.tenant) &&
      Array.isArray(grant.actions) && grant.actions.length>0 && grant.actions.length<=permissions.size &&
      new Set(grant.actions).size===grant.actions.length && grant.actions.every(action=>permissions.has(action)) &&
      Number.isSafeInteger(grant.expires) && grant.expires>policy.issuedAt && grant.expires<=policy.expires);
    seen.add(grant.leaf);
  }
}

// The issuer decides which authenticated tenant and permissions each leaf
// has. Expiry is absolute so delivery delays cannot extend a grant.
export function signGrantPolicy(privateKey,{audience,generation,issuedAt,expires,grants}) {
  check(privateKey?.type==="private" && privateKey.asymmetricKeyType==="ed25519" &&
    Array.isArray(grants) && grants.length<=1024);
  const policy={version,audience,generation,issuedAt,expires,grants:grants.map(grant=>{
    const {certificate,tenant,actions,expires:until=expires}=grant;
    check(certificate instanceof X509Certificate && !certificate.ca &&
      Date.parse(certificate.validFrom)<=issuedAt && Number.isSafeInteger(until) &&
      Array.isArray(actions) && actions.length<=permissions.size);
    return {leaf:certificate.fingerprint256,tenant,actions:[...actions].sort(),
      expires:Math.min(expires,until,Date.parse(certificate.validTo))};
  })};
  validate(policy,audience,issuedAt);
  const payload=JSON.stringify(policy);
  check(Buffer.byteLength(payload)<=limit);
  return {payload,signature:sign(null,Buffer.from(payload),privateKey).toString("base64")};
}

export function verifyGrantPolicy(publicKey,audience,envelope,now) {
  const {payload,signature}=envelope??{};
  check(publicKey?.type==="public" && publicKey.asymmetricKeyType==="ed25519" &&
    typeof payload==="string" && Buffer.byteLength(payload)<=limit &&
    typeof signature==="string" && signature.length===88);
  const bytes=Buffer.from(signature,"base64");
  check(bytes.toString("base64")===signature && verify(null,Buffer.from(payload),publicKey,bytes));
  let policy;
  try { policy=JSON.parse(payload); } catch { check(false); }
  validate(policy,audience,now);
  return {...policy,digest:createHash("sha256").update(payload).digest("hex")};
}

// The issuer owns the trusted fleet inventory and the authenticated delivery
// adapter. Never infer success from the set of supervisors that responded.
export async function distributeGrantPolicy(envelope,{publicKey,audience,hosts,deliver,
  timeoutMs=5000,now=Date.now}) {
  const snapshot={payload:envelope?.payload,signature:envelope?.signature};
  const {generation,digest,issuedAt,expires}=verifyGrantPolicy(publicKey,audience,snapshot,now());
  check(Array.isArray(hosts) && hosts.length>0 && hosts.length<=256 &&
    new Set(hosts).size===hosts.length && Array.from(hosts).every(identifier) &&
    typeof deliver==="function" && Number.isSafeInteger(timeoutMs) && timeoutMs>0 && timeoutMs<=60000);
  const inventory=Array.from(hosts);
  const controller=new AbortController();
  let timer;
  const deadline=new Promise(resolve=>{
    timer=setTimeout(()=>{
      resolve("timeout");
      controller.abort();
    },Math.min(timeoutMs,Math.max(0,expires-now())));
  });
  async function send(host) {
    try {
      const ack=await deliver(host,{...snapshot},controller.signal);
      return ack?.ready===true && ack.generation===generation &&
        ack.digest===digest && ack.expires===expires ? "confirmed" : "mismatch";
    } catch { return "unavailable"; }
  }
  try {
    const results=await Promise.all(inventory.map(async host=>({
      host,state:await Promise.race([send(host),deadline])
    })));
    // A slow peer can exhaust the lifetime of an earlier acknowledgement.
    const time=now();
    if (!Number.isSafeInteger(time) || time<issuedAt || time>=expires) {
      for (const result of results) result.state="expired";
    }
    return {generation,digest,expires,complete:results.every(r=>r.state==="confirmed"),results};
  } finally { clearTimeout(timer); }
}
