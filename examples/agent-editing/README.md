# Twenty recording edits you can run locally

Start with a built checkout, Node 22+, FFmpeg with libvpx-vp9 and libx264,
ffprobe and an existing Playwright Chromium installation. The runner draws
three original illustrated landscapes and generates silent WebM sources.
No API keys, speech model, downloaded samples or outside service are needed.

```sh
node bin/kavio.js doctor --require render --json
node examples/agent-editing/run.mjs ./recipe-gallery
node examples/agent-editing/verify.mjs ./recipe-gallery
```

Open the generated **recipe-gallery/index.html** directly in a browser. Choose
a recipe, play the result, click a colored scene or a decoded frame to seek,
then select **Open in editor**. Change the timeline and download a revision.
Keep revisions beside the three WebM recordings. The viewer plays a silent
WebM preview and links to the MP4 export. Each shot thumbnail is decoded
from the actual MP4. Use **Starting edit** to compare the original sequence.

For a single example, use a fresh output directory and a two-digit ID.

```sh
node examples/agent-editing/run.mjs ./one-recipe 02
```

## Two requests, one timeline

1. Ask for a half-second trim at the opening. Recipe 01 writes 01.json from
   base.json. The opening lasts exactly 20 frames.
2. Keep that trim and add a nameplate. Recipe 02 applies its request against
   01.json. Check that the title clears before the boat and the first cut
   is still at frame 20. Reproduce the second turn from the repository root
   with the following commands.

```sh
node bin/kavio.js edit-apply recipe-gallery/01.json --ops recipe-gallery/02.request.json --dry-run --json
node bin/kavio.js edit-apply recipe-gallery/01.json --ops recipe-gallery/02.request.json --out recipe-gallery/follow-up.json --json
node bin/kavio.js edit-render recipe-gallery/follow-up.json --out recipe-gallery/follow-up.mp4 --json
```

## Recipe map

| ID | Task | Expected result at 20 fps |
|---|---|---|
| 01 | Trim intro | 80 frames, 20 in opening |
| 02 | Follow-up title | 80 frames, title only in opening |
| 03 | Reorder | City, Ridge, Coast |
| 04 | Duplicate | 120 frames with Coast twice |
| 05 | Remove shot | 60 frames without Coast |
| 06 | Split and move | Last 15 frames return to Ridge |
| 07 | Roll | First cut at 35, second at 60 |
| 08 | Slip | Coast starts 10 frames into its recording |
| 09 | Slide | Coast starts at output frame 25 |
| 10 | Insert | City appears twice, total 100 frames |
| 11 | Overwrite | City covers frames 25 through 34 |
| 12 | Extract | 80 frames with a jump inside Coast |
| 13 | Correct transcript | Ridge spelled correctly and highlighted |
| 14 | Remove words | Five frames of Coast on each side of the removed word |
| 15 | Style captions | Larger gold highlight, all words retained |
| 16 | Brand a lower third | Cream lettering on a dark panel |
| 17 | Reframe | 270 × 480 with fixed focal points |
| 18 | Search | 20 frames spanning only the matching word |
| 19 | Provider adapter | 270 × 480 with timed synthetic focus regions |
| 20 | Undo | Original revision restored at generation 2 |

[Recipe definitions](recipes.mjs) include the prompts and independent expected
ranges as triples of zero-based source index, local starting frame and length.
[The runner](run.mjs) checks those triples, frame count, sky color on every
decoded frame, visible overlay changes where applicable, audio audit and
decoded storyboard frames. Inspect typography, pacing and subject placement
visually. [The browser check](verify.mjs) exercises search, keyboard navigation,
all 20 choices, scene and thumbnail seeking, JSON downloads and the editor
handoff on a desktop and a phone-sized viewport.

## Contracts and provider example

- The inputs are [v2 recording projects](../../docs/agent-edits.md#recording-and-word-identity).
  Each generated composition uses [Kavio 0.1](../../packages/schema/schema/kavio-0.1.schema.json).
  See the [typed editor API](../../packages/render/editor/index.d.mts) and
  [operation semantics](../../docs/agent-edits.md#request-contract).
- Recipes 01–16 and 18 save edit requests. Recipes 17 and 19 save options for
  [reframeEdit](../../docs/vertical-framing.md). Recipe 20 records two history
  requests, tests an exact retry and checks out the restored project.
- [The hosted adapter](provider.mjs) accepts an authorized HTTPS endpoint,
  a model and configuration version unique to that catalogue, and an optional
  bearer token. It sends a POST containing sha256 and duration for media the
  service already knows. It expects a JSON object with a turns array of
  { start, end, speaker } rows. Use a distinct cache and version per tenant.
  A digest can identify a recording. Obtain permission before sending it.
  Recipe 19 uses a temporary loopback HTTP server and synthetic labels only.
  Its supplied regions stand in for detections. No person appears in the clips.

## Troubleshooting

Use a new output folder with an existing parent. Existing files are protected.
If Chromium is missing, see [release diagnostics](../../docs/editor-release.md).
If the browser cannot play MP4, open the matching WebM file. If source files
are missing, restore the original folder layout. A stale revision means the
request was planned against another input. Use the specified starting edit
or inspect and plan again. Regenerate interrupted runs into a new directory.
