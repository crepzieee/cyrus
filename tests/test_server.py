"""Tests the web server without a model."""
import http.client
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parents[1]))
import voice
import agent, llm, server, settings, workshop  # noqa: E401


class Server(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(); self.addCleanup(tmp.cleanup)
        self.server = server.make_server(0, Path(tmp.name) / "t.db")
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close); self.addCleanup(self.server.shutdown)
        p = mock.patch.object(llm, "embed", lambda ts: [[1.0, 2.0] for _ in ts]); p.start(); self.addCleanup(p.stop)

    def request(self, method, path, body=b"", **headers):
        c = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=10)
        c.request(method, path, body, {"X-Local-AI": "1", **{k.replace("_", "-"): v for k, v in headers.items()}})
        r = c.getresponse(); data = r.read(); c.close()
        return r.status, data

    def test_pages(self):
        for path in ("/", "/app.js", "/brain.js", "/icon.png", "/api/status"):
            self.assertEqual(self.request("GET", path)[0], 200)
        self.assertIn(settings.NAME.encode(), self.request("GET", "/")[1])
        self.assertEqual(self.request("GET", "/../server.py")[0], 404)

    def test_other_websites_are_refused(self):
        self.assertEqual(self.request("GET", "/api/status", Host="evil.example")[0], 403)
        self.assertEqual(self.request("POST", "/api/ask", b"{}", X_Local_AI="")[0], 403)

    def test_upload_then_remove(self):
        code, data = self.request("POST", "/api/upload", b"Hello there", X_Filename="..%2F..%2Fnote.txt")
        self.assertEqual(json.loads(data.splitlines()[-1])["type"], "added")
        docs = json.loads(self.request("GET", "/api/status")[1])["documents"]
        self.assertEqual(docs[0]["name"], "note.txt")
        self.request("POST", "/api/remove", json.dumps({"id": docs[0]["id"]}).encode())
        self.assertEqual(json.loads(self.request("GET", "/api/status")[1])["documents"], [])

    def test_settings(self):
        with mock.patch.object(llm, "models", lambda: [{"name": "a", "gb": 1, "tight": False}]):
            shown = json.loads(self.request("GET", "/api/settings")[1])
            self.assertEqual(shown["settings"], settings.DEFAULTS)
            code, data = self.request("POST", "/api/settings", b'{"length":"short"}')
            self.assertEqual((code, json.loads(data)["settings"]["length"]), (200, "short"))
            code, data = self.request("POST", "/api/settings", b'{"model":"nope"}')
            self.assertEqual(code, 400); self.assertIn(b"isn't installed", data)
        def offline():
            raise llm.ModelError("Can't reach Ollama.")
        with mock.patch.object(llm, "models", offline):
            code, data = self.request("GET", "/api/settings")
            self.assertEqual((code, json.loads(data)["problem"]), (200, "Can't reach Ollama."))

    def test_speech(self):
        self.assertEqual(voice.readable("**Ten** percent [1], see https://a.b/c [2, 3].\n- Next"), "Ten percent, see the link. Next")
        self.assertEqual(voice.readable("[1] **"), "")
        with mock.patch.object(voice, "speak", lambda text, name: f"{name}:{text}".encode()), \
                mock.patch.object(voice, "hear", lambda sound, start: {"text": len(sound), "talking": start}):
            server.busy.acquire()  # speech has to work while an answer is being written
            try:
                self.assertEqual(self.request("POST", "/api/speak", b'{"text":"hi"}'), (200, f"{voice.DEFAULT}:hi".encode()))
                self.assertEqual(json.loads(self.request("POST", "/api/listen", b"abcd", X_Start="1")[1]), {"text": 4, "talking": True})
            finally:
                server.busy.release()
        with mock.patch.object(voice, "available", lambda: False), mock.patch.object(voice, "_engines", {}):
            code, data = self.request("POST", "/api/speak", b'{"text":"hi"}')
            self.assertEqual(code, 400); self.assertIn(b"aren't installed", data)
        self.assertEqual(settings.clean({"voice": "nope", "aloud": "yes"}), settings.DEFAULTS)

    def test_workshop(self):
        code, page = self.request("GET", "/workshop/index.html")
        self.assertEqual(code, 200); self.assertIn(b"CyrusWorkshop", page)
        self.assertEqual(self.request("GET", "/workshop/../server.py")[0], 404)
        ask = json.dumps({"text": "a tower", "parts": [], "selected": None}).encode()
        pieces = [("text", '[{"op":"add","dims":{"w"'), ("text", ':4}},{"op":"sel'), ("text", 'ect","id":1}]')]
        with mock.patch.object(llm, "chat", lambda *a: iter(pieces)):
            got = [json.loads(x) for x in self.request("POST", "/api/build", ask)[1].splitlines()]
            self.assertEqual([e["op"] for e in got], [{"op": "add", "dims": {"w": 4}}, {"op": "select", "id": 1}])
        leg = {"op": "add", "type": "cylinder", "name": "Leg", "dims": {"dia": 5, "h": 40}, "x": 10, "z": 10, "bottom": 0, "copies": "4"}
        self.assertEqual([o["pos"] for o in workshop.placed(leg, 0)], [[10, 20, 10], [-10, 20, 10], [10, 20, -10], [-10, 20, -10]])
        with mock.patch.object(llm, "chat", lambda *a: iter([("text", '[{"op":')])):
            self.assertIn(b"too big", self.request("POST", "/api/build", ask)[1])
        note = {"what": "two\nfake line", "top": 0.2, "room": 0.001, "sharp": 2, "left": 0.1}
        with mock.patch("builtins.print") as out:
            self.assertEqual(self.request("POST", "/api/note", json.dumps(note).encode())[0], 200)
        self.assertEqual(out.call_args.args[2], "?")

    def test_errors_are_readable_and_release_the_lock(self):
        self.assertEqual(self.request("POST", "/api/ask", b"not json")[0], 400)
        self.assertEqual(self.request("POST", "/api/ask", b'{"question":" "}')[0], 400)
        self.assertIn(b"only PDF", self.request("POST", "/api/upload", b"x", X_Filename="a.exe")[1])
        def broken(*a, **k):
            raise llm.ModelError("Can't reach Ollama.")
            yield
        with mock.patch.object(agent, "ask", broken):
            self.assertIn(b"Can't reach Ollama", self.request("POST", "/api/ask", b'{"question":"hi"}')[1])
        self.assertFalse(server.busy.locked())


if __name__ == "__main__":
    unittest.main()
