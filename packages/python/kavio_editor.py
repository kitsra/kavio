"""Async bindings for the local Kavio editor CLI. Python 3.9+, POSIX."""
from __future__ import annotations

import asyncio
import json
import os
import re
import signal
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any, Callable, Literal, Mapping, Optional, Sequence, TypedDict, Union, cast

PathLike = Union[str, Path]
Progress = Callable[[str, Literal["started", "finished"]], None]
Result = dict[str, Any]
EDITOR_PROTOCOL = 1


class TranscriptFile(TypedDict):
    output: str
    words: int
    sourceSha256: str


class Ingest(TypedDict):
    output: str
    scenes: int
    words: int
    frames: int


class AnalysisFile(TypedDict):
    revision: str
    output: str


class Occurrence(TypedDict):
    id: str
    startFrame: int
    endFrame: int


class Match(TypedDict):
    first: int
    last: int
    sourceIndex: int
    start: float
    end: float
    speakers: list[str]
    occurrences: list[Occurrence]


class SearchPage(TypedDict):
    revision: str
    matches: list[Match]
    nextOffset: Optional[int]


class Quote(TypedDict):
    choice: int
    text: str


class Shortlist(TypedDict):
    revision: str
    shortlistId: str
    choices: list[Quote]


class GainKey(TypedDict):
    frame: int
    value: float


class _SceneAudio(TypedDict, total=False):
    audioGain: float
    audioPan: float
    audioMuted: bool
    audioEnvelope: list[GainKey]


class Scene(_SceneAudio):
    id: str
    start: float
    end: float
    startFrame: int
    durationFrames: int
    sourceIndex: int


class WordReplay(TypedDict):
    lane: Literal["scene", "audioClip"]
    index: int
    sourceIndex: int
    startFrame: int
    endFrame: int


class WordCutReview(TypedDict):
    sharedWordCount: int
    sharedWordIndexes: list[int]
    replayCount: int
    replays: list[WordReplay]


class _InspectionReview(TypedDict, total=False):
    wordCutReview: WordCutReview


class Inspection(_InspectionReview):
    revision: str
    frames: int
    fps: int
    scenes: list[Scene]
    captions: bool
    wordCount: int


class ReviewFrames(TypedDict):
    frames: list[int]
    totalCandidates: int
    truncated: bool


class Plan(Inspection):
    review: ReviewFrames
    baseRevision: str
    diff: Result
    estimatedInvalidatedScenes: list[str]


class ReviewedPlan(Plan):
    audit: Optional[Result]
    suggestions: list[Result]


class Entry(TypedDict):
    generation: int
    revision: str


class History(TypedDict):
    head: Entry
    entries: list[Entry]
    nextBefore: Optional[int]
    inspection: Inspection


class Receipt(TypedDict):
    committed: Entry
    head: Entry
    replayed: bool


class RecordingIdentity(TypedDict):
    sourceIndex: int
    sha256: str
    occurrence: int


class WordIdentity(TypedDict):
    index: int
    sourceIndex: int
    id: str


class Identity(TypedDict):
    version: Literal[1]
    revision: str
    sourceDigest: str
    assets: list[RecordingIdentity]
    words: list[WordIdentity]


class _ExportDigest(TypedDict, total=False):
    sha256: str
    sourceDigest: str


class Render(_ExportDigest):
    revision: str
    output: str
    frames: int
    rendered: list[str]
    reused: list[str]


class _FindingDetails(TypedDict, total=False):
    occurrences: int
    deltaSeconds: float
    clippedSamples: int
    startDeltaSeconds: float
    endDeltaSeconds: float


class Finding(_FindingDetails):
    code: str
    severity: Literal["error", "review"]
    element: str
    startFrame: int
    endFrame: int
    hint: str


class ExportAudit(TypedDict):
    backend: Literal["ffmpeg"]
    sha256: str
    fps: float
    peak: float
    clippedSamples: int
    startDeltaSeconds: float
    endDeltaSeconds: float
    issues: list[Finding]
    passed: bool


class FrameSample(TypedDict):
    frame: int
    file: str
    width: int
    height: int
    sha256: str


class Storyboard(TypedDict):
    backend: Literal["ffmpeg"]
    sha256: str
    output: str
    samples: list[FrameSample]


class Request(TypedDict):
    baseRevision: str
    operations: list[Mapping[str, Any]]


class Excerpt(TypedDict):
    first: int
    last: int
    start: float
    end: float
    sourceIndex: int
    request: Request


class Commit(Request):
    generation: int
    requestId: str


class Restore(TypedDict):
    baseRevision: str
    generation: int
    requestId: str
    restoreGeneration: int


class EditError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _digest(render: Render) -> str:
    value = render.get("sha256")
    if not isinstance(value, str) or not re.fullmatch("[0-9a-f]{64}", value):
        raise EditError("CLI_PROTOCOL", "Use a render result containing the output SHA-256")
    return value


class Editor:
    def __init__(self, cli: Sequence[str] = ("kavio",), *, progress: Optional[Progress] = None):
        if isinstance(cli, str) or not cli:
            raise ValueError("Provide the CLI as an argument sequence")
        self.cli = tuple(cli)
        self.progress = progress

    async def _run(self, command: str, project: PathLike, *args: str, stdin: Optional[bytes] = None, scratch: Optional[str] = None) -> Result:
        if self.progress:
            self.progress(command, "started")
        try:
            child = await asyncio.create_subprocess_exec(
                *self.cli, "--json", command, f"--editor-protocol={EDITOR_PROTOCOL}",
                str(Path(project).absolute()), *args,
                stdin=asyncio.subprocess.PIPE if stdin is not None else asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
                start_new_session=True,
                env=None if scratch is None else {**os.environ, "TMPDIR": scratch},
            )
        except OSError as error:
            raise EditError("CLI_UNAVAILABLE", str(error)) from error
        try:
            stdout, _ = await child.communicate(stdin)
        except asyncio.CancelledError:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            await child.communicate()
            raise
        try:
            result = json.loads(stdout)
            if not isinstance(result, dict) or result.get("command") != command:
                raise ValueError()
            if type(result.get("editorProtocol")) is not int or result["editorProtocol"] != EDITOR_PROTOCOL:
                raise EditError("CLI_PROTOCOL", "Expected Kavio editor protocol 1")
            if child.returncode or result.get("ok") is not True:
                issue = result["errors"][0]
                raise EditError(issue["code"], issue["message"])
        except (ValueError, KeyError, TypeError, IndexError) as error:
            raise EditError("CLI_PROTOCOL", "Expected an editor JSON response") from error
        if self.progress and command not in ("edit-render", "storyboard", "audit-media"):
            self.progress(command, "finished")
        return result

    async def transcribe(self, recording: PathLike, output: PathLike, *,
                         language: Optional[str] = None) -> TranscriptFile:
        """Create a reusable local transcript bound to the exact recording bytes."""
        destination = os.path.abspath(output)
        args = ["--bind-source", "--out", destination]
        if language is not None:
            if not isinstance(language, str) or not re.fullmatch("[a-z]{2,3}", language):
                raise ValueError("Expected a lowercase two- or three-letter language code")
            args.append("--language=" + language)
        result = await self._run("transcribe", recording, *args)
        if (not isinstance(result.get("sourceSha256"), str)
                or not re.fullmatch("[0-9a-f]{64}", result["sourceSha256"])
                or type(result.get("words")) is not int or result["words"] < 0
                or result.get("output") != destination):
            raise EditError("CLI_PROTOCOL", "Expected a source-bound transcript result")
        return cast(TranscriptFile, result)

    async def ingest(self, recordings: Sequence[PathLike], output: PathLike, *,
                     transcripts: Optional[Sequence[PathLike]] = None, no_speech: bool = False,
                     fps: int = 30, captions: bool = True) -> Ingest:
        if isinstance(recordings, (str, Path)) or not recordings:
            raise ValueError("Provide a sequence of recording paths")
        if type(no_speech) is not bool or type(captions) is not bool or type(fps) is not int or not 1 <= fps <= 120:
            raise ValueError("Expected boolean speech and caption flags and an integer fps from 1 to 120")
        if (transcripts is not None) == no_speech:
            raise ValueError("Choose transcripts or no_speech=True")
        args = [str(Path(recording).absolute()) for recording in recordings[1:]]
        args.extend(["--fps", str(fps), "--out", str(Path(output).absolute())])
        if transcripts is not None:
            if isinstance(transcripts, (str, Path)) or len(transcripts) != len(recordings):
                raise ValueError("Provide one transcript path per recording")
            for transcript in transcripts:
                args.extend(["--words", str(Path(transcript).absolute())])
        else:
            args.append("--no-speech")
        if not captions:
            args.append("--no-captions")
        return cast(Ingest, await self._run("edit", recordings[0], *args))

    async def analyze(self, project: PathLike, output: PathLike, *,
                      channels: Optional[Sequence[str]] = None,
                      rttm: Optional[Sequence[PathLike]] = None, threshold: float = 0.3) -> AnalysisFile:
        args = ["--out", str(Path(output).absolute()), "--threshold", str(threshold)]
        if channels is not None:
            if rttm is not None or not channels or isinstance(channels, str) or any("," in label for label in channels):
                raise ValueError("Choose distinct channel labels or one RTTM file per recording")
            args.append("--channels=" + ",".join(channels))
        if rttm is not None:
            if not rttm or isinstance(rttm, (str, Path)):
                raise ValueError("Provide a sequence of RTTM paths")
            for file in rttm:
                args.extend(["--rttm", str(Path(file).absolute())])
        return cast(AnalysisFile, await self._run("edit-analyze", project, *args))

    async def search(self, project: PathLike, revision: str, query: str, *,
                     analysis: Optional[PathLike] = None, speaker: Optional[str] = None,
                     offset: int = 0, limit: int = 20) -> SearchPage:
        args = ["--revision", revision, "--query-stdin", "--offset", str(offset), "--limit", str(limit)]
        if analysis is not None:
            args.extend(["--analysis", str(Path(analysis).absolute())])
        if speaker is not None:
            if analysis is None:
                raise ValueError("Speaker search requires an analysis report")
            args.append("--speaker=" + speaker)
        return cast(SearchPage, await self._run("edit-search", project, *args, stdin=query.encode("utf-8")))

    async def _excerpts(self, project: PathLike, revision: str, queries: Sequence[str],
                        padding_seconds: float, max_gap_seconds: float, analysis: Optional[PathLike],
                        speaker: Optional[str], source_index: Optional[int], **fields: Any) -> Result:
        if isinstance(queries, str):
            raise ValueError("Provide a sequence of phrases")
        payload = dict(queries=list(queries), paddingSeconds=padding_seconds,
                       maxGapSeconds=max_gap_seconds, **fields)
        args = []
        if analysis is not None or speaker is not None or source_index is not None:
            if analysis is None or speaker is None or source_index is None:
                raise ValueError("Provide analysis, speaker and source_index together")
            args = ["--analysis", str(Path(analysis).absolute())]
            payload.update(speaker=speaker, sourceIndex=source_index)
        return await self._run("edit-excerpts", project, "--revision", revision, "--request-stdin", *args,
                               stdin=json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8"))

    async def shortlist(self, project: PathLike, revision: str, queries: Sequence[str], *,
                        padding_seconds: float = 0.1, max_gap_seconds: float = 1.5,
                        analysis: Optional[PathLike] = None, speaker: Optional[str] = None,
                        source_index: Optional[int] = None) -> Shortlist:
        return cast(Shortlist, await self._excerpts(project, revision, queries, padding_seconds, max_gap_seconds,
                                                     analysis, speaker, source_index))

    async def select_excerpts(self, project: PathLike, revision: str, queries: Sequence[str],
                              shortlist_id: str, ids: Sequence[int], *, padding_seconds: float = 0.1,
                              max_gap_seconds: float = 1.5, analysis: Optional[PathLike] = None,
                              speaker: Optional[str] = None, source_index: Optional[int] = None) -> list[Excerpt]:
        result = await self._excerpts(project, revision, queries, padding_seconds, max_gap_seconds,
                                      analysis, speaker, source_index, shortlistId=shortlist_id, ids=list(ids))
        return cast(list[Excerpt], result["excerpts"])

    async def identity(self, project: PathLike) -> Identity:
        result = await self._run("edit-identity", project)
        if (result.get("version") != 1 or not isinstance(result.get("sourceDigest"), str)
                or not re.fullmatch("[0-9a-f]{64}", result["sourceDigest"])):
            raise EditError("CLI_PROTOCOL", "Expected an ordered source digest")
        return cast(Identity, result)

    async def inspect(self, project: PathLike) -> Inspection:
        return cast(Inspection, await self._run("edit-inspect", project))

    async def history(self, project: PathLike, *, limit: int = 20, before: Optional[int] = None) -> History:
        args = [] if before is None else ["--before", str(before)]
        return cast(History, await self._run("edit-history", project, "--limit", str(limit), *args))

    async def checkout(self, project: PathLike, generation: int, output: PathLike) -> Entry:
        return cast(Entry, await self._run("edit-checkout", project, "--generation", str(generation),
                               "--out", str(Path(output).absolute())))

    async def _request(self, command: str, project: PathLike,
                       request: Union[Request, Commit, Restore], *args: str) -> Result:
        with TemporaryDirectory(prefix="kavio-request-") as folder:
            path = Path(folder) / "request.json"
            path.write_text(json.dumps(request, allow_nan=False), encoding="utf-8")
            return await self._run(command, project, "--ops", str(path), *args)

    async def plan(self, project: PathLike, request: Request) -> Plan:
        return cast(Plan, await self._request("edit-apply", project, request, "--dry-run"))

    async def review(self, project: PathLike, request: Request) -> ReviewedPlan:
        """Check the proposed layout locally without saving a revision."""
        return cast(ReviewedPlan, await self._request("edit-apply", project, request, "--dry-run", "--audit-changes"))

    async def apply(self, project: PathLike, request: Request, output: PathLike) -> Plan:
        return cast(Plan, await self._request("edit-apply", project, request, "--out", str(Path(output).absolute())))

    async def commit(self, project: PathLike, request: Union[Commit, Restore]) -> Receipt:
        return cast(Receipt, await self._request("edit-commit", project, request))

    async def render(self, project: PathLike, output: PathLike, *, revision: Optional[str] = None,
                     expected_source_digest: Optional[str] = None) -> Render:
        # Keep locks and incomplete outputs private to this cancellable job.
        source = Path(project).absolute()
        target = Path(output).absolute()
        if target.suffix.lower() != ".mp4":
            raise EditError("INVALID_OUTPUT", "Choose an MP4 output")
        if os.path.lexists(target):
            raise FileExistsError(target)
        # Rewriting relative source paths would change the revision. Let the
        # CLI read the original once and keep its disposable cache by the MP4.
        with TemporaryDirectory(dir=target.parent, prefix=".kavio-job-") as folder:
            video = Path(folder) / "output.mp4"
            args = ["--private-cache", "--out", str(video)]
            if revision is not None:
                args.append("--revision=" + revision)
            if expected_source_digest is not None:
                if not isinstance(expected_source_digest, str) or not re.fullmatch("[0-9a-f]{64}", expected_source_digest):
                    raise ValueError("Expected the source digest from identity()")
                args.append("--source-digest=" + expected_source_digest)
            result = await self._run("edit-render", source, *args)
            if expected_source_digest is not None and result.get("sourceDigest") != expected_source_digest:
                raise EditError("CLI_PROTOCOL", "Renderer did not confirm the source digest")
            if not isinstance(result.get("revision"), str) or (revision is not None and result["revision"] != revision):
                raise EditError("CLI_PROTOCOL", "Renderer did not confirm the project revision")
            os.link(video, target)
            result["output"] = str(target)
            if self.progress:
                self.progress("edit-render", "finished")
            return cast(Render, result)

    async def audit_export(self, render: Render) -> ExportAudit:
        """Check the exact exported bytes identified by a render response."""
        digest = _digest(render)
        with TemporaryDirectory(prefix="kavio-audit-") as scratch:
            result = await self._run("audit-media", render["output"], "--expected-sha256", digest, scratch=scratch)
        if result.get("sha256") != digest or type(result.get("passed")) is not bool:
            raise EditError("CLI_PROTOCOL", "Audit did not confirm the requested export")
        if self.progress:
            self.progress("audit-media", "finished")
        return cast(ExportAudit, result)

    async def storyboard(self, render: Render, output: PathLike, *, project: Optional[PathLike] = None,
                         frames: Optional[Sequence[int]] = None, max_edge: int = 640) -> Storyboard:
        """Decode explicit frames or joins from the matching saved project."""
        digest = _digest(render)
        if (project is None) == (frames is None):
            raise EditError("INVALID_EDIT", "Choose either a project or explicit frames")
        target = Path(output).absolute()
        if os.path.lexists(target):
            raise FileExistsError(target)
        if project is not None:
            selection = ["--project", str(Path(project).absolute()), "--revision=" + render["revision"]]
        else:
            if not frames or len(frames) > 48 or any(type(f) is not int or f < 0 or f >= render["frames"] for f in frames):
                raise EditError("INVALID_EDIT", "Choose 1 to 48 in-range frames")
            selection = ["--frames", ",".join(map(str, frames))]
        with TemporaryDirectory(dir=target.parent, prefix=".kavio-board-") as folder:
            stage = Path(folder) / "samples"
            result = await self._run("storyboard", render["output"], "--expected-sha256", digest,
                                     "--max-edge", str(max_edge), *selection, "--out", str(stage), scratch=folder)
            samples = result.get("samples")
            if (result.get("sha256") != digest or not isinstance(samples, list) or not 1 <= len(samples) <= 48
                    or any(not isinstance(row, dict) or row.get("file") != f"frame-{i:03d}.png"
                           for i, row in enumerate(samples))):
                raise EditError("CLI_PROTOCOL", "Storyboard did not confirm the requested export")
            # Reserve the folder exclusively. The manifest is the completion marker.
            target.mkdir(mode=0o700)
            linked = []
            try:
                for name in [row["file"] for row in samples] + ["manifest.json"]:
                    os.link(stage / name, target / name)
                    linked.append(name)
            except OSError:
                for name in linked:
                    (target / name).unlink(missing_ok=True)
                target.rmdir()
                raise
            result["output"] = str(target)
        if self.progress:
            self.progress("storyboard", "finished")
        return cast(Storyboard, result)
