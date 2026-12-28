"""Offline Faster Whisper worker. Emit a word array or an explicit diagnostic receipt."""
import argparse
import json

from faster_whisper import WhisperModel

parser = argparse.ArgumentParser()
parser.add_argument("--model", required=True)
source = parser.add_mutually_exclusive_group(required=True)
source.add_argument("--source")
source.add_argument("--probe", action="store_true")
parser.add_argument("--language")
args = parser.parse_args()

model = WhisperModel(args.model, device="cpu", compute_type="int8", local_files_only=True)
audio = args.source
if args.probe:
    import io
    import wave
    from importlib.metadata import version

    audio = io.BytesIO()
    with wave.open(audio, "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", "NONE"))
        wav.writeframes(bytes(32000))
    audio.seek(0)

segments, _ = model.transcribe(audio, language=args.language, word_timestamps=True, temperature=0)
words = [
    {"word": word.word.strip(), "start": word.start, "end": word.end}
    for segment in segments
    for word in (segment.words or [])
    if word.word.strip() and word.end > word.start
]
# Exhaust the lazy decoder before claiming readiness. Never echo probe text.
if args.probe:
    print(json.dumps({"probe": "offline-inference-v1", "version": version("faster-whisper")}))
else:
    print(json.dumps(words, ensure_ascii=False))
