# Isolated recording jobs

Local, single-supervisor pilot for bounded 24 fps straight cuts. The
[Fetch handler](handler.mjs) accepts standard Request objects in process.
The job library opens no listener by default. A trusted host derives a tenant from its own
identity system. Only the supervisor can issue or revoke sessions.
Keep tenant IDs, container images, filesystem paths and worker callbacks
out of job payloads.

Use a built workspace, Node with built-in experimental SQLite, Docker and
a trusted local Linux image containing Node, FFmpeg, ffprobe, tar, timeout
and a shell. The host needs tar with `--no-recursion`, `--no-xattrs`,
`--no-acls` and `--numeric-owner`. The Docker test uses existing images only. The mTLS test
uses an installed OpenSSL 3 CLI, creates disposable credentials in a private
temporary directory and listens briefly on a random IPv4 loopback port.

```sh
export KAVIO_JOB_IMAGE=$(docker image inspect kitsra/render:node24-audit --format '{{.Id}}')
node --test experiments/isolated-jobs/*.test.mjs
node experiments/isolated-jobs/profile.mjs
```

```js
import { openQueue } from "./queue.mjs";
import { dockerWorker } from "./docker.mjs";

const supervisor = openQueue(privateDbPath, dockerWorker(trustedImageId));
const tenant = supervisor.tenantScope(authenticatedTenant);
const job = tenant.submit(requestId, {media: mp4Buffer, ranges: [[18,12],[0,9]]});
const result = await tenant.run(job.id);
if (result.state === "completed") saveOutput(tenant.download(job.id));
supervisor.close();
```

## Authenticated requests

Use the scoped handle above inside a trusted host. To exercise the request
boundary with an open supervisor, call `createJobHandler(supervisor)` from
`./handler.mjs`. Its private `issue(authenticatedTenant)` returns a random
bearer token. Pass only `handle(request)` to the transport. Send
`Authorization: Bearer <token>` on every request. Session digests live in
memory and expire in five minutes by default. Restart invalidates them.
Call `revoke(token)` to end a session early. Revoking access leaves already
accepted renders subject to their own cancellation and expiry rules.

| Request | Action |
|---|---|
| `POST /jobs` | Send raw `video/mp4`, `Idempotency-Key` and `X-Kavio-Ranges` such as `[[18,12],[0,9]]`. Returns the same job for an identical retry. |
| `POST /jobs/{id}/run` | Wait for one attempt and check the returned state. |
| `GET /jobs/{id}` | Read status, attempt count, elapsed time and estimate. |
| `GET /jobs/{id}/output` | Read completed MP4 bytes. |
| `POST /jobs/{id}/cancel` | Cancel a queued job or signal an active worker. |
| `DELETE /jobs/{id}` | Purge an inactive record, its data and retry token. Cancel and wait for an active worker first. |

Uploads are limited to two concurrent streams and 30 seconds by default.
The handler rechecks session access after upload and before returning an
attempt result. An invalid session returns 401. Missing and other tenants'
jobs both return 404. Conflict or busy returns 409, tenant quota 429 and
global capacity 503. Responses prohibit caching.

### Service certificates

For a direct Node HTTPS host, use a separate handler with mutual TLS.
Configure the server with its trusted client CA, `requestCert: true` and
`rejectUnauthorized: true`. The host must pass the incoming request's own
TLS socket alongside the Fetch request. A terminating proxy would identify
the proxy itself. Forwarded certificate headers have no authority.

```js
import { X509Certificate } from "node:crypto";
import { createMtlsJobHandler } from "./handler.mjs";

const service = createMtlsJobHandler(supervisor);
const client = new X509Certificate(provisionedClientPem);
service.grant(client, authenticatedTenant, ["submit", "read"], 300_000);
// In the host's HTTPS request callback, after converting the incoming request
// to a Fetch Request, await service.handle(fetchRequest, incoming.socket).
// The supervisor can later call service.revoke(client).
```

The host provisions a verified leaf certificate per service identity. Each
grant binds its SHA-256 fingerprint to one tenant and a subset of `submit`,
`read`, `run`, `output`, `cancel` and `purge`. Status access alone cannot
download media. Unknown certificates, mixed bearer credentials and expired
or superseded grants return 401. Missing permissions return 403 before job
lookup. Each request checks the live grant, including on reused connections.
Replacing it during upload prevents admission. Revocation during a render
withholds the result while the accepted job remains subject to queue policy.

Grants live only in memory, up to 1,024 at once, for five minutes by default
and at most one hour or the remaining leaf validity, whichever is shorter.
Call `service.rotate(client, replacement)` with a newly provisioned
X509Certificate to transfer the same tenant and permissions in one synchronous
operation on that supervisor. The earlier of the existing deadline and the
replacement certificate expiry wins. A stale source, CA, or already active
destination fails without changing either grant. Use a separate grant for
renewal. Revocation and rotation take effect on the next request over
an existing connection, and at the same in-flight checks as grant replacement.

Grants are independent per process. The [loopback tests](mtls.test.mjs)
rotate one of two local listeners first and verify the other still accepts
the old leaf until it receives its own update. Before treating a rotation
as complete, confirm every serving supervisor rejects the previous leaf.
The host owns certificate issuance, CA policy, revocation propagation,
renewal and reprovisioning after restart. Set
`KAVIO_JOB_IMAGE` as above to check a real output across this boundary.

## Signed service grants

For supervisors that share an issuer, use the [managed handler](handler.mjs)
instead of local grant calls. The trusted issuer signs a complete set for
one audience with an Ed25519 private KeyObject. Each supervisor pins the
corresponding public KeyObject and an audience in trusted configuration.
Use the same direct, mutually authenticated listener described above.

```js
// Issuer process
import { signGrantPolicy } from "./grant-policy.mjs";
const issuedAt = Date.now();
const envelope = signGrantPolicy(privateKey, {
  audience: "pilot", generation, issuedAt, expires: issuedAt + 60000,
  grants: [{ certificate: client, tenant: "first", actions: ["read"] }]
});
```

```js
// Supervisor process
import { createManagedJobHandler } from "./handler.mjs";
const service = createManagedJobHandler(supervisor, { publicKey, audience: "pilot" });
const acknowledgement = service.install(envelope);
const current = service.status();
const handle = service.handle; // The only function exposed to the request adapter.
```

At the issuer, call `distributeGrantPolicy(envelope, { publicKey, audience,
hosts, deliver, timeoutMs: 5000 })` from the same module as `signGrantPolicy`.
Supply the complete inventory of 1–256 unique supervisor IDs. The trusted
`deliver(host, envelope, signal)` adapter must authenticate each destination,
honor abort and return its installation acknowledgement. The report lists
each host as confirmed, mismatched (`mismatch`), unavailable, timed out
(`timeout`) or expired. Only a fully confirmed current snapshot yields
`complete: true`. A timeout cannot undo delivery. Retry identical bytes
while current or issue a newer set, and fence lagging hosts separately.

- Persist strictly increasing positive generation numbers at the issuer.
  Send identical signed bytes to every supervisor over a trusted control
  channel. Confirm all report `ready` with the expected generation, SHA-256
  payload digest and absolute expiry. A ready empty set denies everyone.
  Never accept installation or tenant selection from the job API.
- Replace a leaf by omitting it and including its successor. Omit a grant
  to revoke it. Explicitly carry forward the original absolute grant
  `expires` (Unix milliseconds) when rotating without renewal. Each grant
  ends by the earliest of its own deadline, leaf expiry and snapshot expiry.
  A refresh preserves in-flight access only while authority stays continuous.
- Refresh before expiry, for example every 20 seconds for a 60-second
  snapshot. A disconnected supervisor may honor an old grant until its
  deadline. Drain missing acknowledgements for urgent revocation. Malformed
  updates leave the last valid set in force. Expired sets deny all requests.
  Keep clocks synchronized. The process remembers the latest observed time
  across backward clock steps, but cannot compensate for a stalled clock.
- SQLite retains the audience, generation and digest for policy replay
  prevention. Managed listeners also retain issuer pin history. After restart the supervisor denies all access until it
  receives the same current set or a newer one. Restoring an old database
  also rolls back that protection. Reconcile against trusted issuer state
  before returning a restored host to service. Provision signing-key changes
  through trusted host configuration and preserve generation continuity.

The [drill](grant-policy.test.mjs) uses two separate processes and disposable
loopback TLS credentials. With `KAVIO_JOB_IMAGE` set, the second runs in a
network-disabled Linux guest. Otherwise both run on the host. Stdin models
delivery and a controlled clock models delay. The separate HTTPS drill below uses real network delivery. Live issuer
custody, independent machines and actual failover remain untested.

### Authenticated grant delivery and recovery

The [issuer journal](grant-issuer.mjs) stores one audience, the public key,
the latest generation and its signed envelope in a dedicated SQLite file.
Use a private directory on a local disk. Keep the signing key and the TLS
client key separate from that file and from supervisors. Pass
`initialize: true` only when provisioning a new issuer with no previous
generations. Normal startup requires an existing matching database.
Opening a second writer, changing the key or audience, or supplying a stale
expected generation fails. Changing the signing identity needs an explicit
migration that maintains the generation floor.

On each supervisor create a separate private listener. The issuer client
certificate is pinned in addition to CA verification. Configure a different
server leaf for each supervisor and use names covered by their certificates.
The job listener should receive only `service.handle`. On **first provisioning**
of a managed listener, supply `initializePin: true` once. This also applies
to a queue created before issuer pinning. Omit the flag for normal startup
as shown below. A missing pin record, a different audience, an outdated
certificate or an attempt to repeat initialization fails with `ISSUER_PIN`.
Keep the managed handler intact when passing it to the listener so its
`bindIssuer` method can enforce the queue's pin history.

```js
import { createGrantListener } from "./grant-transport.mjs";
const control = createGrantListener(service, {
  key: serverKey, cert: serverCert, ca: issuerCA, issuerCert
});
control.listen(privatePort, privateAddress);
```

On the trusted issuer, use the complete approved inventory. In this example
`expectedGeneration` comes from the operator's reviewed snapshot. Each
`grants` entry has the same fields as in the signing example above.

```js
import { openGrantIssuer } from "./grant-issuer.mjs";
import { createGrantDelivery } from "./grant-transport.mjs";
import { distributeGrantPolicy } from "./grant-policy.mjs";

const journal = openGrantIssuer(dbPath, { audience, privateKey });
try {
  const channel = createGrantDelivery({
    key: issuerKey, cert: issuerCert, ca: supervisorCA,
    targets: new Map([
      ["east", { hostname: eastName, port: privatePort, serverCert: eastLeaf }],
      ["west", { hostname: westName, port: privatePort, serverCert: westLeaf }]
    ])
  });
  const envelope = journal.issue({ expectedGeneration, grants, expires });
  const report = await distributeGrantPolicy(envelope, { publicKey, audience, ...channel });
  if (!report.complete) await fenceUnconfirmedHosts(report.results);
} finally {
  journal.close();
}
```

The caller supplies the fencing operation. A failed delivery can leave old
authority in effect. After a crash, reopen the journal and compare
`journal.current().generation` with the approved generation. Retry its
`envelope` through the same complete inventory only while current. A null
envelope means no usable snapshot. Issue a new reviewed generation before
restoring traffic. Never bootstrap from zero after losing the journal.
Restoring an older disk image or rolling back clocks across restarts
requires external reconciliation. The local journal does not provide
replication, hardware key custody, fleet fencing or automatic renewal.

The [transport](grant-transport.mjs) accepts a bounded JSON PUT on
`/v1/service-grants` over mutually authenticated TLS 1.3. It checks the
destination name and leaf, opens a new connection per update and accepts
only bounded acknowledgements. Redirects are refused. Keep this listener
off public interfaces. Treat every failed delivery as unconfirmed, including
a timeout after the supervisor committed an update.

Run the [network drill](grant-transport.test.mjs) with the existing local
image ID. This explicitly enables a temporary internal Docker network.
The issuer and two supervisors run as separate non-root guests without host
mounts or published ports. Each guest receives its own temporary keys on
stdin. The test removes the guests and network on completion.

```sh
KAVIO_GRANT_DRILL_IMAGE="$KAVIO_JOB_IMAGE" node --test experiments/isolated-jobs/*.test.mjs
```

The drill checks real job reads before and after a client certificate change,
rejects incorrect pins, an unauthorized sender, altered bytes and rollback,
then simulates one unreachable control port. After reopening the issuer
journal, the same signed revocation must reach both supervisors. The
[crash test](grant-issuer.test.mjs) separately kills the issuer after commit
and before delivery. This exercise runs on one physical machine.

### Rotate the grant issuer client certificate

Use a separate, preverified client leaf and key for the replacement issuer.
Verify its chain against the supervisor CA, its private key and its permitted
use before changing any pins. The operator owns that provisioning step.
Keep the grant signing key, audience and generation journal unchanged.

1. Pause policy changes. Allow enough time to finish within the current
   snapshot lifetime. An expired policy closes access.
2. Persist the new public leaf in each supervisor's trusted startup
   configuration as you update that supervisor. On the running listener,
   call `control.rotateIssuer(currentIssuerCert, newIssuerCert)` locally.
   Only the issuer needs the replacement private key. There is no HTTP
   method for changing pins.
3. Rebuild the delivery adapter with the replacement credentials and replay
   the current signed envelope. Require matching acknowledgements from every
   supervisor. During a staggered update each listener accepts exactly one
   issuer. Neither credential alone can confirm the whole fleet.
4. Verify the old issuer can no longer deliver, then retire its private key.
   On partial failure, inspect each host's configured pin and retry only
   outstanding changes. If a replacement is unusable, provision a fresh leaf.

The listener rejects stale expectations, unchanged or retired pins, CA
certificates, invalid dates and incompatible extended key usage. Requests
still uploading at cutover are checked again before installation. A change
does not undo a policy installed earlier. Use a newer signed generation to
revoke job permissions.

The managed handler commits the replacement to the queue's exclusive SQLite
database before changing live authority. It saves the audience and ordered
control certificate fingerprints. No private keys or job client certificates
are stored. Other listeners still using the previous pin immediately lose
permission to install. If the process stops between updating configuration
and committing the pin, reconcile the startup file with the last committed
leaf before restarting. Never reset history to resolve a mismatch. A matching
expired leaf can reopen for local rotation only. It cannot deliver. Protect
the database against rollback and reserve space for each rotation. Loss of
the database or restoring an older backup requires independent reconciliation.
A custom install-only adapter without `bindIssuer` has process-local pin
history only.

The [local drill](../../benchmarks/results/issuer-rotation-arm64-2026-12-28.json)
replays generation 2 before, between and after the two changes. It then
issues generation 3, interrupts delivery and verifies recovery using the
replacement credential. Independent hosts, live issuance and durable
configuration rollout still need qualification.

## Resource and retention policy

- A range is a zero-based source frame and length. Inputs are bounded to
  16 MiB, 10 minutes, 4K pixel count, 16 cuts and 720 output frames.
  Output is 320×180 H.264 with a 32 MiB cap. The guest checks the MP4
  demuxer, reported rates, frame count, stream duration and cut endpoints.
  It requires one video packet per frame, sorts presentation timestamps
  to allow B-frames and checks every timestamp against 24 fps with a
  half-tick rounding allowance. A 480-frame fixture with frame 325 delayed
  by a quarter frame failed even though both reported rates were 24 fps.
  Its constant-rate control passed. This check covers container timestamps.
  It cannot establish the visual content or capture time of each frame.
- One active job per tenant, two globally, four retained jobs and 1,440
  retained frames per tenant. Busy callers retry later. Request tokens
  are scoped by tenant and bound to the exact media and cut list. Reusing
  a token with changed content fails. The token expires with the job.
- Default global limits are 256 retained jobs and 1 GiB of logical media
  reservations. Each pending or retryable job reserves the full 32 MiB
  output allowance. Completion replaces that reservation with actual bytes.
  The SQLite main file has its own page ceiling described below.
- Each attempt gets its own non-root container, no network or host mounts,
  a read-only root, a 512 MiB scratch filesystem, two CPUs, 1 GiB memory
  and a process limit. The supervisor pipes an explicit list of trusted
  runtime files into an in-memory archive without staging a host directory.
  The guest arranges its own package tree. A 55-second timeout covers stdin,
  extraction and rendering with a two-second kill grace period.
  Separate length-delimited input carries decisions and recording bytes
  over stdin into guest scratch without host media staging. No
  tenant paths, shared media cache or mount of the Docker socket are used.
- Call `cancel(id)` on the scoped handle. The supervisor commits the
  cancellation, releases the stored input and stops storage metering before
  signalling the worker. The worker may still hold its own copy. Status stays
  `running` until it exits. During that interval the tenant slot and retry
  token remain occupied and purge returns `BUSY`. Poll until terminal.
  A repeated cancellation preserves the first release time. Late output
  is discarded even when cancellation arrives during timeout cleanup.
- On restart, a job with a committed cancellation becomes `cancelled`.
  Interrupted worker usage is marked partial. Other interrupted work becomes
  `failed` and can retry once if the attempt budget allows. The supervisor
  holds an exclusive local SQLite lock until close
  or process exit. A second opener gets `SUPERVISOR_BUSY` before recovery
  can touch a live job. Use a private local filesystem with reliable locks.
  There is no distributed lease. The guest timeout bounds orphaned renders.
- The default one-hour TTL starts at submission. Expired results are
  hidden on read and active work receives an abort. A periodic sweep runs
  at least once per minute while open and again on restart. Store the
  database and temporary files on private encrypted storage. Backups,
  logs, guaranteed erasure and third-party deletion remain operational gates.

### Cancellation recovery drill

The [crash test](cancellation.test.mjs) kills a disposable supervisor inside
its abort listener with two tenants active. Reopening must recover the first
as cancelled and allow only the other tenant to retry. A separate HTTP check
holds a late worker result while inspecting the live reservation and usage.
Before downgrading, drain the queue and close cleanly with this version.
Older supervisors do not recognize the internal `cancelling` state.

The [local results](../../benchmarks/results/job-cancellation-arm64-2026-12-28.json)
include the full Docker suite and a Linux subset. To repeat the subset in
the same local image with the image ID set as above, run from the repo root.

```sh
COPYFILE_DISABLE=1 tar --no-xattrs --no-acls --numeric-owner -cf - \
  -C experiments/isolated-jobs cancellation.test.mjs usage.test.mjs handler.test.mjs \
  queue.mjs usage.mjs reconcile.mjs handler.mjs grant-policy.mjs |
docker run --pull=never --rm -i --network none --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges --user 1000:1000 \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777 \
  --entrypoint /bin/sh "$KAVIO_JOB_IMAGE" -ec 'cd /tmp; tar -xf -; node -v; node --test *.test.mjs'
```

## Capacity and metering

Only the supervisor exposes `capacity()` and `reclaim()`. No tenant route
lists system totals or other tenants. `capacity()` distinguishes actual
media bytes, reservations, allocated database pages, reusable pages and
the database limit. Set `maxDatabaseBytes` independently of
`maxRetainedBytes`. The default main file limit is 1,280 MiB rounded
down to whole pages. Set it above the logical cap to leave room for
indexes, row replacement and fragmentation. Opening an existing file
above the limit fails without trimming its records. A full insert or
output write returns `DATABASE_LIMIT` (HTTP 503). A rolled-back first
output attempt leaves the input available for one retry.

New files use incremental vacuum. Each idle maintenance tick returns up to
128 free pages. Call `reclaim()` between jobs to run a pass and get the
number of bytes released. Active work returns `BUSY`. Older files without
pointer maps report `incrementalReclaim: false`. They reuse free pages
internally and require a separately planned offline rebuild to shrink.
The main file ceiling excludes rollback journals, guest scratch, host
temporary files, filesystem overhead and backups. Provision separate
volume limits and alerts before running a service.

The job owner can read these counters on the existing status endpoint.
The rates are integer micro-units from zero to one million. Each job keeps
its admission rates through retries, configuration changes and restart.

| Cost field | Basis | Supervisor option and default |
|---|---|---|
| `worker` | Elapsed worker time across settled attempts, including failed attempts | `microsPerSecond` 10 |
| `storage` | Input byte-milliseconds until release, then retained output byte-milliseconds until status read | `microsPerGiBHour` 0 |
| `outputReads` | Output bytes handed to the caller, including repeated reads | `microsPerGiBRead` 0 |

The estimate rounds each component up once on cumulative usage and sums
the components in `estimatedMicros`. Denied downloads do not count.
The read counter measures bytes returned by the queue. Network delivery
and actual egress charges remain unknown. `usage.partial` identifies
interrupted attempts and pre-metering rows with incomplete history.
Legacy storage and read rates remain zero. Job deletion removes the live
usage row. By default the supervisor retains no receipt.

The [ARM64 measurement](../../benchmarks/results/isolated-jobs-arm64-2026-12-28.json)
ran two isolated jobs concurrently and verified each of 42 output frames
and audio windows. The SQLite file occupied 106,496 bytes after purge.
Idle reclamation returned 77,824 bytes and the file remained at 28,672
bytes on reopen. Worker elapsed times were 948 and 992 ms in that run.
Rates are illustrative. This small fixture cannot predict production costs.

Public deployment still requires transport review, live issuer integration,
tenant provisioning, hostile-media review, a reviewed minimal worker image,
host hardening, volume quotas, distributed ownership, observability and
reconciliation with measured provider costs.


## Final usage receipts

Enable this only after approving retention of job and tenant identifiers.
The trusted supervisor can opt in for new admissions with
`openQueue(path, worker, {receiptRetentionMs: 3600000, maxReceipts: 1024})`.
The default retention is zero. Positive integer durations are capped at
24 hours. Capacity defaults to 1,024 jobs, including outstanding receipts,
and can range from 1 to 4,096. Every opted-in job reserves a 1 KiB payload
plus SQLite overhead at admission. A full receipt queue rejects new
opted-in submissions with `GLOBAL_QUOTA` (HTTP 503). An idempotent retry
of an existing submission still returns the job. The main database ceiling
applies independently.

Purge or expiry replaces the reservation with a final usage estimate in
the same transaction that removes the job. The receipt includes tenant and
job IDs, times, state, attempts, frames, byte counts, rates and estimates.
It excludes media, cut lists, request tokens, hashes and credentials.
A queued job purged before execution retains its queued state in the
receipt. Storage stops at the earlier of purge or expiry. An expired
worker can accrue time until it stops, even though its output is discarded.
An interrupted worker leaves partial history. Receipts expire relative to
the original close time, including downtime. The regular sweep removes
expired records. Changing configuration on reopen affects future jobs.
Drain reserved jobs and acknowledge outstanding receipts before a downgrade.

Only the supervisor can read or acknowledge receipts. Poll
`queue.pendingReceipts()` for up to 100 rows ordered by deadline then ID.
Persist each row in an approved private destination keyed by job UUID.
Compare an existing row before accepting a replay. After the write commits,
call `queue.acknowledgeReceipt(row.id)` to delete it. A repeated acknowledgement
returns false. A crash before acknowledgement can replay a row. A consumer
offline past the deadline can miss it entirely. Track admissions independently
to detect losses on both sides. Avoid logging identifiers and apply a separate
deletion schedule to the destination and its backups.

### Compare a settlement window

Call [reconcile(receipts, statement, admissions)](reconcile.mjs) locally with
trusted version 1 receipts, independently measured costs and a separate
admission log of unique `{id, tenant}` rows captured when jobs were accepted.
Use the same cohort of closed jobs for all three inputs. Aggregate provider
line items into one `{id, tenant, providerMicros}` row per job, including
zero-cost jobs. Use the same currency and micro-unit for estimates and costs.
The function accepts at most 8,192 rows per input. It returns counts and
totals without IDs. Only matched jobs with complete history contribute to
totals. A positive `differenceMicros` means the provider cost was higher.
`absoluteErrorMicros` sums per-job errors before they can cancel out.
Identical receipt replays count once. Conflicting replays, tenant mismatches,
duplicate statement rows and unsafe totals fail the comparison.

`complete` means every job in a nonempty admission log has a complete receipt
and a cost, with no extras. Missing receipts and missing costs are counted
independently, even when both are missing for the same job. Verify the
admission log and rate approvals separately. The [local drill](../../benchmarks/results/job-receipts-arm64-2026-12-28.json)
captures two admissions in a separate private file before either worker runs.
It uses generated media and a synthetic statement of 10 and 20 micro-units.
Replaying both receipts yielded two matches. Removing the same job from
both inputs counted one missing cost and one missing receipt. Run
`node experiments/isolated-jobs/profile.mjs` with the local image configured
above to repeat the drill. Worker time and estimates vary by run.
The drill provides no provider invoice, currency conversion, durable
external sink or authorization to bill.
