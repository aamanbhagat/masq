"""Speech to text on this computer, for a reCAPTCHA audio challenge (runner/captcha.py).

Model: Whisper base.en in CTranslate2 form (Systran/faster-whisper-base.en, MIT), run by `ctranslate2` with the
`tokenizers` tokenizer; MP3 is decoded by `miniaudio`. faster-whisper itself isn't used: it imports PyAV and the
Hugging Face hub client at load, about 70 MB more for what this needs. The few lines it would give (the log-mel
features) are below.

Safety: the model is fetched on first use from one fixed commit and every file must match its pinned SHA-256, as
the AliasMode engines are. CTranslate2's model.bin is plain weights, not a pickle: loading it runs no code.
Measured 2026-12-15 on 6 clips from Google's demo: 0.3 s per clip on an M-series CPU, base.en clearly better
than tiny.en and Vosk small.
"""
from __future__ import annotations

import os
import re
import shutil
import threading
from pathlib import Path
from typing import Any, Callable

REPO = "Systran/faster-whisper-base.en"
REVISION = "3d3d5dee26484f91867d81cb899cfcf72b96be6c"
NAME = "whisper-base.en"
FILES = {   # name: (size, sha256)
    "config.json": (2227, "f3bc3821e9fc76a27bae538e11ae5b677dcdd352b4600429ce7951d398569aeb"),
    "model.bin": (145216508, "2a166925539a16005f14ff328359f9b9adb9dc4fb631bb3b227526862e93e2ef"),
    "tokenizer.json": (2128466, "929c5252409436dce1b38a75d1abbcb5e132d170d8e324e4e04ed915fa2d22df"),
    "vocabulary.txt": (422309, "ff77588746d3a2595d32ab5b69ffd7b95ce2441ac57533cb66fc3eb575a115cf"),
}
RATE, N_FFT, HOP, MELS, FRAMES = 16000, 400, 160, 80, 3000      # Whisper's front end: 30 s windows of 80 mel bands
MAX_SECONDS = 30.0

_lock = threading.Lock()
_loaded: dict[str, Any] = {}


class SpeechError(RuntimeError):
    pass


def models_dir(engines_dir: str | Path | None = None) -> Path:
    """<data>/Masq/models, beside the engines folder the core names for every runner."""
    base = engines_dir or os.environ.get("MASQ_ENGINES_DIR") or ""
    if not base:
        raise SpeechError("Masq didn't say where its data folder is, so the speech model has nowhere to go.")
    return Path(base).parent / "models"


def ready(engines_dir: str | Path | None = None) -> bool:
    d = models_dir(engines_dir) / NAME
    return all((d / f).is_file() and (d / f).stat().st_size == size for f, (size, _sha) in FILES.items())


def available() -> str | None:
    """None when the packages are here, else what is missing (a run from source without build/pydeps)."""
    for mod in ("ctranslate2", "tokenizers", "miniaudio", "numpy"):
        try:
            __import__(mod)
        except Exception:
            return mod
    return None


def ensure(engines_dir: str | Path | None = None, progress: Callable[[str], None] | None = None) -> Path:
    """The model folder, downloaded and checked first if needed. Several runners at once: one downloads, the others wait."""
    import engines

    root = models_dir(engines_dir)
    root.mkdir(parents=True, exist_ok=True)
    final = root / NAME
    with open(root / ".speech.lock", "a+") as lock:
        engines._lock_file(lock)
        if ready(engines_dir):
            return final
        work = root / f".{NAME}.part"
        work.mkdir(exist_ok=True)
        for name, (size, sha) in FILES.items():
            part = work / name
            if part.is_file() and part.stat().st_size == size and engines._sha256(part) == sha:
                continue
            url = f"https://huggingface.co/{REPO}/resolve/{REVISION}/{name}"
            engines._download(url, part, size, progress if name == "model.bin" else None, "the speech model")
            if engines._sha256(part) != sha:
                part.unlink(missing_ok=True)
                raise SpeechError(f"The speech model's {name} didn't match its checksum, so it was thrown away.")
        if final.exists():
            shutil.rmtree(final)
        work.rename(final)
    return final


def decode(audio: bytes) -> Any:
    """MP3 (or WAV/FLAC/OGG) bytes → mono float32 samples at 16 kHz."""
    import miniaudio
    import numpy as np

    try:
        d = miniaudio.decode(audio, output_format=miniaudio.SampleFormat.SIGNED16, nchannels=1, sample_rate=RATE)
    except Exception as e:
        raise SpeechError(f"The audio couldn't be read ({e}).") from None
    x = np.frombuffer(d.samples, dtype=np.int16).astype(np.float32) / 32768.0
    if not len(x):
        raise SpeechError("The audio was empty.")
    return x[: int(MAX_SECONDS * RATE)]


def _mel_filters() -> Any:
    """Slaney mel filter bank, the one librosa (and so Whisper) uses."""
    import numpy as np

    fft = np.fft.rfftfreq(N_FFT, 1.0 / RATE)
    mels = np.linspace(0.0, 45.245640471924965, MELS + 2)
    f_sp, min_hz = 200.0 / 3, 1000.0
    freqs = f_sp * mels
    min_mel, step = min_hz / f_sp, np.log(6.4) / 27.0
    high = mels >= min_mel
    freqs[high] = min_hz * np.exp(step * (mels[high] - min_mel))
    ramps = freqs.reshape(-1, 1) - fft.reshape(1, -1)
    fdiff = np.diff(freqs)
    lower = -ramps[:-2] / fdiff[:-1, None]
    upper = ramps[2:] / fdiff[1:, None]
    w = np.maximum(0, np.minimum(lower, upper))
    return (w * (2.0 / (freqs[2:MELS + 2] - freqs[:MELS]))[:, None]).astype(np.float32)


def features(x: Any) -> Any:
    """Whisper's log-mel input: 80 × 3000 for the first 30 s (zero padded)."""
    import numpy as np

    x = np.concatenate([x, np.zeros(FRAMES * HOP, dtype=np.float32)])[: FRAMES * HOP]
    pad = np.pad(x, N_FFT // 2, mode="reflect")
    window = np.hanning(N_FFT + 1)[:-1].astype(np.float32)                 # periodic Hann, as torch.hann_window
    n = 1 + (len(pad) - N_FFT) // HOP
    idx = np.arange(N_FFT)[None, :] + HOP * np.arange(n)[:, None]
    spec = (np.abs(np.fft.rfft(pad[idx] * window, axis=1)) ** 2).astype(np.float32)   # frames × bins
    with np.errstate(all="ignore"):         # numpy 2 on Apple's Accelerate raises false matmul warnings
        mel = _mel_filters() @ spec.T[:, :-1]                               # Whisper drops the last frame
    log = np.log10(np.maximum(np.nan_to_num(mel), 1e-10))
    log = np.maximum(log, log.max() - 8.0)
    return ((log + 4.0) / 4.0)[:, :FRAMES].astype(np.float32)


def _model(folder: Path) -> tuple[Any, Any]:
    with _lock:
        if str(folder) not in _loaded:
            import ctranslate2
            import tokenizers

            try:
                import logging
                ctranslate2.set_log_level(logging.ERROR)    # not its "Tip: … MPS backend" note on every load
            except Exception:
                pass
            threads = max(1, min(4, (os.cpu_count() or 2) // 2))
            tok = tokenizers.Tokenizer.from_file(str(folder / "tokenizer.json"))
            # tokenizers 1.x moved token_to_id/decode onto the compiled tokenizer.
            if not hasattr(tok, "token_to_id") and hasattr(tok, "compile"):
                tok = tok.compile()
            _loaded[str(folder)] = (ctranslate2.models.Whisper(str(folder), device="cpu", compute_type="int8", intra_threads=threads), tok)
        return _loaded[str(folder)]


def transcribe(audio: bytes, folder: Path) -> str:
    """The words spoken in `audio`, as Whisper writes them."""
    import ctranslate2
    import numpy as np

    model, tok = _model(folder)
    feats = ctranslate2.StorageView.from_array(np.ascontiguousarray(features(decode(audio))[None]))
    # English-only model: no language or task token. With timestamps on, as faster-whisper decodes by default: measured
    # on the demo clips, <|notimestamps|> dropped words at the ends ("Christmas with the..." for "...with the kids.").
    prompt = [tok.token_to_id("<|startoftranscript|>")]
    with _lock:
        out = model.generate(feats, [prompt], beam_size=5, suppress_blank=True, max_length=120, return_scores=False)
    ids = [i for i in out[0].sequences_ids[0] if i < tok.token_to_id("<|endoftext|>")]   # drops timestamp tokens too
    return tok.decode(ids).strip()


def as_answer(text: str) -> str:
    """What to type: lower case words, no punctuation, digits kept ("We're in a filter V-Lans." → "we're in a filter vlans")."""
    words = re.findall(r"[a-z0-9']+", text.lower().replace("-", ""))
    return " ".join(w.strip("'") for w in words if w.strip("'"))
