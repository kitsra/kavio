# Python editor client

The source module runs on POSIX with Python 3.9+ and the local Kavio CLI.
No Python dependencies are required. Use a CLI supporting editor protocol 1.
The protocol is independent of the checkout and npm version.
The client supports v1 and v2 projects. It has no separate release yet.

From a built workspace, preview a 200 ms trim and run the integration tests.
The parity test uses Node with TypeScript stripping. Rendering requires FFmpeg,
ffprobe and the same browser prerequisites as the CLI.

```sh
python3 -B packages/python/revise.py cut/edit.json
python3 -B -m unittest discover -s packages/python -v
```

On the updated CLI, `await client.plan(project, request)` includes
`review.frames`. Use `await client.review(project, request)` for a local
layout audit of the unsaved revision. A null audit means no frames were
selected. See [review a proposed edit](../../docs/agent-edits.md#review-a-proposed-edit).

With `packages/python` on PYTHONPATH, use the built CLI directly.

```python
import asyncio
from pathlib import Path
from kavio_editor import Editor, Request

async def main():
    client = Editor(("node", "bin/kavio.js"), progress=print)
    project = Path("cut/edit.json")
    info = await client.identity(project)
    request: Request = {
        "baseRevision": info["revision"],
        "operations": [{"op": "set_captions", "enabled": False}],
    }
    preview = await client.plan(project, request)
    revision = project.with_name("review.json")
    saved = await client.apply(project, request, revision)
    assert saved["revision"] == preview["revision"]
    return await asyncio.wait_for(client.render(
        revision, "review.mp4", revision=saved["revision"],
        expected_source_digest=info["sourceDigest"],
    ), timeout=120)

asyncio.run(main())
```

For speech edits check `preview.get("wordCutReview")` before applying.
The [review fields](../../docs/agent-edits.md#review-a-word-cut) identify
other words sharing a frame and tracks that may replay removed speech.
The same review is available from `inspect` and `apply`.

Pass the saved token to `render` to reject a changed snapshot before encoding.
Keep the original `sourceDigest` with that decision to pin the recording
bytes and their order. A changed input raises `SOURCE_MISMATCH`. The client
checks both returned values before publishing. The CLI stages private
recording copies beside the export for a pinned job. Allow space for all
distinct recordings. See [source verification](../../docs/agent-edits.md#pin-the-recordings).

Progress reports command start and successful completion. Failures raise
`EditError` with a CLI code, or a local filesystem or JSON exception during
staging. A cancelled task terminates the child process group. Rendering
uses a private cache per job and publishes the completed MP4 through an
exclusive hard link. Use a local filesystem supporting hard links. For
persistent cache reuse use the Node SDK.

For multi-writer edits, read `history`, plan on a `checkout`, then `commit`
against the original project with the observed generation, baseRevision
and a unique requestId. If cancelled during a commit, retry that identical
request to learn whether publication succeeded. See [the tests](test_editor.py)
for undo, idempotency, stale requests and cancellation.

## Review a render

Keep the render result together with the saved revision. Both review methods
require the CLI to return an output digest. Older protocol 1 render results
without a digest cannot be used for verified review.

```python
rendered = await client.render(revision, "review.mp4", revision=saved["revision"])
audit = await client.audit_export(rendered)
if not audit["passed"]:
    raise RuntimeError(audit["issues"])
board = await client.storyboard(rendered, "review-joins", project=revision)
for sample in board["samples"]:
    print(sample["frame"], Path(board["output"]) / sample["file"])
```

Check `issues` even on a passing audit for listening review. An
`AUDIO_GAP` or `AUDIO_OVERLAP` fails the audit even if both streams start
and end together. Its `deltaSeconds` gives the largest signed displacement
and `occurrences` counts crossings in that direction.

Use a new folder for each board. Supply either the saved project to sample
the joins or `frames=[0, rendered["frames"] - 1]` to inspect boundaries.
Use `max_edge=960` for larger PNGs. The client stages files privately,
reserves a fresh output directory and links the manifest last. Cancellation
during decoding discards the staging folder. A changed project returns
`STALE_REVISION` for join sampling. A different MP4 returns `EXPORT_MISMATCH`.
See [export verification](../../docs/quality-audit.md#inspect-the-exported-recording)
for scratch space and review limits.

## Local distribution and protocol

From the repository root, create a new zipimport archive with
`python3 -B packages/python/pack.py /tmp/kavio-editor.zip`. Record the
printed SHA-256. Add the trusted archive to PYTHONPATH to import the module
from another directory. It contains source, this guide, license and notices.
It has no installation hooks. The Kavio executable remains a separate
prerequisite. No public Python package is published by this command.

The client sends `--editor-protocol=1` immediately after the command name.
The CLI checks this before reading or writing a project and echoes the integer
`editorProtocol` on success and structured errors. The client rejects
missing or unexpected versions. An older strict CLI rejects the unknown
option before editing. Unversioned CLI calls retain their existing envelope.
Additive response fields are allowed. Removing fields, changing error
semantics or changing timing units requires a new protocol number.

### Local wheel candidate

Build into a fresh directory from the repository root.

```sh
out=$(mktemp -d)
python3 -I -B packages/python/pack.py --wheel "$out"
```

Record the returned filename, version and SHA-256. The provisional
distribution name is `kitsra-kavio-editor`. Its version appends `.dev0` to
the CLI version for local testing. The import stays `kavio_editor`. The
wheel carries the same source as the ZIP, a `py.typed` marker, license
and notices. Rebuilding in the same directory refuses to overwrite a file.
The pure Python wheel tag describes the client code. Subprocess management
still requires POSIX and the CLI must be provisioned separately.

Run `KAVIO_TEST_PYTHON=1 node scripts/verify-editor-packages.mjs` from the
built workspace for [package qualification](../../docs/editor-release.md#verify-the-package-set).
This verifies extracted files and executes both clients in isolated Python
processes. Installer compatibility, distribution ownership and public
release approval remain open.

## Transcribe once and reuse

With a trusted local Faster Whisper runtime configured for the CLI, create
a new private transcript and reuse it across projects.

```python
receipt = await client.transcribe("take.mp4", "take.words.json", language="en")
print(receipt["words"], receipt["sourceSha256"])
await client.ingest(["take.mp4"], "rough", transcripts=[receipt["output"]])
await client.ingest(["take.mp4"], "vertical", transcripts=[receipt["output"]])
```

Only `transcribe` needs the speech runtime. Omit `language` for automatic
detection. The file contains the full transcript. Store it privately.
`ingest` checks the recording bytes against the saved digest and raises
`EditError` with code `TRANSCRIPT_MISMATCH` before publishing a project if
the recording changed. Plain word arrays still work without this check.
See [source binding](../../docs/recording-analysis.md#reuse-a-transcript).

## Offline ingest and speaker search

With an initialized Editor and a dedicated output directory that does not
exist yet, ingest one recording and its timed-word JSON. Supply one transcript
per recording or explicitly choose `no_speech=True`. A channel label maps
to an isolated microphone. Use `rttm=[...]` for existing speaker annotations.

```python
await client.ingest(["take.mp4"], "cut", transcripts=["words.json"], fps=24)
project = Path("cut/edit.json")
report = Path("cut/analysis.json")
analysis = await client.analyze(project, report, channels=["host"])
hits = await client.search(project, analysis["revision"], "next quarter",
                           analysis=report, speaker="host", limit=10)
```

Search sends the phrase on stdin. Paths and optional speaker labels are
command-line arguments. Only search authorized material. Follow nextOffset
to page and reanalyze after replacing media or changing a revision.

## Select independent excerpts

Use an authorized transcript and review the numbered quotes before selecting
one distinct ID per topic. Both calls send phrases on stdin. Keep any custom
`padding_seconds` and `max_gap_seconds` settings identical between calls.

```python
revision = (await client.inspect(project))["revision"]
queries = ["grant", "recruited"]
menu = await client.shortlist(project, revision, queries)
ids = await review_quotes(menu["choices"])  # Your reviewer returns a list of integers.
excerpts = await client.select_excerpts(project, revision, queries, menu["shortlistId"], ids)
for excerpt in excerpts:
    preview = await client.plan(project, excerpt["request"])
    print(preview["frames"])
```

Use the original project for every preview. Apply approved requests to
separate sibling files. A changed project or shortlist requires a new
review. See [selection and audio boundaries](../../docs/recording-analysis.md#cli-and-mcp-selection).

### Restrict quotes to one speaker

Use the same recording index, speaker label and analysis file for both
calls. The client sends the speaker label and phrases over stdin. The CLI
rehashes the media before returning choices or resolving an ID.

```python
await client.analyze(project, "turns.json", rttm=["take.rttm"])
scope = dict(analysis="turns.json", source_index=0, speaker="guest")
menu = await client.shortlist(project, revision, queries, **scope)
ids = await review_quotes(menu["choices"])
excerpts = await client.select_excerpts(
    project, revision, queries, menu["shortlistId"], ids, **scope
)
```

Review the [speaker coverage rules](../../docs/recording-analysis.md#select-quotes-from-one-speaker)
before interpreting an empty shortlist. A competing turn in the padding
excludes the whole quote.
