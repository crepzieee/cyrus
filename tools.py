"""Tools the model may call. All of them only read; none can change anything."""
import ast
import json
import operator
import urllib.error
import urllib.parse
import urllib.request

OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv,
       ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod, ast.Pow: operator.pow,
       ast.USub: operator.neg, ast.UAdd: operator.pos}


class ToolError(Exception):
    """A tool failure, worded so the model can react to it."""


def calculate(expression):
    """Arithmetic only: the expression is parsed, never executed as code."""
    def run(n):
        if isinstance(n, ast.Constant) and type(n.value) in (int, float):
            return n.value
        if isinstance(n, ast.UnaryOp) and type(n.op) in OPS:
            return OPS[type(n.op)](run(n.operand))
        if isinstance(n, ast.BinOp) and type(n.op) in OPS:
            a, b = run(n.left), run(n.right)
            if isinstance(n.op, ast.Pow) and (abs(b) > 100 or abs(a) > 1e6):
                raise ToolError("That power is too large.")
            return OPS[type(n.op)](a, b)
        raise ToolError("Only numbers and + - * / // % ** ( ) are allowed.")
    text = str(expression).replace(",", "").replace("$", "").replace("×", "*").replace("÷", "/").strip()
    if len(text) > 200:
        raise ToolError("The expression is too long.")
    try:
        value = run(ast.parse(text, mode="eval").body)
        return f"{text} = {round(value, 10):.10g}"
    except (SyntaxError, ZeroDivisionError, OverflowError, TypeError, ValueError, RecursionError) as e:
        raise ToolError(f"Couldn't calculate that: {e}") from e


def wikipedia(query, limit=2):
    params = {"action": "query", "format": "json", "generator": "search", "gsrsearch": query[:200],
              "gsrlimit": limit, "prop": "extracts|info", "inprop": "url", "exintro": 1,
              "explaintext": 1, "exlimit": limit, "exchars": 1000}
    req = urllib.request.Request("https://en.wikipedia.org/w/api.php?" + urllib.parse.urlencode(params),
                                 headers={"User-Agent": "LocalAI/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            pages = json.load(r).get("query", {}).get("pages", {}).values()
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise ToolError("Wikipedia couldn't be reached.") from e
    return [{"id": None, "title": f"Wikipedia: {p['title']}", "page": None, "text": p["extract"],
             "score": None, "url": p.get("fullurl")}
            for p in sorted(pages, key=lambda p: p.get("index", 0)) if p.get("extract")]


def _spec(name, description, arg, arg_description):
    return {"type": "function", "function": {"name": name, "description": description, "parameters": {
        "type": "object", "properties": {arg: {"type": "string", "description": arg_description}},
        "required": [arg]}}}


SEARCH = _spec("search_documents", "Search the user's documents again with different words.",
               "query", "What to look for")
CALCULATE = _spec("calculate", "Do exact arithmetic. Always use this for sums.",
                  "expression", "For example 3 * 49.99")
WIKIPEDIA = _spec("search_wikipedia", "Look up general facts on Wikipedia.", "query", "Topic to look up")
