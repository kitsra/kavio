import React from "react";
import { Composition, OffthreadVideo, Sequence, registerRoot, staticFile } from "remotion";

function Cuts({ clips }) {
  return clips.map(({ source, start, length, at }) =>
    <Sequence key={at} from={at} durationInFrames={length}>
      <OffthreadVideo src={staticFile(source + ".mp4")} trimBefore={start} />
    </Sequence>);
}

registerRoot(() => <Composition id="Cuts" component={Cuts} width={320} height={180}
  fps={24} durationInFrames={1} defaultProps={{ clips: [] }}
  calculateMetadata={({ props }) => ({
    durationInFrames: props.clips.reduce((total, clip) => total + clip.length, 0)
  })} />);
