export function tenFixture(ff,save) {
  const audio = name => ff("-i", name, "-ar", "8000", "-ac", "1", "-f", "s16le", "-");
  function peak(bytes, begin, end) {
    let max = 0;
    for (let i = Math.floor(begin * 8000); i < Math.floor(end * 8000); i++)
      max = Math.max(max, Math.abs(bytes.readInt16LE(i * 2)));
    return max;
  }
  function pixels(name) {
    return ff("-i", name, "-ss", "0.3", "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-");
  }
  const words = [
    { word: "Kay", start: 0.1, end: 0.6 },
    { word: "um", start: 0.8, end: 1.1 },
    { word: "speaks", start: 1.3, end: 1.8 },
  ];
  function prepare() {
    const color = c => ["-f", "lavfi", "-i", "color=" + c + ":s=320x180:r=30:d=2"];
    ff(...color("red"), "-f", "lavfi", "-i", "sine=frequency=660:duration=2",
      "-af", "volume=0:enable='lt(t,1)':eval=frame", "-c:v", "libx264", "-c:a", "aac", "a.mp4");
    ff(...color("blue"), "-c:v", "libx264", "b.mp4");
    save("a.json", words);
    save("b.json", []);
  }
  prepare();
  return {audio,peak,pixels,words};
}
