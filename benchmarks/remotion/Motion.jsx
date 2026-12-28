import React from "react";
import { AbsoluteFill, Composition, registerRoot, staticFile, useCurrentFrame } from "remotion";

function Motion({ frames, css }) {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ backgroundColor: "#0b1922" }}>
    <style>{css.replace("FONT_URL", staticFile("Inter.ttf"))}</style>
    <div className="title" style={{ transform: frames[frame] }}>Kavio</div>
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="Motion" component={Motion} width={1280} height={720} fps={24}
  durationInFrames={48} defaultProps={{ frames: [], css: "" }}
  calculateMetadata={({ props }) => ({ width: props.width, height: props.height, fps: props.fps, durationInFrames: props.frames.length })} />);
