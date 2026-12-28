# Editor framing controls

The local review page can add manual source-clock framing keys for the current
program recording. Clear **Wide / contain**, enter X and Y from 0 to 1, then choose **Set framing key**. Check **Cut to focus** to hold the previous cover position until this frame. Leave it clear to interpolate between cover keys. Enable **Wide / contain** when setting a key to show the full recording. Keys are recording-local, so they remain attached when cuts
are reordered or trimmed.

Updates replace only a matching key on the selected recording and preserve all
other framing tracks. Deleting a later manual key removes it. Deleting frame
zero restores the required wide baseline. Changes use the normal undo, redo,
local recovery, download, preview and renderer framing format.
