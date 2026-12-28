// Whisper times are relative to the first decoded sample. Imported words
// already use the source timeline and must not be shifted a second time.
export function alignTranscript(words, offset) {
  return normalizeWords(words)
    .filter((word) => word.end + offset > 0)
    .map((word) => ({ ...word, start: Math.max(0, word.start + offset), end: word.end + offset }));
}

/** Plan non-destructive source-time scenes for silence and selected-word cuts. */
export function planCuts(words, duration, options = {}) {
  if (!Number.isFinite(duration) || duration <= 0) throw new RangeError("duration must be positive");
  const minSilence = options.minSilence ?? 0.6;
  const padding = options.padding ?? 0.08;
  if (
    (minSilence !== Infinity && (!Number.isFinite(minSilence) || minSilence < 0)) ||
    !Number.isFinite(padding) ||
    padding < 0
  ) {
    throw new RangeError("minSilence and padding must be non-negative");
  }
  const all = normalizeWords(words).filter((word) => word.start < duration && word.end > 0);
  if (all.length === 0) return [{ id: "scene-001", start: 0, end: duration }];
  const remove = new Set(options.removeWords ?? []);
  for (const index of remove)
    if (!Number.isInteger(index) || index < 0 || index >= all.length)
      throw new RangeError("removeWords contains an invalid word index");
  if (minSilence === Infinity) {
    const scenes = [];
    let start = 0;
    for (const [index, word] of all.entries()) {
      if (!remove.has(index)) continue;
      if (word.start > start) scenes.push(scene(scenes.length, start, Math.min(duration, word.start)));
      start = Math.max(start, Math.min(duration, word.end));
    }
    if (start < duration) scenes.push(scene(scenes.length, start, duration));
    return scenes;
  }

  const kept = all.map((word, index) => ({ ...word, index })).filter((word) => !remove.has(word.index));
  if (kept.length === 0) return [];
  const spans = [];
  let runStart = kept[0];
  let previous = kept[0];
  let forcedBefore = false;
  for (const word of kept.slice(1)) {
    const gap = word.start - previous.end;
    const forced = word.index !== previous.index + 1;
    if (forced || gap >= minSilence) {
      spans.push({ first: runStart, last: previous, forcedBefore });
      runStart = word;
      forcedBefore = forced;
    }
    previous = word;
  }
  spans.push({ first: runStart, last: previous, forcedBefore });

  return spans.map((span, index) => {
    const nextSpan = spans[index + 1];
    // Explicit word removal takes precedence over handles, so it cannot leak
    // the removed word back into the retained scene.
    const start =
      index === 0
        ? Math.max(0, span.first.start - padding)
        : span.forcedBefore
        ? span.first.start
        : Math.max(0, span.first.start - padding);
    const end =
      index === spans.length - 1
        ? Math.min(duration, span.last.end + padding)
        : nextSpan.forcedBefore
        ? span.last.end
        : Math.min(duration, span.last.end + padding);
    if (end <= start) throw new Error("Cut planning produced an empty scene");
    return scene(index, start, end);
  });
}

/** Convert source-time transcript words into Kavio caption cues in film frames. */
export function captionCues(words, scenes, fps, layout) {
  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError("fps must be positive");
  const transcript = isWordIndex(words) ? words : indexWords(words);
  let outputFrame = 0;
  const cues = [];
  for (const scene of scenes) {
    if (!scene || !Number.isFinite(scene.start) || !Number.isFinite(scene.end) || scene.end <= scene.start) {
      throw new RangeError("scenes must have positive source-time ranges");
    }
    const sceneFrames = Math.round((scene.end - scene.start) * fps);
    if (sceneFrames < 1) throw new RangeError("scene is shorter than one frame");
    const active = wordsInRange(transcript, scene.start, scene.end)
      .map((word) => ({
        text: word.word,
        startFrame:
          outputFrame +
          clamp(Math.round((Math.max(word.start, scene.start) - scene.start) * fps), 0, sceneFrames - 1),
        endFrame:
          outputFrame +
          clamp(Math.round((Math.min(word.end, scene.end) - scene.start) * fps), 1, sceneFrames),
      }))
      .map((word) => ({ ...word, endFrame: Math.max(word.startFrame + 1, word.endFrame) }));
    cues.push(...chunkCaptionWords(active, layout));
    outputFrame += sceneFrames;
  }
  return cues;
}

/**
 * Build a reusable interval index for a source transcript. It retains words in
 * source-time order and can be passed directly to captionCues on every render.
 */
export function indexWords(words) {
  const normalized = normalizeWords(words);
  return {
    kind: "kavio-word-index",
    words: normalized,
    root: buildIntervalNode(normalized, 0, normalized.length),
  };
}

function normalizeWords(words) {
  if (!Array.isArray(words)) throw new TypeError("words must be an array");
  const normalized = words.map((word) => {
    if (
      !word ||
      typeof word.word !== "string" ||
      !word.word.trim() ||
      !Number.isFinite(word.start) ||
      !Number.isFinite(word.end) ||
      word.end <= word.start
    ) {
      throw new TypeError("each word needs non-empty word text and an increasing start/end range");
    }
    return { word: word.word.trim(), start: word.start, end: word.end };
  });
  for (let index = 1; index < normalized.length; index += 1) {
    if (normalized[index].start < normalized[index - 1].start)
      throw new RangeError("words must be sorted by start time");
  }
  return normalized;
}

function isWordIndex(value) {
  return value && value.kind === "kavio-word-index" && Array.isArray(value.words) && "root" in value;
}

function buildIntervalNode(words, first, last) {
  if (first === last) return undefined;
  if (last - first === 1) {
    return { first, last, firstStart: words[first].start, maxEnd: words[first].end };
  }
  const middle = Math.floor((first + last) / 2);
  const left = buildIntervalNode(words, first, middle);
  const right = buildIntervalNode(words, middle, last);
  return {
    first,
    last,
    firstStart: words[first].start,
    maxEnd: Math.max(left.maxEnd, right.maxEnd),
    left,
    right,
  };
}

/** Conservative English hesitation suggestions. No source ranges are changed. */
export function fillerWordIndexes(words, scenes, removed = []) {
  const index = isWordIndex(words) ? words : indexWords(words);
  const skipped = new Set(removed);
  const candidates = new Map();
  index.words.forEach((word, i) => {
    if (!skipped.has(i) && /^[“‘"']?(?:um+|uh+|erm+)[.,!?…’”"']*$/iu.test(word.word)) candidates.set(word, i);
  });
  const result = new Set();
  for (const scene of scenes) {
    for (const word of wordsInRange(index, scene.start, scene.end)) {
      if (candidates.has(word) && word.start >= scene.start && word.end <= scene.end)
        result.add(candidates.get(word));
    }
  }
  return [...result].sort((a, b) => a - b);
}

function wordsInRange(index, start, end) {
  const active = [];
  collectIntersectingWords(index.root, index.words, start, end, active);
  return active;
}

function collectIntersectingWords(node, words, start, end, output) {
  if (!node || node.firstStart >= end || node.maxEnd <= start) return;
  if (node.last - node.first === 1) {
    const word = words[node.first];
    if (word.end > start && word.start < end) output.push(word);
    return;
  }
  collectIntersectingWords(node.left, words, start, end, output);
  collectIntersectingWords(node.right, words, start, end, output);
}

function clamp(value, lower, upper) {
  return Math.min(upper, Math.max(lower, value));
}

function scene(index, start, end) {
  return { id: `scene-${String(index + 1).padStart(3, "0")}`, start, end };
}

export function captionLayout(project) {
  const scale = project.brand?.captionScale ?? 1;
  const fontSize = Math.max(12, Math.round(Math.min(project.width, project.height) * 0.052 * scale));
  return { fontSize, maxEm: project.width * 0.82 / fontSize };
}

// Conservative grouping estimate. A single token stays intact even if it
// needs manual review. Chromium audit checks the final font's actual bounds.
function captionWidth(text) {
  let em = 0;
  for (const c of text) {
    if (/\p{M}/u.test(c)) continue;
    if (/[il.,! ':;]/.test(c)) em += 0.36;
    else if (/[MW@]/.test(c) || c.codePointAt(0) >= 0x2e80) em += 1.05;
    else em += 0.7;
  }
  return em;
}

// Transcript tokens have no authored separators. Keep English-style spaces
// unless two Han/kana tokens meet or punctuation attaches to a neighbor.
// Mixed Latin/CJK and Korean word boundaries retain their original spacing.
function transcriptSeparator(previous, current) {
  if (!previous || !current) return "";
  if (/^[、。，．！？：；」』】）》〉،؛؟]/u.test(current) || /[「『【（《〈]$/u.test(previous)) return "";
  const left = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー、。，．！？：；」』】）》〉]$/u;
  const right = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー「『【（《〈]/u;
  return left.test(previous) && right.test(current) ? "" : " ";
}

function transcriptCaptionText(words) {
  return words.map((word, i) => transcriptSeparator(words[i-1]?.text, word.text) + word.text).join("");
}

function chunkCaptionWords(words, layout) {
  const cues = [];
  let chunk = [];
  for (const word of words) {
    const text = transcriptCaptionText([...chunk, word]);
    const paused = chunk.length > 0 && word.startFrame - chunk.at(-1).endFrame >= 4;
    if (chunk.length > 0 && (paused || chunk.length >= 5 || text.length > 32 || (layout && captionWidth(text) > layout.maxEm))) {
      cues.push(captionCue(chunk));
      chunk = [];
    }
    chunk.push(word);
  }
  if (chunk.length > 0) cues.push(captionCue(chunk));
  return cues;
}

function captionCue(words) {
  return {
    startFrame: words[0].startFrame,
    endFrame: words.at(-1).endFrame,
    text: transcriptCaptionText(words),
    words,
  };
}

// The standalone review page has no module loader. Reuse the exporter's
// interval lookup, clipping and cue grouping after every trim and split.
export function captionPreviewSource() {
  return [
    captionCues,
    indexWords,
    normalizeWords,
    isWordIndex,
    buildIntervalNode,
    fillerWordIndexes,
    wordsInRange,
    collectIntersectingWords,
    captionWidth,
    captionLayout,
    transcriptSeparator,
    transcriptCaptionText,
    chunkCaptionWords,
    captionCue,
  ]
    .map((fn) => fn.toString())
    .join("\n");
}
