import assert from "node:assert/strict";
import test from "node:test";

import { alignTranscript, captionCues, fillerWordIndexes, indexWords, planCuts } from "../editor/speech.mjs";

const words = [
  { word: "One", start: 0.1, end: 0.3 },
  { word: "two", start: 0.32, end: 0.5 },
  { word: "three", start: 1.5, end: 1.8 },
  { word: "four", start: 1.85, end: 2.1 },
];

test("transcription follows the video clock and clips words before frame zero", () => {
  const first = { word: "One", start: 0, end: 0.25 };
  const second = { word: "two", start: 0.25, end: 1 };
  assert.deepEqual(alignTranscript([first], 1), [{ word: "One", start: 1, end: 1.25 }]);
  assert.deepEqual(alignTranscript([first, second], -0.5), [{ word: "two", start: 0, end: 0.5 }]);
});

test("planCuts removes long silences with handles", () => {
  assert.deepEqual(planCuts(words, 3, { minSilence: 0.5, padding: 0.1 }), [
    { id: "scene-001", start: 0, end: 0.6 },
    { id: "scene-002", start: 1.4, end: 2.2 },
  ]);
});

test("planCuts explicitly removes indexed words without handles leaking them", () => {
  assert.deepEqual(planCuts(words, 3, { minSilence: 9, padding: 0.2, removeWords: [1] }), [
    { id: "scene-001", start: 0, end: 0.3 },
    { id: "scene-002", start: 1.5, end: 2.3000000000000003 },
  ]);
  assert.deepEqual(planCuts([], 3), [{ id: "scene-001", start: 0, end: 3 }]);
  assert.deepEqual(planCuts(words, 3, { removeWords: [0, 1, 2, 3] }), []);
});

test("planCuts with infinite silence threshold retains source gaps and intro/outro", () => {
  assert.deepEqual(planCuts(words, 3, { minSilence: Infinity, removeWords: [1] }), [
    { id: "scene-001", start: 0, end: 0.32 },
    { id: "scene-002", start: 0.5, end: 3 },
  ]);
  assert.deepEqual(planCuts(words, 3, { minSilence: Infinity }), [{ id: "scene-001", start: 0, end: 3 }]);
});

test("captionCues remaps source timings into concatenated scenes", () => {
  const scenes = [
    { id: "scene-001", start: 0, end: 0.6 },
    { id: "scene-002", start: 1.4, end: 2.2 },
  ];
  assert.deepEqual(captionCues(words, scenes, 10), [
    {
      startFrame: 1,
      endFrame: 5,
      text: "One two",
      words: [
        { text: "One", startFrame: 1, endFrame: 3 },
        { text: "two", startFrame: 3, endFrame: 5 },
      ],
    },
    {
      startFrame: 7,
      endFrame: 13,
      text: "three four",
      words: [
        { text: "three", startFrame: 7, endFrame: 10 },
        { text: "four", startFrame: 11, endFrame: 13 },
      ],
    },
  ]);
});

test("captionCues clips words at scene boundaries and validates malformed input", () => {
  assert.deepEqual(captionCues([{ word: "cross", start: 0.2, end: 1.2 }], [{ start: 0.5, end: 1 }], 10), [
    { startFrame: 0, endFrame: 5, text: "cross", words: [{ text: "cross", startFrame: 0, endFrame: 5 }] },
  ]);
  assert.throws(
    () =>
      planCuts(
        [
          { word: "late", start: 2, end: 3 },
          { word: "early", start: 1, end: 2 },
        ],
        4
      ),
    /sorted/
  );
  assert.throws(() => captionCues(words, [{ start: 1, end: 1 }], 30), /positive source-time/);
});

test("captionCues groups readable phrases without losing short words", () => {
  const timed = ["a", "b", "c", "d", "e", "f", "later"].map((word, index) => ({
    word,
    start: index < 6 ? index * 0.1 : 2,
    end: index < 6 ? index * 0.1 + 0.08 : 2.1,
  }));
  assert.deepEqual(
    captionCues(timed, [{ start: 0, end: 3 }], 10).map(({ text, words: cueWords }) => [
      text,
      cueWords.length,
    ]),
    [
      ["a b c d e", 5],
      ["f", 1],
      ["later", 1],
    ]
  );
});

test("indexed words preserve raw captions across boundaries, overlaps, and reordered scenes", () => {
  const overlapping = [
    { word: "long", start: 0.1, end: 2.1 },
    { word: "middle", start: 0.8, end: 1.2 },
    { word: "edge", start: 1.5, end: 1.7 },
  ];
  const scenes = [
    { id: "later", start: 1.5, end: 2.2 },
    { id: "earlier", start: 0.2, end: 1.5 },
    { id: "overlap", start: 0.9, end: 1.6 },
  ];
  const index = indexWords(overlapping);
  assert.deepEqual(captionCues(index, scenes, 10), captionCues(overlapping, scenes, 10));
  assert.deepEqual(captionCues(index, [{ start: 2.1, end: 2.2 }], 10), []);
  assert.deepEqual(
    captionCues(index, [{ start: 1.4, end: 1.5 }], 10).map((cue) => cue.text),
    ["long"]
  );
});

test("synthetic interval index matches sequential scan and records a comparison", () => {
  const synthetic = Array.from({ length: 20_000 }, (_, index) => ({
    word: `w${index}`,
    start: index * 0.12,
    end: index * 0.12 + (index % 97 === 0 ? 1 : 0.08),
  }));
  const scenes = Array.from({ length: 250 }, (_, index) => ({
    start: index * 8 + 0.03,
    end: index * 8 + 0.2,
  }));
  const indexed = indexWords(synthetic);
  const sequentialStart = performance.now();
  const sequentialCount = scenes.reduce(
    (count, scene) =>
      count + synthetic.filter((word) => word.end > scene.start && word.start < scene.end).length,
    0
  );
  const sequentialMs = performance.now() - sequentialStart;
  const indexedStart = performance.now();
  const indexedCount = scenes.reduce(
    (count, scene) => count + captionCues(indexed, [scene], 100).flatMap((cue) => cue.words).length,
    0
  );
  const indexedMs = performance.now() - indexedStart;
  assert.equal(indexedCount, sequentialCount);
  console.log(`word-index synthetic scan ${sequentialMs.toFixed(2)}ms, index ${indexedMs.toFixed(2)}ms`);
});

test("filler suggestions are conservative, deduplicated and limited to retained whole words", () => {
  const transcript = ["Um,", "umbrella", "uhh!", "erm", "like", "Umm", "uh", "huh"].map((word, i) =>
    ({ word, start: i, end: i + 0.5 }));
  const scenes = [{ start: 5.2, end: 8 }, { start: 0, end: 3.5 }, { start: 0, end: 1 }];
  assert.deepEqual(fillerWordIndexes(indexWords(transcript), scenes, [3]), [0, 2, 6]);
  assert.deepEqual(fillerWordIndexes(transcript, []), []);
});

test("transcript cues join Han and kana, preserve mixed-language spacing and keep timed punctuation",()=>{
  for (const [parts,expected] of [
    [["你好","，","世界","！"],"你好，世界！"],
    [["「","東京","へ","行く","」"],"「東京へ行く」"],
    [["こんにちは","世界"],"こんにちは世界"],
    [["مرحبا","،","بالعالم","؟"],"مرحبا، بالعالم؟"],
    [["서울","한국"],"서울 한국"],
    [["Kavio","東京","2026"],"Kavio 東京 2026"],
    [["one","two"],"one two"]
  ]){
    const timed=parts.map((word,i)=>({word,start:i/10,end:(i+1)/10}));
    const cues=captionCues(timed,[{start:0,end:1}],30);
    assert.deepEqual(cues.map(c=>c.text),[expected]);
    assert.deepEqual(cues[0].words.map(w=>[w.text,w.startFrame,w.endFrame]),
      parts.map((word,i)=>[word,i*3,(i+1)*3]));
  }
});
