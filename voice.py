"""Listening and speaking, both done on this computer. Nothing that is said leaves it."""
import io
import re
import threading
import wave
from pathlib import Path

FILES = Path(__file__).resolve().parent / "voice"
RATE = 16000  # what the page records at
THREADS = 4   # more would slow the chat model down without making speech much faster
STEPS = 8     # more steps sound cleaner and less robotic, and take longer
END_OF_TURN = 0.7  # seconds of quiet that mean the person has finished

VOICES = {  # name, speaker number in the voice file. Ordered from deep to high.
    "male1": ("Male, deepest", 9), "male2": ("Male, deep", 6), "male3": ("Male, medium", 7), "male4": ("Male, lighter", 8),
    "male5": ("Male, lightest", 5), "female1": ("Female, lowest", 4), "female2": ("Female, low", 2),
    "female3": ("Female, medium", 0), "female4": ("Female, high", 3), "female5": ("Female, highest", 1)}
DEFAULT = "male2"

_loading, _speaking, _hearing = threading.Lock(), threading.Lock(), threading.Lock()
_engines = {}
_recent = {"sound": None, "from": 0}  # what the microphone just heard, and where that starts


class VoiceError(Exception):
    """A problem with speech, worded for the user."""


def available():
    try:
        import sherpa_onnx  # noqa: F401
    except ImportError:
        return False
    return all((FILES / f).is_file() for f in ("silero_vad.onnx", "listen/encoder_model.ort", "speak/voice.bin"))


def _engine(name):
    """Loads each part the first time it is used, because together they take about 370 MB of memory."""
    with _loading:
        if name not in _engines:
            if not available():
                raise VoiceError("The speech files aren't installed. The README says how to add them.")
            import sherpa_onnx as s
            at = lambda f: str(FILES / f)  # noqa: E731
            if name == "listen":
                _engines[name] = s.OfflineRecognizer.from_moonshine_v2(
                    at("listen/encoder_model.ort"), at("listen/decoder_model_merged.ort"), at("listen/tokens.txt"), num_threads=THREADS)
            elif name == "turns":
                silero = s.SileroVadModelConfig(at("silero_vad.onnx"), min_silence_duration=END_OF_TURN, min_speech_duration=0.2)
                _engines[name] = s.VoiceActivityDetector(s.VadModelConfig(silero, sample_rate=RATE), buffer_size_in_seconds=60)
            else:
                model = s.OfflineTtsSupertonicModelConfig(*(at("speak/" + f) for f in (
                    "duration_predictor.int8.onnx", "text_encoder.int8.onnx", "vector_estimator.int8.onnx",
                    "vocoder.int8.onnx", "tts.json", "unicode_indexer.bin", "voice.bin")))
                _engines[name] = s.OfflineTts(s.OfflineTtsConfig(model=s.OfflineTtsModelConfig(supertonic=model, num_threads=THREADS)))
        return _engines[name]


def warm_up():
    for name in ("turns", "listen", "speak"):
        _engine(name)


def hear(pcm, start=False):
    """Takes the next bit of sound (16-bit, 16 kHz). Says if someone is talking, and what they said once they stop."""
    import numpy as np
    sound = np.frombuffer(pcm[:len(pcm) // 2 * 2], np.int16).astype(np.float32) / 32768
    turns, listener = _engine("turns"), _engine("listen")
    with _hearing:
        if start or _recent["sound"] is None:
            turns.reset()
            _recent.update({"sound": np.zeros(0, np.float32), "from": 0})
        _recent["sound"] = np.concatenate([_recent["sound"], sound])
        said = []
        for i in range(0, len(sound), 512):  # the detector misses pauses if it is given a lot at once
            turns.accept_waveform(sound[i:i + 512])
            while not turns.empty():
                # Start a little early, because the detector tends to clip the first word.
                first = max(0, turns.front.start - _recent["from"] - int(0.35 * RATE))
                last = turns.front.start - _recent["from"] + len(turns.front.samples)
                turns.pop()
                stream = listener.create_stream()
                stream.accept_waveform(RATE, _recent["sound"][first:last])
                listener.decode_stream(stream)
                said.append(stream.result.text.strip())
        extra = len(_recent["sound"]) - 30 * RATE
        if extra > 0:
            _recent["sound"], _recent["from"] = _recent["sound"][extra:], _recent["from"] + extra
        return {"talking": turns.is_speech_detected(), "text": " ".join(t for t in said if re.search(r"\w", t))}


def readable(text):
    """Leaves out what makes sense on a page but not aloud: source numbers, asterisks, bullets, links."""
    text = re.sub(r"\[\d+(?:\s*,\s*\d+)*\]", "", text)
    text = re.sub(r"https?://\S+", "the link", text)
    text = re.sub(r"^\s*(?:[-*\u2022]|#+)\s+", "", text, flags=re.M)
    text = re.sub(r"[*_`#|]", "", text)
    text = re.sub(r"\s+([.,;:!?])", r"\1", " ".join(text.split()))
    return text if re.search(r"\w", text) else ""


def speak(text, voice=DEFAULT):
    """Returns the spoken text as a WAV file, or nothing if there is nothing to say."""
    import numpy as np
    text = readable(text)[:600]
    if not text:
        return b""
    import sherpa_onnx as s
    engine, how = _engine("speak"), s.GenerationConfig()
    how.sid, how.num_steps, how.speed, how.extra = VOICES.get(voice, VOICES[DEFAULT])[1], STEPS, 1.0, {"lang": "en"}
    with _speaking:
        made = engine.generate(text, how)
    samples = (np.clip(np.array(made.samples, dtype=np.float32), -1, 1) * 32767).astype("<i2")
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(made.sample_rate)
        w.writeframes(samples.tobytes())
    return out.getvalue()
