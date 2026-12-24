"""Talks to Ollama, which runs the models on this computer."""
import ctypes
import json
import os
import urllib.error
import urllib.request

URL = "http://127.0.0.1:11434"
CHAT_MODEL = os.environ.get("LOCAL_AI_MODEL", "qwen3.5:4b")
EMBED_MODEL = "embeddinggemma:300m"
CONTEXT = 6144


class ModelError(Exception):
    """A problem with the local model, worded for the user."""


def _open(path, body, timeout):
    req = urllib.request.Request(URL + path, json.dumps(body).encode(),
                                 {"Content-Type": "application/json"})
    try:
        return urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:300]
        if e.code == 404:
            raise ModelError(f"The model isn't downloaded. Run: ollama pull {body['model']}") from e
        raise ModelError(f"The local model failed: {detail}") from e
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise ModelError("Can't reach Ollama. Open the Ollama app, then try again.") from e


def embed(texts):
    with _open("/api/embed", {"model": EMBED_MODEL, "input": texts}, 300) as r:
        return json.load(r)["embeddings"]


def _get(path):
    try:
        with urllib.request.urlopen(URL + path, timeout=10) as r:
            return json.load(r).get("models") or []
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise ModelError("Can't reach Ollama. Open the Ollama app, then try again.") from e


def free_memory():
    """Bytes of memory free right now, or None if Windows doesn't say."""
    class Status(ctypes.Structure):
        _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong)] + [
            (n, ctypes.c_ulonglong) for n in ("total", "free", "a", "b", "c", "d", "e")]
    status = Status(length=ctypes.sizeof(Status))
    try:
        return status.free if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)) else None
    except AttributeError:  # not Windows
        return None


def models():
    """Installed models that can chat and use tools. "tight" means it may not fit in memory."""
    loaded = {m["name"]: m.get("size", 0) for m in _get("/api/ps")}
    installed = [m for m in _get("/api/tags") if {"completion", "tools"} <= set(m.get("capabilities") or [])]
    free = free_memory()
    # Switching unloads the chat model in use, so its memory counts as free.
    room = None if free is None else free + sum(loaded.get(m["name"], 0) for m in installed)
    return [{"name": m["name"], "gb": round(m["size"] / 1e9, 1),
             "tight": room is not None and m["name"] not in loaded and m["size"] * 1.2 > room} for m in installed]


def load(model):
    """Gets a model ready before the first question."""
    try:
        _open("/api/generate", {"model": model, "keep_alive": "15m", "options": {"num_ctx": CONTEXT}}, 120).close()
    except ModelError:
        pass


def unload(model):
    """Frees the memory a model uses. Not worth failing over: Ollama frees it later anyway."""
    try:
        _open("/api/generate", {"model": model, "keep_alive": 0}, 30).close()
    except ModelError:
        pass


def chat(messages, tools=None, max_tokens=400, model=None, shape=None):
    """Yields ("text", str) as it is written, then ("tools", [calls]) if it wants tools."""
    body = {"model": model or CHAT_MODEL, "messages": messages, "stream": True, "think": False,
            "keep_alive": "15m",
            "options": {"num_ctx": CONTEXT, "temperature": 0.1, "num_predict": max_tokens}}
    if tools:
        body["tools"] = tools
    if shape:  # a JSON schema the answer has to follow
        body["format"] = shape
    calls, finished = [], False
    with _open("/api/chat", body, 300) as r:
        try:
            for line in r:
                part = json.loads(line)
                if part.get("error"):
                    raise ModelError(f"The local model failed: {part['error']}")
                msg = part.get("message", {})
                if msg.get("content"):
                    yield "text", msg["content"]
                calls += msg.get("tool_calls") or []
                finished = finished or part.get("done", False)
        except (OSError, ValueError) as e:
            raise ModelError("The local model stopped partway. Try again.") from e
    if not finished:
        raise ModelError("The local model stopped partway. Try again.")
    if calls:
        yield "tools", calls
