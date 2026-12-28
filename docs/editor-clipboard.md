# Editor Source-Range Clipboard

- **Layer clipboard** copies motion layers and keyframes within the motion inspector.
- **Source-range clipboard** copies an existing project recording range and pastes it as a timeline insert.

Use **Copy source range** after selecting a recording, source-in frame, and
length. Set **Sequence start** (or use the sequence-playhead control), then use
**Paste source range as insert**. Paste uses the same `insert_source` edit as the media bin and checks integer frame bounds,
project source identity, removed-word protection, animated-scene boundaries,
and frame rounding. A failed paste leaves the cut unchanged. A successful paste
is one undo/redo history entry.

`Alt+C` and `Alt+V` invoke the source-range actions only outside editable
controls. The browser keeps its usual `Ctrl`/`Cmd+C` and `Ctrl`/`Cmd+V` shortcuts. The source-range clipboard lives in memory until the editor closes. Project JSON only references existing recordings.

## Whole scenes

Click the first scene and Shift-click the last to select a consecutive range.
Either direction preserves sequence order. A normal click selects one scene.
**Move earlier** and **Move later** shift the entire selection by one
position while keeping scene IDs. **Duplicate scene** inserts new copies
after the last selected scene. Splitting and joining require a single scene.
Choose **Copy scene**, click the destination and choose **Paste after selected scene**.
The clipboard captures the selected cut, including its source range, motion layers
and clip audio settings. Later edits to the original leave the copy unchanged.
Each paste selects the new scene and adds one undo step. The clipboard remains
available for another paste until the page closes. **Cut scene** also
removes the original. Cut and paste have separate undo steps. Cutting the
last scene or shortening the program past an independent audio clip is
refused. Independent audio clips retain their sequence positions and
source markers stay with the original recordings.

The editor checks removed transcript words and the project audio envelope
budget again on paste. If the copied range would restore removed speech,
undo the removal or copy one of the retained sections instead.

For automation, the [edit operation](agent-edits.md) below inserts a copy
of two consecutive scenes before the first scene. Omit `count` for one scene. The operation reads the scene
from the revision being edited.

```json
{"op":"duplicate_scene","id":"scene-2","count":2,"toIndex":0}
```
