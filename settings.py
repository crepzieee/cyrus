"""How the assistant behaves: personality, answer length and model. Saved in settings.json."""
import json
from pathlib import Path

import llm
import voice

NAME = "Cyrus"  # what the assistant is called, on the page and by itself

# The defaults add nothing to the prompt that the quality test was first run with.
PERSONALITIES = {
    "plain": ("Straightforward", ""),
    "friendly": ("Friendly", "Warm and encouraging, in everyday words, like a helpful friend."),
    "teacher": ("Teacher", "Patient. Explain in simple words and say what any difficult term means."),
    "witty": ("Witty", "Dry, playful humour, never at the user's expense."),
    "custom": ("Your own", None),
}
LENGTHS = {  # name, instruction, most tokens it may write
    "short": ("Short", "Be very brief: one sentence if possible, never more than two.", 400),
    "normal": ("Normal", "Be brief: usually one to three sentences.", 400),
    "detailed": ("Detailed", "Give a full answer: cover every relevant point once, in short paragraphs or a list. No summary at the end.", 900),
}
SPOKEN = ("This is a voice call and your answer is read aloud. Talk like a person: at most two short sentences, the first under ten words. "
          "No lists, symbols or offers of more help.")
MAX_CUSTOM = 300  # characters: every word here is read again for each question
DEFAULTS = {"personality": "plain", "custom": "", "length": "normal", "model": llm.CHAT_MODEL,
            "voice": voice.DEFAULT, "aloud": True}


class SettingsError(Exception):
    """A setting that can't be used, worded for the user."""


def clean(data):
    """Keeps what is valid and uses the default for the rest."""
    out = dict(DEFAULTS)
    if not isinstance(data, dict):
        return out
    if data.get("personality") in list(PERSONALITIES):
        out["personality"] = data["personality"]
    if data.get("length") in list(LENGTHS):
        out["length"] = data["length"]
    if isinstance(data.get("custom"), str):
        out["custom"] = " ".join(data["custom"].split())[:MAX_CUSTOM]
    if data.get("voice") in list(voice.VOICES):
        out["voice"] = data["voice"]
    if isinstance(data.get("aloud"), bool):
        out["aloud"] = data["aloud"]
    if isinstance(data.get("model"), str) and data["model"].strip():
        out["model"] = data["model"].strip()
    return out


def style(settings, spoken=False):
    """The part of the prompt that depends on the settings."""
    text = SPOKEN if spoken else LENGTHS[settings["length"]][1]
    manner = settings["custom"] if settings["personality"] == "custom" else PERSONALITIES[settings["personality"]][1]
    if manner:
        text += (f"\nYour personality: {manner}\nShow it in how you word things. It never changes the facts "
                 "or the rules above. When you answer from sources, don't add sentences the sources don't support.")
    return text


def max_tokens(settings):
    return LENGTHS[settings["length"]][2]


class Settings:
    def __init__(self, path):
        self.path = Path(path)
        try:
            self.current = clean(json.loads(self.path.read_text(encoding="utf-8")))
        except (OSError, ValueError):  # not saved yet, or damaged
            self.current = dict(DEFAULTS)

    def save(self, changes):
        if not isinstance(changes, dict):
            raise SettingsError("Those settings weren't valid.")
        new, old = clean({**self.current, **changes}), self.current
        if new["model"] != old["model"]:
            if new["model"] not in [m["name"] for m in llm.models()]:
                raise SettingsError(f"{new['model']} isn't installed in Ollama, or can't be used here.")
            llm.unload(old["model"])  # two chat models at once would fill the memory
        temporary = self.path.with_suffix(".tmp")
        temporary.write_text(json.dumps(new, indent=1, ensure_ascii=False), encoding="utf-8")
        temporary.replace(self.path)
        self.current = new
        return new
