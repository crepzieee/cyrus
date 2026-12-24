"""Checks an answer against its sources with plain code, so the model can't grade itself."""
import re

WORDS = {w: str(i) for i, w in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen "
    "sixteen seventeen eighteen nineteen twenty".split())} | {
    "thirty": "30", "forty": "40", "fifty": "50", "sixty": "60", "ninety": "90", "hundred": "100"}
STOP = set("a an and are as at be been but by can could did do does for from had has have if in into is it "
           "its may must no not of on or our shall should so than that the their them then there these they "
           "this those to was we were what when which who will with would you your i also any all each per "
           "according document documents source sources states says based".split())
NOT_FOUND = re.compile(r"(could ?n.t|could not|did ?n.t|did not|do ?n.t|does ?n.t|do not|does not|no|not|unable to)"
                       r"\b.{0,40}\b(find|found|contain|mention|specif|information|say|state|provide|include|cover)", re.I)
CITE = re.compile(r"\[(\d+)\]")


def numbers(text):
    found = {n.replace(",", "").rstrip(".") for n in re.findall(r"\d[\d,]*(?:\.\d+)?", text)}
    found |= {WORDS[w] for w in re.findall(r"[a-z]+", text.lower()) if w in WORDS and w != "one"}
    return {n.rstrip("0").rstrip(".") if "." in n else n for n in found}


def words(text):
    return {w[:5] for w in re.findall(r"[a-z]{2,}", text.lower()) if w not in STOP and w not in WORDS}


def support(sentence, passage):
    """0 to 1. Any number missing from the passage means no support at all."""
    if not numbers(sentence) <= numbers(passage):
        return 0.0
    need = words(sentence)
    return len(need & words(passage)) / len(need) if need else 1.0


def tidy(text):
    text = re.sub(r"\[(\d+(?:\s*,\s*\d+)+)\]",
                  lambda m: "".join(f"[{n.strip()}]" for n in m[1].split(",")), text)
    return re.sub(r"([.!?])\s*((?:\[\d+\]\s*)+)(?=\s|$)", lambda m: f" {m[2].strip()}{m[1]} ", text).strip()


def best_quote(sentence, passage):
    """The part of the passage that backs the sentence up."""
    options = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n", passage) if s.strip() and not s.startswith("#")]
    need, nums = words(sentence), numbers(sentence)
    return max(options or [passage], key=lambda s: len(need & words(s)) + 2 * len(nums & numbers(s)))[:400]


def check(answer, sources, calculations=(), question=""):
    """Returns the sentences of the answer, each marked:
    supported, unsupported, not_found (it says the sources lack the answer), plain, or
    inferred (it applies the sources to a number from the question, such as "$600 needs approval")."""
    result = []
    texts = [f"{s['title']}\n{s['text']}" for s in sources]  # a title often holds the year
    for line in tidy(answer).splitlines():
        new_line = True
        for sentence in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9\"“*(-])", line.strip()):
            if not sentence:
                continue
            cited = [int(n) for n in CITE.findall(sentence)]
            text = re.sub(r"\s+([.!?,])", r"\1", CITE.sub("", sentence)).strip()
            claim = re.sub(r"^\s*(?:[-*]|\d+[.)])\s+", "", text).replace("**", "")  # without list marks or bold
            entry = {"text": text, "sources": [], "status": "plain", "new_line": new_line}
            new_line = False
            result.append(entry)
            if not words(claim) or claim.endswith(("?", ":")):
                continue
            if NOT_FOUND.search(claim) and not cited:
                entry["status"] = "not_found"
                continue
            scores = {i: support(claim, t) for i, t in enumerate(texts, 1)}
            good = [n for n in dict.fromkeys(cited) if scores.get(n, 0) >= 0.5]
            if not good and scores:  # wrong or missing citation: use the source that does back it up
                n = max(scores, key=scores.get)
                good = [n] if scores[n] >= 0.6 else []
            if not good and cited and sources:  # a claim that combines the sources it cites
                joined = " ".join(texts[n - 1] for n in cited if 0 < n <= len(sources))
                extra = " ".join(calculations)
                if joined and support(claim, f"{joined} {extra}") >= 0.6:
                    good = [n for n in dict.fromkeys(cited) if 0 < n <= len(sources)]
            if good:
                entry["status"] = "supported"
                entry["sources"] = [{"n": n, "quote": best_quote(claim, sources[n - 1]["text"])} for n in good]
            elif calculations and numbers(claim) and numbers(claim) <= numbers(" ".join(calculations)):
                entry["status"] = "supported"
            elif numbers(claim) & numbers(question) and any(
                    numbers(claim) <= numbers(t) | numbers(question) and support(re.sub(r"\d[\d,.]*", "", claim), t) >= 0.4
                    for t in texts):
                entry["status"] = "inferred"  # never "supported": the number isn't in any source
            else:
                entry["status"] = "unsupported"
    return result
