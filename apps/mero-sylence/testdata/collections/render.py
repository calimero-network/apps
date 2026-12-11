"""Render each scenario's calls to MP3 recordings to upload to Sylence.

One Kokoro voice per speaker (a man and a woman in every call, so voice
separation can tell them apart), a short pause between turns.

    uv run --with kokoro-onnx --with soundfile \
        apps/mero-sylence/testdata/collections/render.py [scenario-id]

Writes out/<scenario>/<call id> - <title>.mp3, the call as .txt and
out/<scenario>/brief.txt with the brief to paste into the collection.
Needs ffmpeg. The model (~350 MB) is downloaded to $KOKORO_DIR
(default ~/.cache/kokoro-onnx) on first run. Recordings already rendered are
kept; delete out/ to render again.
"""

import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

HERE = Path(__file__).resolve().parent
OUT = HERE / "out"
PAUSE_S = 0.5
RELEASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
MODEL_DIR = Path(os.environ.get("KOKORO_DIR", Path.home() / ".cache" / "kokoro-onnx"))


def model() -> Kokoro:
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    for name in ("kokoro-v1.0.onnx", "voices-v1.0.bin"):
        path = MODEL_DIR / name
        if not path.exists():
            print(f"downloading {name}…")
            urllib.request.urlretrieve(RELEASE + name, path)
    return Kokoro(str(MODEL_DIR / "kokoro-v1.0.onnx"), str(MODEL_DIR / "voices-v1.0.bin"))


def brief_text(b: dict) -> str:
    return "\n".join(
        [
            f"Role: {b['role']}",
            f"What the role needs: {b['needs']}",
            f"What to look for: {b['lookFor']}",
            "Questions:",
            *(f"  - {q}" for q in b["questions"]),
            "Criteria (weight):",
            *(f"  - {c['name']} ({c['weight']})" for c in b["criteria"]),
        ]
    )


def main() -> None:
    only = sys.argv[1] if len(sys.argv) > 1 else None
    kokoro = None
    for f in sorted((HERE / "scenarios").glob("*.json")):
        sc = json.loads(f.read_text())
        if only and only not in (sc["id"], f.name):
            continue
        out = OUT / sc["id"]
        out.mkdir(parents=True, exist_ok=True)
        (out / "brief.txt").write_text(f"{sc['collection']}\n\n{brief_text(sc['brief'])}\n")
        for c in sc["calls"]:
            base = out / re.sub(r"[^A-Za-z0-9 ._-]+", "", f"{c['id']} - {c['title']}").strip()
            base.with_suffix(".txt").write_text("".join(f"{l['who']}: {l['text']}\n" for l in c["lines"]))
            mp3 = base.with_suffix(".mp3")
            if mp3.exists():
                print(f"  kept     {mp3}")
                continue
            kokoro = kokoro or model()
            parts, rate = [], 24_000
            for l in c["lines"]:
                voice = c["voices"][l["who"]]
                samples, rate = kokoro.create(l["text"], voice=voice, speed=1.0, lang="en-gb" if voice[0] == "b" else "en-us")
                parts += [samples, np.zeros(int(rate * PAUSE_S), dtype=samples.dtype)]
            with tempfile.NamedTemporaryFile(suffix=".wav") as wav:
                sf.write(wav.name, np.concatenate(parts), rate)
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", wav.name, "-ac", "1", "-b:a", "96k", str(mp3)], check=True)
            print(f"  rendered {mp3}")


if __name__ == "__main__":
    main()
