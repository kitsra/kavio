import { maxInput as maxBytes } from "./queue.mjs";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { knownAction, verifyGrantPolicy } from "./grant-policy.mjs";
import { TLSSocket } from "node:tls";

const digest = value=>createHash("sha256").update(value).digest("hex");
const statuses = new Map([
  ["UPLOAD_TIMEOUT",408],["NOT_FOUND",404],["NO_OUTPUT",409],["BUSY",409],["RETRY_LIMIT",409],["TOKEN_CONFLICT",409],
  ["TENANT_QUOTA",429],["GLOBAL_QUOTA",503],["DATABASE_LIMIT",503],["INPUT_LIMIT",413],["CUT_LIMIT",400],
  ["FRAME_LIMIT",400],["INVALID_RANGE",400],["INVALID_TOKEN",400],["INVALID_REQUEST",400]
]);
const headers = {"cache-control":"private, no-store","x-content-type-options":"nosniff"};
const error = (code,status)=>Response.json({error:code},{status,headers});
function requireRequest(condition,code="INVALID_REQUEST") {
  if (!condition) throw Object.assign(new Error(code),{code});
}

async function upload(request,timeoutMs) {
  const length = request.headers.get("content-length");
  requireRequest(length===null || (/^\d+$/.test(length) && Number(length)<=maxBytes),"INPUT_LIMIT");
  requireRequest(request.body && request.headers.get("content-type")==="video/mp4");
  const buffer = Buffer.alloc(maxBytes);
  let offset = 0;
  const reader = request.body.getReader();
  let timedOut = false;
  const timer = setTimeout(()=>{
    timedOut=true;
    void reader.cancel().catch(()=>{});
  },timeoutMs);
  try {
    for (;;) {
      const {done,value} = await reader.read();
      requireRequest(!timedOut,"UPLOAD_TIMEOUT");
      if (done) break;
      requireRequest(value instanceof Uint8Array && value.length<=maxBytes-offset,"INPUT_LIMIT");
      buffer.set(value,offset);
      offset+=value.length;
    }
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
  requireRequest(length===null || Number(length)===offset);
  return buffer.subarray(0,offset);
}

// Only the trusted supervisor receives issue/revoke. Give the transport handle alone.
// No HTTP listener, provisioning route or long-lived client credentials.
export function createJobHandler(queue,options={}) {
  const {now=Date.now}=options;
  const sessions = new Map();
  function issue(tenant,ttlMs=300000) {
    const scope = queue.tenantScope(tenant);
    requireRequest(Number.isSafeInteger(ttlMs) && ttlMs>0 && ttlMs<=3600000);
    for (const [key,session] of sessions) if (session.expires<=now()) sessions.delete(key);
    requireRequest(sessions.size<1024);
    const token = randomBytes(32).toString("base64url");
    sessions.set(digest(token),{scope,expires:now()+ttlMs});
    return token;
  }
  function revoke(token) { sessions.delete(digest(token)); }
  const handle = dispatcher(options, request=>{
    const auth = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization")??"");
    const key = auth && digest(auth[1]);
    return sessions.get(key);
  });
  return {issue,revoke,handle};
}

function peerCertificate(request,socket) {
  if (!(socket instanceof TLSSocket) || !socket.encrypted || !socket.authorized ||
      socket.destroyed || request.headers.has("authorization")) return;
  return socket.getPeerX509Certificate();
}

// Only a trusted host can grant access. Pass its incoming TLS socket directly,
// never a client-supplied certificate header or a proxy's upstream socket.
export function createMtlsJobHandler(queue,options={}) {
  const {now=Date.now}=options;
  const grants = new Map();
  function grant(certificate,tenant,actions,ttlMs=300000) {
    requireRequest(certificate instanceof X509Certificate && !certificate.ca);
    requireRequest(Array.isArray(actions) && actions.length>0 && actions.every(knownAction));
    requireRequest(Number.isSafeInteger(ttlMs) && ttlMs>0 && ttlMs<=3600000);
    const time=now();
    const expires=Math.min(time+ttlMs,Date.parse(certificate.validTo));
    requireRequest(Date.parse(certificate.validFrom)<=time && time<expires);
    for (const [key,value] of grants) if (value.expires<=time) grants.delete(key);
    const key=certificate.fingerprint256;
    requireRequest(grants.size<1024 || grants.has(key));
    grants.set(key,{scope:queue.tenantScope(tenant),actions:new Set(actions),expires});
  }
  function revoke(certificate) { grants.delete(certificate.fingerprint256); }
  // Synchronous per supervisor. A rotation only transfers the remaining
  // grant. Renewal or a change of authority requires explicit provisioning.
  function rotate(previous,replacement) {
    requireRequest(previous instanceof X509Certificate && replacement instanceof X509Certificate && !replacement.ca);
    const time=now();
    const current=grants.get(previous.fingerprint256);
    const key=replacement.fingerprint256;
    requireRequest(current && current.expires>time && !(grants.get(key)?.expires>time));
    const expires=Math.min(current.expires,Date.parse(replacement.validTo));
    requireRequest(Date.parse(replacement.validFrom)<=time && time<expires);
    grants.delete(previous.fingerprint256);
    grants.set(key,{...current,expires});
  }
  const handle=dispatcher(options,(request,socket)=>{
    const peer=peerCertificate(request,socket);
    if (peer) return grants.get(peer.fingerprint256);
  });
  return {grant,rotate,revoke,handle};
}

// Keep policy updates on a trusted control channel. The request transport
// can only read the current grant and never supplies identity or policy.
export function createManagedJobHandler(queue,{publicKey,audience,...options}) {
  const {now:clock=Date.now}=options;
  // Never revive an expired snapshot on a backwards wall clock step.
  let highWater=0;
  const now=()=>highWater=Math.max(highWater,clock());
  let state;
  function fresh(time) {
    return state?.active() && time>=state.issuedAt && time<state.expires;
  }
  function status() {
    if (!fresh(now())) return {ready:false};
    const {generation,digest,expires}=state;
    return {ready:true,generation,digest,expires};
  }
  function install(envelope) {
    const time=now();
    const policy=verifyGrantPolicy(publicKey,audience,envelope,time);
    const grants=new Map();
    const previous=fresh(time) ? state.grants : undefined;
    for (const {leaf,tenant,actions,expires} of policy.grants) {
      if (expires<=time) continue;
      const prior=previous?.get(leaf);
      // Preserve in-flight requests only across uninterrupted refreshes
      // with identical authority. A removal and later regrant must differ.
      const unchanged=prior && prior.expires>time && prior.tenant===tenant &&
        prior.actions.size===actions.length && actions.every(action=>prior.actions.has(action));
      grants.set(leaf,{tenant,actions:new Set(actions),expires,scope:queue.tenantScope(tenant),
        identity:unchanged ? prior.identity : {}});
    }
    const {generation,digest,issuedAt,expires}=policy;
    const active=queue.acceptPolicy({audience,generation,digest});
    state={generation,digest,issuedAt,expires,active,grants};
    return status();
  }
  const handle=dispatcher({...options,now},(request,socket)=>{
    const time=now();
    if (!fresh(time)) return;
    const peer=peerCertificate(request,socket);
    if (!peer || peer.ca || time<Date.parse(peer.validFrom) || time>=Date.parse(peer.validTo)) return;
    return state.grants.get(peer.fingerprint256);
  });
  return {install,status,handle,bindIssuer:(pin,initialize)=>queue.bindIssuer(audience,pin,initialize)};
}

function dispatcher({now=Date.now,maxUploads=2,uploadTimeoutMs=30000},lookup) {
  let uploading = 0;
  requireRequest(Number.isSafeInteger(uploadTimeoutMs) && uploadTimeoutMs>0 && uploadTimeoutMs<=60000);
  requireRequest(Number.isSafeInteger(maxUploads) && maxUploads>0 && maxUploads<=8);
  return async function handle(request,socket) {
    const session = lookup(request,socket);
    const valid = ()=>{
      if (!session) return false;
      const current=lookup(request,socket);
      return current && current.expires>now() && (current===session ||
        (session.identity!==undefined && current.identity===session.identity));
    };
    if (!valid()) return error("UNAUTHORIZED",401);
    const {scope} = session;
    const allowed = action=>!session.actions || session.actions.has(action);
    try {
      const url = new URL(request.url);
      requireRequest(!url.search && !url.hash && !request.headers.has("x-tenant-id"));
      const method = request.method;
      let result;
      if (url.pathname==="/jobs" && method==="POST") {
        if (!allowed("submit")) return error("FORBIDDEN",403);
        const cuts = request.headers.get("x-kavio-ranges");
        const token = request.headers.get("idempotency-key");
        requireRequest(cuts && cuts.length<=1024 && token && /^[a-zA-Z0-9_-]{1,80}$/.test(token));
        let ranges;
        try { ranges = JSON.parse(cuts); } catch { return error("INVALID_REQUEST",400); }
        if (uploading>=maxUploads) return error("BUSY",409);
        uploading++;
        let media;
        try { media = await upload(request,Math.min(uploadTimeoutMs,Math.max(1,session.expires-now()))); } finally { uploading--; }
        if (!valid()) return error("UNAUTHORIZED",401);
        result = scope.submit(token,{media,ranges});
      } else {
        const route = /^\/jobs\/([a-f0-9-]{36})(?:\/(run|cancel|output))?$/.exec(url.pathname);
        if (!route || request.body) return error("NOT_FOUND",404);
        const [,id,action] = route;
        const permission=action ?? (method==="DELETE" ? "purge" : "read");
        if (!allowed(permission)) return error("FORBIDDEN",403);
        if (method==="GET" && !action) result = scope.read(id);
        else if (method==="GET" && action==="output")
          return new Response(scope.download(id),{headers:{...headers,"content-type":"video/mp4"}});
        else if (method==="POST" && action==="run") result = await scope.run(id);
        else if (method==="POST" && action==="cancel") result = scope.cancel(id);
        else if (method==="DELETE" && !action) {
          scope.purge(id);
          return new Response(null,{status:204,headers});
        } else return error("NOT_FOUND",404);
      }
      return valid() ? Response.json(result,{headers}) : error("UNAUTHORIZED",401);
    } catch (cause) {
      if (!valid()) return error("UNAUTHORIZED",401);
      const status = statuses.get(cause?.code);
      return status ? error(cause.code,status) : error("INTERNAL",500);
    }
  };
}
