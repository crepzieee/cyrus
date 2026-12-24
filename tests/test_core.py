"""Fast tests that need no model. Run: python -m unittest discover tests"""
import io
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parents[1]))
import agent, citations, llm, settings, store, tools  # noqa: E401

SRC = [{"id": 1, "title": "a", "page": None, "url": None, "score": .9,
        "text": "Customers may return most items within 45 days of delivery for a full refund."},
       {"id": 2, "title": "b", "page": None, "url": None, "score": .9,
        "text": "Express delivery costs $18.50 per order and arrives in two working days."}]


def fake_embed(texts):
    return [[1.0 + t.lower().count("refund") * 5, 1.0 + t.lower().count("forklift") * 5, 1.0] for t in texts]


def pdf(text):
    stream = f"BT /F1 12 Tf 50 700 Td ({text}) Tj ET".encode()
    objs = [b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
            b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
            b"<</Length %d>>stream\n%s\nendstream" % (len(stream), stream),
            b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"]
    out, at = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        at.append(len(out)); out += b"%d 0 obj" % i + o + b"endobj\n"
    x = len(out)
    out += b"xref\n0 6\n0000000000 65535 f \n" + b"".join(b"%010d 00000 n \n" % a for a in at)
    return out + b"trailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % x


class Citations(unittest.TestCase):
    def status(self, text, calcs=()):
        return [(s["status"], [c["n"] for c in s["sources"]]) for s in citations.check(text, SRC, calcs)]

    def test_correct(self):
        self.assertEqual(self.status("You can return most items within 45 days of delivery [1]."), [("supported", [1])])

    def test_wrong_number_is_caught(self):
        self.assertEqual(self.status("You can return most items within 60 days of delivery [1]."), [("unsupported", [])])

    def test_wrong_citation_is_corrected(self):
        self.assertEqual(self.status("Express delivery costs $18.50 per order [1]."), [("supported", [2])])

    def test_citation_that_does_not_exist(self):
        self.assertEqual(self.status("Forklifts are painted bright yellow [9]."), [("unsupported", [])])

    def test_number_words(self):
        self.assertEqual(self.status("Express delivery arrives in 2 working days [2]."), [("supported", [2])])

    def test_not_found(self):
        self.assertEqual(self.status("I couldn't find that in your documents."), [("not_found", [])])

    def test_citation_after_full_stop(self):
        self.assertEqual(self.status("Express delivery costs $18.50 per order. [2] Return most items within 45 days. [1]"),
                         [("supported", [2]), ("supported", [1])])

    def test_year_in_title_counts(self):
        src = [{**SRC[0], "title": "refund-policy-2026.md"}]
        ok = citations.check("Under the 2026 policy, customers may return most items within 45 days.", src)
        self.assertEqual(ok[0]["status"], "supported")
        wrong = citations.check("Under the 2024 policy, customers may return most items within 45 days.", src)
        self.assertEqual(wrong[0]["status"], "unsupported")

    def test_number_from_the_question_is_never_called_supported(self):
        s = citations.check("Yes, customers may return most items within 60 days of delivery [1].", SRC, (),
                            "Can I return items within 60 days?")
        self.assertEqual((s[0]["status"], s[0]["sources"]), ("inferred", []))
        s = citations.check("Customers may return most items within 90 days [1].", SRC, (), "Is it 60 days?")
        self.assertEqual(s[0]["status"], "unsupported")

    def test_headings_and_line_breaks(self):
        s = citations.check("**Refund window:**\n- Return most items within 45 days [1]. Express delivery costs $18.50 per order [2].", SRC)
        self.assertEqual([(x["status"], x["new_line"]) for x in s], [("plain", True), ("supported", True), ("supported", False)])

    def test_calculation(self):
        self.assertEqual(self.status("The total is $55.50.", ["3 * 18.50 = 55.5"]), [("supported", [])])


class Tools(unittest.TestCase):
    def test_calculate(self):
        self.assertEqual(tools.calculate("3 * 18.50"), "3 * 18.50 = 55.5")
        self.assertEqual(tools.calculate("$1,200 / 4"), "1200 / 4 = 300")

    def test_calculate_refuses_code(self):
        for bad in ("__import__('os')", "9**9**9**9", "1/0", "", "a+1", "(" * 150):
            with self.assertRaises(tools.ToolError, msg=bad):
                tools.calculate(bad)


class Documents(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        p = mock.patch.object(llm, "embed", fake_embed); p.start(); self.addCleanup(p.stop)
        self.s = store.Store(Path(self.tmp.name) / "t.db")

    def test_split_loses_nothing_and_keeps_headings(self):
        text = "# Title\n\n## Part\n\n" + "\n\n".join(f"Sentence number {i} here. " * 12 for i in range(9))
        parts = store.split(text)
        for i in range(9):
            self.assertTrue(any(f"number {i} " in p for p in parts))
        self.assertTrue(all("## Part" in p for p in parts))
        self.assertEqual("".join(store.split("x" * 2000)), "x" * 2000)

    def test_add_search_update_remove(self):
        self.assertTrue(self.s.add("a.txt", b"Our refund window is long."))
        self.assertFalse(self.s.add("a.txt", b"Our refund window is long."))
        self.s.add("b.txt", b"Forklift rules apply.")
        self.assertEqual(self.s.search("refund")[0]["title"], "a.txt")
        self.s.add("a.txt", b"The refund window is now short.")
        self.assertEqual(len(self.s.documents()), 2)
        self.assertIn("now short", self.s.search("refund")[0]["text"])
        self.s.remove(self.s.documents()[0]["id"])
        self.assertEqual([d["name"] for d in self.s.documents()], ["b.txt"])
        self.assertEqual(self.s.search('"; DROP TABLE docs --')[0]["title"], "b.txt")

    def test_file_types(self):
        from docx import Document
        d = Document(); d.add_paragraph("Hello from Word"); t = d.add_table(1, 2)
        t.cell(0, 0).text, t.cell(0, 1).text = "Price", "42"
        b = io.BytesIO(); d.save(b)
        self.assertIn("Price | 42", store.read_pages("a.docx", b.getvalue())[0][1])
        self.assertEqual(store.read_pages("a.pdf", pdf("Hello from PDF"))[0], (1, "Hello from PDF"))

    def test_bad_files(self):
        for name, data in (("a.exe", b"x"), ("a.pdf", b"junk"), ("a.docx", b"junk"), ("a.txt", b"  ")):
            with self.assertRaises(store.DocumentError, msg=name):
                self.s.add(name, data)
        self.assertEqual(self.s.documents(), [])


class Settings(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(); self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "settings.json"

    def test_saved_and_read_back(self):
        settings.Settings(self.path).save({"personality": "witty", "length": "short"})
        again = settings.Settings(self.path).current
        self.assertEqual((again["personality"], again["length"]), ("witty", "short"))

    def test_bad_values_and_damaged_files_use_the_defaults(self):
        self.assertEqual(settings.clean({"personality": ["x"], "length": "endless", "custom": 5, "model": ""}), settings.DEFAULTS)
        self.assertEqual(len(settings.clean({"custom": "x" * 999})["custom"]), settings.MAX_CUSTOM)
        self.path.write_text("{oops")
        self.assertEqual(settings.Settings(self.path).current, settings.DEFAULTS)

    def test_changing_model_frees_the_old_one(self):
        s = settings.Settings(self.path)
        with mock.patch.object(llm, "models", lambda: [{"name": "small"}]), mock.patch.object(llm, "unload") as unload:
            with self.assertRaises(settings.SettingsError):
                s.save({"model": "missing"})
            unload.assert_not_called()
            self.assertEqual(s.save({"model": "small"})["model"], "small")
            unload.assert_called_once_with(settings.DEFAULTS["model"])

    def test_models_that_cannot_chat_are_left_out_and_big_ones_marked(self):
        chat, gb = ["completion", "tools"], 10 ** 9
        answers = {"/api/ps": [{"name": "now", "size": 3 * gb}],
                   "/api/tags": [{"name": "now", "size": 3 * gb, "capabilities": chat},
                                 {"name": "big", "size": 9 * gb, "capabilities": chat},
                                 {"name": "small", "size": 2 * gb, "capabilities": chat},
                                 {"name": "embed", "size": gb, "capabilities": ["embedding"]}]}
        with mock.patch.object(llm, "_get", answers.get), mock.patch.object(llm, "free_memory", lambda: 3 * gb):
            self.assertEqual({m["name"]: m["tight"] for m in llm.models()}, {"now": False, "big": True, "small": False})


class Agent(unittest.TestCase):
    def run_agent(self, *rounds, **kw):
        seen, script = [], iter(rounds)
        def chat(messages, tools=None, max_tokens=0, model=None):
            seen.append((list(messages), tools, max_tokens, model))
            yield from next(script)
        fake = mock.Mock(index=([1], None)); fake.search.return_value = SRC
        with mock.patch.object(llm, "chat", chat):
            return list(agent.ask("How long do I have?", fake, **kw)), seen

    @staticmethod
    def call(name, **args):
        return [("tools", [{"function": {"name": name, "arguments": args}}])]

    def test_answer_with_sources(self):
        events, seen = self.run_agent([("text", "Return most items within 45 days [1].")])
        self.assertEqual(events[-1]["sentences"][0]["status"], "supported")
        self.assertEqual([s["n"] for s in events[-1]["sources"]], [1])
        self.assertIn("[1] a", seen[0][0][-1]["content"])

    def test_tool_errors_go_back_to_the_model(self):
        _, seen = self.run_agent(self.call("nonsense", x="y"), self.call("calculate", expression="1/0"),
                                 [("text", "I couldn't find that in your documents.")])
        self.assertIn("no tool called nonsense", seen[1][0][-1]["content"])
        self.assertIn("Error", seen[2][0][-1]["content"])
        self.assertIsNone(seen[2][1])  # no tools in the last round, so it can't loop forever

    def test_wikipedia_is_off_unless_allowed(self):
        with mock.patch.object(tools, "wikipedia") as w:
            _, seen = self.run_agent(self.call("search_wikipedia", query="x"), [("text", "Hello there.")])
            w.assert_not_called()

    def test_settings_reach_the_model_and_keep_the_rules(self):
        how = settings.clean({"personality": "custom", "custom": "Talk like a pirate", "length": "detailed", "model": "m"})
        _, seen = self.run_agent([("text", "Hello there.")], settings=how)
        prompt = seen[0][0][0]["content"]
        self.assertTrue(prompt.startswith(agent.SYSTEM))
        self.assertIn("Talk like a pirate", prompt)
        self.assertEqual(seen[0][2:], (900, "m"))

    def test_small_talk_skips_the_documents_and_tools(self):
        for text in ("hello", "Hey Cyrus!", "Hi, how are you?", "thanks", "What\u2019s your name?"):
            self.assertTrue(agent.SMALL_TALK.fullmatch(text.replace("\u2019", "'")), text)
        for text in ("Hello, what is our refund policy?", "hi there what about forklifts", "who are you selling to"):
            self.assertFalse(agent.SMALL_TALK.fullmatch(text), text)
        fake = mock.Mock(index=([1], None))
        with mock.patch.object(llm, "chat", return_value=iter([("text", "Hello!")])) as chat:
            events = list(agent.ask("hello", fake, web=True))
        fake.search.assert_not_called()
        self.assertEqual(chat.call_args[0][1], [])
        self.assertTrue(events[-1]["small_talk"])

    def test_empty_answer_is_an_error(self):
        with self.assertRaises(llm.ModelError):
            self.run_agent([])


if __name__ == "__main__":
    unittest.main()
