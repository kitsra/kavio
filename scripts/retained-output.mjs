import {link, unlink} from "node:fs/promises";
import {join} from "node:path";

// The timed render always writes the usual video.mp4. Move only new decoded
// pictures out of its way. Linking before unlinking never replaces an existing
// artifact, even if a previous run used the same output directory.
export async function retainDistinctVideo(directory, rows, row) {
  const prior = rows.find(candidate=>candidate.decodedHash===row.decodedHash);
  const current = join(directory,"video.mp4");
  const name = prior?.outputName ?? `video-${row.round}-${row.native.videoDecoder}.mp4`;
  if (!prior) await link(current,join(directory,name));
  await unlink(current);
  return name;
}
