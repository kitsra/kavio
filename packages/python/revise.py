"""Preview a 200 ms opening trim with the built workspace CLI."""
import asyncio
import json
from pathlib import Path
import sys

from kavio_editor import Editor, Plan, Request


async def preview(editor: Editor, project: Path) -> Plan:
    info = await editor.inspect(project)
    first = info["scenes"][0]
    if first["end"] - first["start"] < 0.2 + 1 / info["fps"]:
        raise ValueError("Choose a clip with more than 200 ms plus one frame.")
    request: Request = {
        "baseRevision": info["revision"],
        "operations": [{"op": "trim_scene", "id": first["id"],
                        "start": first["start"] + 0.2, "end": first["end"]}],
    }
    return await editor.plan(project, request)


if __name__ == "__main__":
    cli = ("node", str(Path(__file__).resolve().parents[2] / "bin/kavio.js"))
    print(json.dumps(asyncio.run(preview(Editor(cli), Path(sys.argv[1])))))
