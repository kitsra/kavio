import asyncio
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from kavio_editor import Editor, EditError
from revise import preview

CLI = ("node", str(Path(__file__).resolve().parents[2] / "bin/kavio.js"))


class EditorTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.project = self.root / "source edit.json"
        self.project.write_text(json.dumps(dict(
            version=1, source="take.mp4", width=320, height=180, duration=1, fps=30,
            audio=False, words=[], scenes=[dict(id="s", start=0, end=1)])))
        self.events = []
        self.editor = Editor(CLI, progress=lambda *event: self.events.append(event))

    async def test_speaker_selection_export(self):
        import math
        import struct
        media = self.root / "take.mp4"
        # The same sentence occurs on the left mic, then the right, then both.
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                        "color=black:s=320x180:r=30:d=1[a];color=white:s=320x180:r=30:d=1[b];"
                        "color=gray:s=320x180:r=30:d=1[c];[a][b][c]concat=n=3:v=1:a=0",
                        "-f", "lavfi", "-i", "aevalsrc=0.1*sin(2*PI*480*t)*(lt(t\\,1)+gte(t\\,2))"
                        "|0.1*sin(2*PI*960*t)*gte(t\\,1):s=48000:d=3",
                        "-c:v", "libx264", "-c:a", "aac", str(media)], check=True)
        project = json.loads(self.project.read_text())
        project.update(duration=3, audio=True, captions=False,
                       words=[dict(word="Again.", start=i+0.3, end=i+0.7) for i in range(3)])
        project["scenes"][0]["end"] = 3
        self.project.write_text(json.dumps(project))
        original = self.project.read_bytes()
        e, p = self.editor, self.project
        rev = (await e.inspect(p))["revision"]
        report = self.root / "report.json"
        await e.analyze(p, report, channels=["host", "guest"])
        self.assertEqual(len((await e.shortlist(p, rev, ["again"]))["choices"]), 3)
        for i, speaker in enumerate(["host", "guest"]):
            scope = dict(analysis=report, speaker=speaker, source_index=0)
            menu = await e.shortlist(p, rev, ["again"], **scope)
            self.assertEqual(menu["choices"], [dict(choice=1, text="Again.")])
            selected = await e.select_excerpts(p, rev, ["again"], menu["shortlistId"], [1], **scope)
            self.assertEqual(selected[0]["first"], i)
            saved, output = self.root / (speaker+".json"), self.root / (speaker+".mp4")
            result = await e.apply(p, selected[0]["request"], saved)
            self.assertEqual((await e.render(saved, output, revision=result["revision"]))["frames"], 18)
            def decode(*args):
                return subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(output), *args, "-"])
            luma = decode("-an", "-vf", "scale=1:1", "-pix_fmt", "gray", "-f", "rawvideo")
            self.assertEqual(len(luma), 18)
            self.assertTrue(all(abs(value-i*255) < 6 for value in luma))
            pcm = decode("-vn", "-ar", "48000", "-ac", "2", "-f", "f32le")
            for frame in range(18):
                # Test 25 ms in each frame, avoiding encoder edges.
                samples = list(struct.iter_unpack("<ff", pcm[(frame*1600+200)*8:(frame*1600+1400)*8]))
                self.assertEqual(len(samples), 1200)
                for channel in [0, 1]:
                    rms = math.sqrt(sum(pair[channel]**2 for pair in samples)/len(samples))
                    if channel == i:
                        self.assertGreater(rms, 0.02)
                    else:
                        self.assertLess(rms, 0.001)
        self.assertEqual(original, self.project.read_bytes())

    async def test_speaker_excerpts(self):
        import hashlib
        e, p = self.editor, self.project
        project = json.loads(p.read_text())
        project["words"] = [dict(word="Again.", start=0.1, end=0.3),
                            dict(word="Again.", start=0.6, end=0.9)]
        p.write_text(json.dumps(project))
        media = self.root / "take.mp4"
        media.write_bytes(b"recording")
        rev = (await e.inspect(p))["revision"]
        analysis = self.root / "speakers.json"
        turns = [dict(speaker="host", start=0, end=0.4), dict(speaker="guest", start=0.5, end=1)]
        row = dict(sourceIndex=0, duration=1, sha256=hashlib.sha256(media.read_bytes()).hexdigest(),
                   speakers=dict(id="manual", version="1", turns=turns))
        analysis.write_text(json.dumps(dict(version=1, revision=rev, recordings=[row])))
        options = dict(analysis=analysis, speaker="guest", source_index=0)
        menu = await e.shortlist(p, rev, ["again"], **options)
        self.assertEqual(menu["choices"], [dict(choice=1, text="Again.")])
        token = menu["shortlistId"]
        selected = await e.select_excerpts(p, rev, ["again"], token, [1], **options)
        self.assertEqual(selected[0]["first"], 1)
        self.assertEqual((await e.plan(p, selected[0]["request"]))["frames"], 15)
        with self.assertRaises(ValueError):
            await e.shortlist(p, rev, ["again"], speaker="guest")
        media.write_bytes(b"replaced")
        with self.assertRaises(EditError) as stale:
            await e.select_excerpts(p, rev, ["again"], token, [1], **options)
        self.assertEqual(stale.exception.code, "STALE_REVISION")

    async def test_excerpt_requests(self):
        e, p = self.editor, self.project
        project = json.loads(p.read_text())
        project["words"] = [dict(word="Fáilte.", start=0.1, end=0.3),
                            dict(word="Slán.", start=0.6, end=0.9)]
        p.write_text(json.dumps(project))
        before = p.read_bytes()
        rev = (await e.inspect(p))["revision"]
        queries = ["fáilte", "slán"]
        menu = await e.shortlist(p, rev, queries)
        self.assertEqual(menu["choices"], [{"choice": 1, "text": "Fáilte."}, {"choice": 2, "text": "Slán."}])
        token = menu["shortlistId"]
        choices = await e.select_excerpts(p, rev, queries, token, [2, 1])
        self.assertEqual([x["first"] for x in choices], [1, 0])
        for item, frames in zip(choices, [15, 12]):
            self.assertEqual((await e.plan(p, item["request"]))["frames"], frames)
        for args in [(queries, [1, 1]), (queries[::-1], [1, 2])]:
            with self.assertRaises(EditError) as invalid:
                await e.select_excerpts(p, rev, args[0], token, args[1])
            self.assertEqual(invalid.exception.code, "INVALID_EDIT")
        with self.assertRaises(EditError) as stale:
            await e.select_excerpts(p, "stale", queries, token, [1, 2])
        self.assertEqual(stale.exception.code, "STALE_REVISION")
        self.assertEqual(p.read_bytes(), before)
        self.assertEqual(list(self.root.iterdir()), [p])

    async def test_word_cut_review(self):
        p = self.project
        project = json.loads(p.read_text())
        project.update(audio=True, words=[dict(word="private", start=0.25, end=0.51),
                                        dict(word="next", start=0.52, end=0.83)],
                       audioClips=[dict(id="room", sourceIndex=0, startFrame=2, offsetFrames=6, durationFrames=15)])
        p.write_text(json.dumps(project))
        request = dict(baseRevision=(await self.editor.inspect(p))["revision"],
                       operations=[dict(op="remove_words", indexes=[0])])
        preview = await self.editor.plan(p, request)
        output = self.root / "cut.json"
        saved = await self.editor.apply(p, request, output)
        for info in (preview, saved, await self.editor.inspect(output)):
            self.assertEqual(info["wordCutReview"], dict(sharedWordCount=1, sharedWordIndexes=[1],
                replayCount=1, replays=[dict(lane="audioClip", index=0, sourceIndex=0, startFrame=3, endFrame=12)]))

    async def test_revision(self):
        e, p = self.editor, self.project
        info = await e.inspect(p)
        request = dict(baseRevision=info["revision"], operations=[
            dict(op="trim_scene", id="s", start=0.2, end=1)])
        plan = await e.plan(p, request)
        reviewed = await e.review(p, request)
        self.assertEqual(reviewed["review"], plan["review"])
        self.assertEqual(reviewed["revision"], plan["revision"])
        self.assertEqual(reviewed["audit"]["issues"][0]["code"], "MEDIA_MISSING")
        self.assertEqual(list(self.root.iterdir()), [p])
        output = self.root / "v2.json"
        self.assertEqual((await e.apply(p, request, output))["revision"], plan["revision"])
        with self.assertRaises(EditError) as invalid:
            await e.plan(output, request)
        self.assertEqual(invalid.exception.code, "STALE_REVISION")
        commit = dict(request, generation=0, requestId="first")
        self.assertFalse((await e.commit(p, commit))["replayed"])
        self.assertTrue((await e.commit(p, commit))["replayed"])
        head = (await e.history(p))["head"]
        self.assertEqual(head["revision"], plan["revision"])
        await e.checkout(p, 1, self.root / "branch.json")
        restored = await e.commit(p, dict(generation=1, baseRevision=head["revision"],
                                          requestId="undo", restoreGeneration=0))
        self.assertEqual(restored["head"]["revision"], info["revision"])
        self.assertEqual(self.events[:2], [("edit-inspect", "started"), ("edit-inspect", "finished")])

    async def test_typescript_parity(self):
        module = Path(__file__).resolve().parents[1] / "render/examples/revise.mts"
        code = """
          import { readFileSync } from "node:fs";
          const { preview } = await import(process.argv[1]);
          console.log(JSON.stringify(preview(JSON.parse(readFileSync(process.argv[2], "utf8")))));
        """
        expected = json.loads(await asyncio.to_thread(subprocess.check_output,
            ["node", "--experimental-strip-types", "--input-type=module", "-e", code,
             module.as_uri(), str(self.project)]))
        result = await preview(self.editor, self.project)
        for key in ("revision", "frames", "diff", "baseRevision", "scenes"):
            self.assertEqual(result[key], expected[key])

    async def test_render(self):
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                        "color=red:s=320x180:r=30:d=1", str(self.root / "take.mp4")], check=True)
        output = self.root / "result.mp4"
        info = await self.editor.inspect(self.project)
        identity = await self.editor.identity(self.project)
        self.assertEqual(identity["revision"], info["revision"])
        with self.assertRaises(EditError) as mismatch:
            await self.editor.render(self.project, output, revision=info["revision"], expected_source_digest="0"*64)
        self.assertEqual(mismatch.exception.code, "SOURCE_MISMATCH")
        self.assertFalse(output.exists())
        result = await self.editor.render(self.project, output, revision=info["revision"],
                                          expected_source_digest=identity["sourceDigest"])
        self.assertEqual(result["sourceDigest"], identity["sourceDigest"])
        self.assertEqual(result["revision"], info["revision"])
        self.assertEqual(result["frames"], 30)
        self.assertGreater(output.stat().st_size, 0)
        with self.assertRaises(FileExistsError):
            await self.editor.render(self.project, output)
        self.assertFalse(list(self.root.glob(".kavio*")))

    async def test_verified_export_review(self):
        import hashlib
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                        "color=red:s=320x180:r=30:d=1", str(self.root / "take.mp4")], check=True)
        video = self.root / "export.mp4"
        result = await self.editor.render(self.project, video)
        self.assertEqual(result["sha256"], hashlib.sha256(video.read_bytes()).hexdigest())
        report = await self.editor.audit_export(result)
        self.assertTrue(report["passed"])
        self.assertEqual(report["sha256"], result["sha256"])
        target = self.root / "board"
        board = await self.editor.storyboard(result, target, project=self.project, max_edge=80)
        self.assertEqual(board["output"], str(target))
        self.assertEqual([s["frame"] for s in board["samples"]], [0, 15, 29])
        self.assertEqual(json.loads((target / "manifest.json").read_text())["sha256"], result["sha256"])
        for sample in board["samples"]:
            self.assertEqual(sample["width"], 80)
            self.assertEqual(hashlib.sha256((target / sample["file"]).read_bytes()).hexdigest(), sample["sha256"])
        self.assertEqual(self.events[-1], ("storyboard", "finished"))
        with self.assertRaises(FileExistsError):
            await self.editor.storyboard(result, target, frames=[1])
        new = self.root / "other"
        with self.assertRaises(EditError) as changed:
            await self.editor.storyboard(dict(result, revision="old"), new, project=self.project)
        self.assertEqual(changed.exception.code, "STALE_REVISION")
        video.write_bytes(b"substituted")
        for review in (self.editor.audit_export(result), self.editor.storyboard(result, new, frames=[0])):
            with self.assertRaises(EditError) as mismatch:
                await review
            self.assertEqual(mismatch.exception.code, "EXPORT_MISMATCH")
        self.assertFalse(new.exists())
        self.assertFalse(list(self.root.glob(".kavio*")))

    async def test_export_with_internal_audio_gap(self):
        import hashlib
        video = self.root / "gap.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=160x90:r=30:d=2",
                        "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=2",
                        "-af", "aselect='not(between(t,0.5,0.8))'", "-c:v", "libx264",
                        "-c:a", "aac", str(video)], check=True)
        digest = hashlib.sha256(video.read_bytes()).hexdigest()
        report = await self.editor.audit_export(dict(output=str(video), sha256=digest))
        self.assertEqual(report["sha256"], digest)
        self.assertFalse(report["passed"])
        self.assertEqual((report["startDeltaSeconds"], report["endDeltaSeconds"]), (0, 0))
        gap, = report["issues"]
        self.assertEqual((gap["code"], gap["startFrame"], gap["endFrame"]), ("AUDIO_GAP", 15, 25))
        self.assertEqual(gap["occurrences"], 1)
        self.assertAlmostEqual(gap["deltaSeconds"], 14336 / 48000)

    async def test_cancel_storyboard(self):
        flag = self.root / "started"
        script = ("import sys,time,pathlib,os; "
                  "pathlib.Path(os.environ['TMPDIR'], 'snapshot.mp4').write_bytes(b'private'); "
                  "pathlib.Path(sys.argv[1]).touch(); time.sleep(30)")
        editor = Editor((sys.executable, "-c", script, str(flag)))
        result = dict(output=str(self.root / "input.mp4"), sha256="0" * 64, frames=30)
        task = asyncio.create_task(editor.storyboard(result, self.root / "board", frames=[1]))
        for _ in range(200):
            if flag.exists():
                break
            await asyncio.sleep(0.01)
        self.assertTrue(flag.exists())
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await asyncio.wait_for(task, timeout=2)
        self.assertFalse((self.root / "board").exists())
        self.assertFalse(list(self.root.glob(".kavio*")))

    async def test_stale_render_is_rejected_before_source_access(self):
        info = await self.editor.inspect(self.project)
        snapshot = json.loads(self.project.read_text())
        snapshot["scenes"][0]["start"] = 0.1
        self.project.write_text(json.dumps(snapshot))
        output = self.root / "stale.mp4"
        with self.assertRaises(EditError) as failure:
            await self.editor.render(self.project, output, revision=info["revision"])
        self.assertEqual(failure.exception.code, "STALE_REVISION")
        self.assertFalse(output.exists())
        self.assertFalse(list(self.root.glob(".kavio*")))

    async def test_cancel(self):
        flag = self.root / "started"
        script = "import sys,time,pathlib;pathlib.Path(sys.argv[1]).touch();time.sleep(30)"
        editor = Editor((sys.executable, "-c", script, str(flag)))
        output = self.root / "never.mp4"
        task = asyncio.create_task(editor.render(self.project, output))
        for _ in range(200):
            if flag.exists():
                break
            await asyncio.sleep(0.01)
        self.assertTrue(flag.exists())
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await asyncio.wait_for(task, timeout=2)
        self.assertFalse(output.exists())
        self.assertFalse(list(self.root.glob(".kavio*")))

    async def test_transport(self):
        for command, code in [(("/missing-kavio",), "CLI_UNAVAILABLE"),
                              ((sys.executable, "-c", "print('wrong')"), "CLI_PROTOCOL")]:
            with self.assertRaises(EditError) as failure:
                await Editor(command).inspect(self.project)
            self.assertEqual(failure.exception.code, code)

    async def test_protocol_mismatch_is_rejected_before_publication(self):
        target = self.root / "must-not-exist.json"
        request = self.root / "request.json"
        info = await self.editor.inspect(self.project)
        request.write_text(json.dumps({"baseRevision": info["revision"], "operations": [
            {"op": "set_captions", "enabled": False}]}))
        result = subprocess.run([*CLI, "--json", "edit-apply", "--editor-protocol=2",
                                 str(self.project), "--ops", str(request), "--out", str(target)],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stdout)["errors"][0]["code"], "CLI_PROTOCOL")
        self.assertFalse(target.exists())
        for version in (None, True, 2):
            data = {"ok": True, "command": "edit-inspect", "editorProtocol": version}
            script = "print(" + repr(json.dumps(data)) + ")"
            with self.assertRaises(EditError) as failure:
                await Editor((sys.executable, "-c", script)).inspect(self.project)
            self.assertEqual(failure.exception.code, "CLI_PROTOCOL")

    async def test_isolated_archive(self):
        from pack import pack
        archive = self.root / "editor.zip"
        self.assertEqual(pack(archive), pack(self.root / "other.zip"))
        with self.assertRaises(FileExistsError):
            pack(archive)
        script = """
import asyncio, json, sys
sys.path.insert(0,sys.argv[1])
from kavio_editor import Editor
print(json.dumps(asyncio.run(Editor(sys.argv[3:]).inspect(sys.argv[2]))))
"""
        output = await asyncio.to_thread(subprocess.check_output,
            [sys.executable, "-I", "-B", "-c", script, str(archive), str(self.project), *CLI], cwd=self.root)
        self.assertEqual(json.loads(output)["revision"], (await self.editor.inspect(self.project))["revision"])

    async def test_ingest_and_speaker_search(self):
        take = self.root / "private recording.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=blue:s=320x180:r=24:d=1",
                        "-f", "lavfi", "-i", "sine=f=600:d=1", "-c:v", "libx264", "-c:a", "aac", str(take)], check=True)
        words = self.root / "private words.json"
        words.write_text(json.dumps([{"word": "Café", "start": 0.1, "end": 0.3}]))
        out = self.root / "interview"
        result = await self.editor.ingest([take, take], out, transcripts=[words, words], fps=24)
        self.assertEqual((result["frames"], result["words"]), (48, 2))
        project = out / "edit.json"
        report = out / "analysis.json"
        analysis = await self.editor.analyze(project, report, channels=["host"])
        page = await self.editor.search(project, analysis["revision"], "CAFÉ", analysis=report, speaker="host", limit=1)
        self.assertEqual(page["matches"][0]["speakers"], ["host"])
        self.assertEqual(page["nextOffset"], 1)
        next_page = await self.editor.search(project, analysis["revision"], "CAFÉ", offset=page["nextOffset"])
        self.assertEqual(next_page["matches"][0]["sourceIndex"], 1)
        with self.assertRaises(EditError) as failure:
            await self.editor.search(project, "0" * 64, "CAFÉ")
        self.assertEqual(failure.exception.code, "STALE_REVISION")
        with self.assertRaises(ValueError):
            await self.editor.ingest([take], out)
        with self.assertRaises(ValueError):
            await self.editor.ingest([take], out, transcripts=[words], no_speech=True)
        silent = await self.editor.ingest([take], self.root / "silent", no_speech=True)
        self.assertEqual(silent["words"], 0)

    async def test_private_phrase_is_only_sent_on_stdin(self):
        script = """
import sys, json
assert 'private phrase' not in ' '.join(sys.argv)
assert sys.stdin.read() == 'private phrase'
print(json.dumps(dict(command='edit-search', editorProtocol=1, ok=True, matches=[], nextOffset=None)))
"""
        editor = Editor((sys.executable, "-c", script))
        page = await editor.search(self.project, "a" * 64, "private phrase")
        self.assertEqual(page["matches"], [])


class TranscriptTest(unittest.IsolatedAsyncioTestCase):
    async def test_bound_transcript_reuse_without_worker(self):
        import hashlib
        import os
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            take = root / "take.mp4"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=blue:s=320x180:r=24:d=1",
                            "-f", "lavfi", "-i", "sine=f=600:d=1", "-c:v", "libx264", "-c:a", "aac", str(take)], check=True)
            worker = root / "worker"
            worker.write_text("""#!/bin/sh
[ "$8" = "--language" ] && [ "$9" = "en" ] || exit 1
echo '[{"word":"demo","start":0.2,"end":0.7}]'
""")
            worker.chmod(0o700)
            output = root / "words.json"
            client = Editor(CLI)
            with self.assertRaises(ValueError):
                await client.transcribe(take, output, language="--no-speech")
            with patch.dict(os.environ, KAVIO_WHISPER_PYTHON=str(worker), KAVIO_WHISPER_MODEL=work):
                result = await client.transcribe(take, output, language="en")
                self.assertEqual(result["sourceSha256"], hashlib.sha256(take.read_bytes()).hexdigest())
                self.assertEqual(result["words"], 1)
                self.assertEqual(output.stat().st_mode & 0o077, 0)
                data = output.read_bytes()
                with self.assertRaises(EditError):
                    await client.transcribe(take, output, language="en")
                self.assertEqual(output.read_bytes(), data)
                worker.unlink()
                reused = await client.ingest([take, take], root / "cut", transcripts=[output, output])
                self.assertEqual(reused["words"], 2)
                take.write_bytes(take.read_bytes() + b"changed")
                with self.assertRaises(EditError) as failure:
                    await client.ingest([take], root / "failed", transcripts=[output])
                self.assertEqual(failure.exception.code, "TRANSCRIPT_MISMATCH")
                self.assertFalse((root / "failed").exists())
