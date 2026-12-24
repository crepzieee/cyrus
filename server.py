"""The local web app. Run: python server.py   It only accepts connections from this computer."""
import argparse
import json
import os
import sys
import threading
import time
import traceback
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import agent
import llm
import settings
import store
import voice
import workshop

HERE = Path(__file__).parent
MAX_UPLOAD = 60 * 1024 * 1024
POLICY = "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'"
# The workshop is one page with its scripts inside. It can't contact anything, not even this app:
# its hand tracker would otherwise send usage statistics to Google.
WORKSHOP = ("default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; worker-src blob:; style-src 'unsafe-inline'; "
            "img-src 'self' blob: data:; media-src blob:; connect-src blob: data:; frame-ancestors 'self'")
busy = threading.Lock()  # one job at a time: two would each run at half speed


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def allowed(self):
        # Stops other websites open in the browser from reaching this app.
        host = self.headers.get("Host", "")
        port = self.server.server_port
        return host in (f"127.0.0.1:{port}", f"localhost:{port}") and (
            self.command == "GET" or self.headers.get("X-Local-AI") == "1")

    def reply(self, code, body, kind="application/json", policy=POLICY):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", policy)
        self.end_headers()
        self.wfile.write(data)

    def stream(self, events):
        """Sends one JSON object per line. If the browser leaves, the work stops too."""
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            for event in events:
                self.wfile.write(json.dumps(event).encode() + b"\n")
                self.wfile.flush()
        except ConnectionError:
            pass
        finally:
            events.close()

    def do_GET(self):
        if not self.allowed():
            return self.reply(403, {"error": "Not allowed."})
        files = {"/": ("index.html", "text/html; charset=utf-8"),
                 "/app.js": ("app.js", "text/javascript; charset=utf-8"),
                 "/brain.js": ("brain.js", "text/javascript; charset=utf-8"),
                 "/voice.js": ("voice.js", "text/javascript; charset=utf-8"),
                 "/bench.js": ("bench.js", "text/javascript; charset=utf-8"),
                 "/mic.js": ("mic.js", "text/javascript; charset=utf-8"),
                 "/icon.png": ("icon.png", "image/png")}
        path = urllib.parse.urlsplit(self.path).path
        if path in files:
            name, kind = files[path]
            data = (HERE / "web" / name).read_bytes()
            return self.reply(200, data.replace(b"{{NAME}}", settings.NAME.encode()), kind)
        if path in ("/workshop/index.html", "/workshop/hands.js"):
            kind = "text/html" if path.endswith("html") else "text/javascript"
            return self.reply(200, (HERE / "web" / path[1:]).read_bytes(), kind + "; charset=utf-8", WORKSHOP)
        if path == "/api/status":
            return self.reply(200, {"model": self.server.settings.current["model"],
                                    "documents": self.server.store.documents()})
        if path == "/api/settings":
            return self.reply(200, self.describe_settings())
        self.reply(404, {"error": "Not found."})

    def do_POST(self):
        if not self.allowed():
            return self.reply(403, {"error": "Not allowed."})
        try:
            size = int(self.headers.get("Content-Length", 0))
        except ValueError:
            size = -1
        if not 0 <= size <= MAX_UPLOAD:
            self.close_connection = True
            return self.reply(413, {"error": "That file is too large. The limit is 60 MB."})
        body = self.rfile.read(size)
        jobs = {"/api/ask": self.ask, "/api/upload": self.upload, "/api/remove": self.remove,
                "/api/settings": self.change_settings, "/api/build": self.build}
        speech = {"/api/speak": self.speak, "/api/listen": self.listen, "/api/note": self.note}
        if self.path in speech:  # speech runs alongside an answer, so it doesn't wait its turn
            try:
                return speech[self.path](body)
            except voice.VoiceError as e:
                return self.reply(400, {"error": str(e)})
            except (ValueError, KeyError, TypeError, AttributeError):
                return self.reply(400, {"error": "The request wasn't valid."})
        if self.path not in jobs:
            return self.reply(404, {"error": "Not found."})
        if not busy.acquire(blocking=False):
            return self.reply(409, {"error": "Still working on the last request. Try again in a moment."})
        try:
            jobs[self.path](body)
        except (ValueError, KeyError, TypeError, AttributeError):
            self.reply(400, {"error": "The request wasn't valid."})
        finally:
            busy.release()

    def ask(self, body):
        data = json.loads(body)
        question = data["question"].strip()[:2000]
        history = [{"question": str(h["question"]), "answer": str(h["answer"])} for h in data.get("history", [])[-2:]]
        if not question:
            raise ValueError
        self.stream(guard(agent.ask(question, self.server.store, history, data.get("web") is True,
                                    self.server.settings.current, data.get("spoken") is True)))

    def speak(self, body):
        self.reply(200, voice.speak(str(json.loads(body)["text"]), self.server.settings.current["voice"]), "audio/wav")

    def listen(self, body):
        self.reply(200, voice.hear(body, self.headers.get("X-Start") == "1"))

    def note(self, body):
        """Writes the loudness figures of a clap to the log, so missed claps can be looked into."""
        data = json.loads(body)
        what = data["what"] if data["what"] in ("one", "two", "other") else "?"
        print(time.strftime("%Y-%m-%d %H:%M:%S"), "clap", what, *(f"{k} {float(data[k]):.4g}" for k in ("top", "room", "sharp", "left")))
        self.reply(200, {"ok": True})

    def build(self, body):
        data = json.loads(body)
        self.stream(guard(workshop.plan(str(data["text"])[:300], data["parts"][:40], data.get("selected"),
                                        self.server.settings.current["model"])))

    def upload(self, body):
        name = urllib.parse.unquote(self.headers.get("X-Filename", ""))
        if not name:
            raise ValueError
        self.stream(guard(self.add(name, body)))

    def add(self, name, data):
        yield {"type": "state", "state": "learning"}
        added = self.server.store.add(name, data)
        yield {"type": "added", "name": name, "new": added}

    def remove(self, body):
        self.server.store.remove(int(json.loads(body)["id"]))
        self.reply(200, {"ok": True})

    def describe_settings(self):
        try:
            models, problem = llm.models(), ""
        except llm.ModelError as e:
            models, problem = [], str(e)
        return {"settings": self.server.settings.current, "models": models, "problem": problem,
                "personalities": [{"id": k, "name": v[0]} for k, v in settings.PERSONALITIES.items()],
                "lengths": [{"id": k, "name": v[0]} for k, v in settings.LENGTHS.items()],
                "max_custom": settings.MAX_CUSTOM, "speech": voice.available(),
                "voices": [{"id": k, "name": v[0]} for k, v in voice.VOICES.items()]}

    def change_settings(self, body):
        try:
            self.reply(200, {"settings": self.server.settings.save(json.loads(body))})
        except (settings.SettingsError, llm.ModelError) as e:
            self.reply(400, {"error": str(e)})


def guard(events):
    """Turns failures into a message the user can act on."""
    try:
        yield from events
    except (llm.ModelError, store.DocumentError) as e:
        yield {"type": "error", "error": str(e)}
    except Exception:
        traceback.print_exc()
        yield {"type": "error", "error": "Something went wrong. The details are in cyrus.log, or in the black window."}


class Server(ThreadingHTTPServer):
    # Windows would otherwise let a second copy take the same port without an error.
    allow_reuse_address = os.name != "nt"


def make_server(port, database):
    server = Server(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    server.store = store.Store(database)
    server.settings = settings.Settings(Path(database).with_name("settings.json"))
    return server


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=8765)
    p.add_argument("--no-browser", action="store_true")
    p.add_argument("--database", default=HERE / "memory.db")
    a = p.parse_args()
    address = f"http://127.0.0.1:{a.port}"
    try:
        server = make_server(a.port, a.database)
    except OSError:
        print(f"Already running, or port {a.port} is taken. Opening {address}")
        webbrowser.open(address)
        sys.exit(1)
    print(f"{settings.NAME} is running at {address}\nKeep this window open. Close it to stop.", flush=True)
    if not a.no_browser:
        webbrowser.open(address)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
