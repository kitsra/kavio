"""Exercise the staged Python client and packed CLI without installing either."""
import asyncio
import json
from pathlib import Path
import sys

wheel = sys.argv[2:] == ["--wheel"]
folder = Path("python-wheel" if wheel else "python")
bundle = Path("wheel-site" if wheel else "client.zip").resolve()
sys.path.insert(0, str(bundle))
import kavio_editor

if not kavio_editor.__file__.startswith(str(bundle) + "/"):
    raise RuntimeError("Client was not imported from the archive")


async def verify():
    editor = kavio_editor.Editor(("node", str(Path(sys.argv[1]).resolve())))
    try:
        await editor.ingest(["take.mp4"], folder, transcripts=["wrong.json"])
    except kavio_editor.EditError as error:
        if error.code != "TRANSCRIPT_MISMATCH" or folder.exists():
            raise
    else:
        raise RuntimeError("Python ingest accepted a mismatched transcript")
    await editor.ingest(["take.mp4"], folder, transcripts=["bound.json"])
    project = folder / "edit.json"
    original = await editor.inspect(project)
    shortlist = await editor.shortlist(project, original["revision"], ["demo"])
    excerpts = await editor.select_excerpts(project, original["revision"], ["demo"], shortlist["shortlistId"], [1])
    report = folder / "speakers.json"
    await editor.analyze(project, report, channels=["presenter"])
    scope = dict(analysis=report, speaker="presenter", source_index=0)
    menu = await editor.shortlist(project, original["revision"], ["demo"], **scope)
    filtered = await editor.select_excerpts(project, original["revision"], ["demo"], menu["shortlistId"], [1], **scope)
    if filtered != excerpts or menu["shortlistId"] == shortlist["shortlistId"]:
        raise RuntimeError("Speaker attribution changed the cut or lost its binding")
    excerpt = await editor.plan(project, filtered[0]["request"])
    if excerpt["frames"] != 21:
        raise RuntimeError("Excerpt preview did not match the requested timing")
    request = json.loads(Path("timed/request.json").read_text())
    if request["baseRevision"] != original["revision"]:
        raise RuntimeError("Python and CLI ingests diverged")
    preview = await editor.plan(project, request)
    path = folder / "v2.json"
    saved = await editor.apply(project, request, path)
    if saved["revision"] != preview["revision"]:
        raise RuntimeError("Revision did not match preview")
    try:
        await editor.render(path, folder / "stale.mp4", revision=original["revision"])
    except kavio_editor.EditError as error:
        if error.code != "STALE_REVISION" or (folder / "stale.mp4").exists():
            raise
    else:
        raise RuntimeError("Renderer accepted a stale revision")
    identity = await editor.identity(project)
    try:
        await editor.render(path, folder / "wrong.mp4", revision=saved["revision"], expected_source_digest="0"*64)
    except kavio_editor.EditError as error:
        if error.code != "SOURCE_MISMATCH" or (folder / "wrong.mp4").exists():
            raise
    else:
        raise RuntimeError("Renderer accepted changed sources")
    result = await editor.render(path, folder / "cut.mp4", revision=saved["revision"],
                                 expected_source_digest=identity["sourceDigest"])
    if result["revision"] != saved["revision"]:
        raise RuntimeError("Render revision did not match preview")
    audit = await editor.audit_export(result)
    board = await editor.storyboard(result, folder / "board", project=path)
    if not audit["passed"] or audit["sha256"] != result["sha256"] or board["sha256"] != result["sha256"]:
        raise RuntimeError("Review did not confirm the Python export")
    if [board["samples"][i]["frame"] for i in [0, -1]] != [0, 29]:
        raise RuntimeError("Missing first or last export frame")
    mix_request = json.loads(Path("mix-request.json").read_text())
    mix = await editor.plan("mix-input.json", mix_request)
    applied = await editor.apply("mix-input.json", mix_request, f"mix-{folder}.json")
    viewed = await editor.inspect(f"mix-{folder}.json")
    if applied["revision"] != mix["revision"] or viewed["revision"] != mix["revision"]:
        raise RuntimeError("Scene mix preview diverged from saved history")
    if not viewed["scenes"][1]["audioMuted"] or viewed["scenes"][0]["audioEnvelope"][1]["frame"] != 15:
        raise RuntimeError("Lost clip audio decisions")
    print(json.dumps({"sourceDigest": result["sourceDigest"], "mixRevision": mix["revision"], "version": sys.version.split()[0], "revision": saved["revision"], "excerptRevision": excerpt["revision"], "speakerShortlistId": menu["shortlistId"]}))


asyncio.run(verify())
