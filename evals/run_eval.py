"""Measures quality on questions with known answers, and compares with the saved baseline.

python evals/run_eval.py --search-only     seconds: does search find the right document?
python evals/run_eval.py                   minutes: full answers from the model
python evals/run_eval.py --save-baseline   also keeps this result as the one to beat
python evals/run_eval.py --personality witty --length detailed   try other settings
"""
import argparse
import json
import re
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent))
sys.stdout.reconfigure(encoding="utf-8")
import agent, llm, settings, store  # noqa: E401, E402


def grade(case, done):
    text = " ".join(s["text"] for s in done["sentences"])
    said_no = any(s["status"] == "not_found" for s in done["sentences"])
    if case["doc"] is None and not case["must"]:
        return said_no and not any(s["status"] == "supported" for s in done["sentences"])
    return all(re.search(m, text, re.I) for m in case["must"])


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--search-only", action="store_true")
    p.add_argument("--save-baseline", action="store_true")
    p.add_argument("--personality", choices=[k for k in settings.PERSONALITIES if k != "custom"], default="plain")
    p.add_argument("--length", choices=list(settings.LENGTHS), default="normal")
    p.add_argument("--model", default=llm.CHAT_MODEL)
    a = p.parse_args()
    how = settings.clean({"personality": a.personality, "length": a.length, "model": a.model})
    cases = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory() as tmp:
        s = store.Store(Path(tmp) / "eval.db")
        for f in sorted((HERE.parent / "samples").glob("*.md")):
            s.add(f.name, f.read_bytes())
        hits = []
        for c in cases:
            found = s.search(c["q"])
            if c["doc"]:
                hits.append(c["doc"] == found[0]["title"])
            print(f"{'  ' if not c['doc'] or hits[-1] else '✗ '}{c['q'][:60]:60} top: {found[0]['title']} "
                  f"{[round(f['score'], 2) for f in found]}", flush=True)
        result = {"search_top1": sum(hits) / len(hits)}
        if not a.search_only:
            rows = []
            for c in cases:
                start = time.time()
                try:
                    done = list(agent.ask(c["q"], s, settings=how))[-1]
                    ok, answer = grade(c, done), " ".join(x["text"] for x in done["sentences"])
                    marks = [x["status"] for x in done["sentences"]]
                except llm.ModelError as e:
                    ok, answer, marks = False, f"ERROR {e}", []
                rows.append({"q": c["q"], "answerable": bool(c["must"]), "ok": ok, "answer": answer,
                             "marks": marks, "seconds": round(time.time() - start, 1)})
                print(f"\n{'PASS' if ok else 'FAIL'} {rows[-1]['seconds']}s  {c['q']}\n     {answer}\n     {marks}", flush=True)
            def share(group):
                return sum(r["ok"] for r in group) / len(group)
            marks = [m for r in rows for m in r["marks"]]
            result |= {"correct": share([r for r in rows if r["answerable"]]),
                       "admits_not_knowing": share([r for r in rows if not r["answerable"]]),
                       "supported_claims": marks.count("supported") / max(1, marks.count("supported") + marks.count("unsupported")),
                       "median_seconds": sorted(r["seconds"] for r in rows)[len(rows) // 2]}
            (HERE / "last_run.json").write_text(json.dumps({"settings": how, "scores": result, "rows": rows},
                                                           indent=1, ensure_ascii=False), encoding="utf-8")
    base_file = HERE / "baseline.json"
    base = json.loads(base_file.read_text()) if base_file.exists() else {}
    worse = False
    print()
    for k, v in result.items():
        drop = k in base and k != "median_seconds" and v < base[k] - 1e-9
        worse |= drop
        print(f"{k:20} {v:.2f}" + (f"   baseline {base[k]:.2f}{'  WORSE' if drop else ''}" if k in base else ""))
    if a.save_baseline:
        base_file.write_text(json.dumps(result, indent=1))
    sys.exit(1 if worse else 0)


if __name__ == "__main__":
    main()
