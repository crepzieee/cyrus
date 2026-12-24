"""Turns a sentence the workshop's own parser doesn't know into workshop operations."""
import json
import re

import llm

SIZES = {"box": "w,h,d", "cylinder": "dia,h", "tube": "dia,bore,h", "sphere": "dia", "cone": "dia,top,h", "ring": "dia,thick",
         "gear": "teeth,module,h,bore", "plate": "w,d,h,hole", "hex": "across,bore,h"}
PROMPT = f"""You build 3D objects from simple parts, in millimetres.
Parts and their dims: {"; ".join(f"{k}: {v}" for k, v in SIZES.items())}. h is the height.
For each part give: bottom, how high its underside is above the bench, and x and z, where its middle is. A part resting on another has bottom equal to the top of that one.
copies "4" repeats a part at all four corners of x and z, "2" repeats it on the left and right. Use it for legs, wheels, posts and wings.
Build from the ground up, with at most 8 parts that make the object easy to recognise. Example, a stool:
[{{"op":"add","type":"cylinder","name":"Leg","dims":{{"dia":5,"h":40}},"x":14,"z":14,"bottom":0,"copies":"4"}},{{"op":"add","type":"cylinder","name":"Seat","dims":{{"dia":45,"h":5}},"x":0,"z":0,"bottom":40}}]
To change a part already on the bench, first select it by id, then use resize (dims), move (by), rotate (axis, deg) or delete.
Anything can be built as a simple shape: a tree is a trunk and round leaves, a car is a body and wheels. Only answer [] if nothing is asked for."""
HEIGHT = {"sphere": ("dia", 36), "ring": ("thick", 6), "box": ("h", 20), "cylinder": ("h", 30), "tube": ("h", 30), "cone": ("h", 40),
          "gear": ("h", 8), "plate": ("h", 4), "hex": ("h", 10)}
NEW = re.compile(r"\b(?:make|build|draw|design|create|model|construct|sketch)\s+(?:me |us )?(?:an?|the|some|another|two|three|\d+)\b", re.I)
NUMBERS = {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3}
SHAPE = {"type": "array", "maxItems": 12, "items": {"type": "object", "required": ["op"], "properties": {
    "op": {"enum": ["add", "select", "resize", "move", "rotate", "delete"]}, "type": {"enum": list(SIZES)}, "name": {"type": "string"},
    "id": {"type": "integer"}, "dims": {"type": "object", "additionalProperties": {"type": "number"}}, "x": {"type": "number"}, "z": {"type": "number"}, "bottom": {"type": "number"},
    "copies": {"enum": ["1", "2", "4"]}, "by": NUMBERS,
    "axis": {"enum": ["x", "y", "z"]}, "deg": {"type": "number"}}}}


def number(value, default=0.0):
    return float(value) if isinstance(value, (int, float)) and abs(value) < 5000 else default


def placed(op, shift):
    """Works out where a part's middle is, because small models get that wrong. Gives one operation for each copy."""
    if op.get("op") != "add" or op.get("type") not in HEIGHT:
        return [op]
    dims = op.get("dims") if isinstance(op.get("dims"), dict) else {}
    key, usual = HEIGHT[op["type"]]
    x, z, y = number(op.get("x")), number(op.get("z")), max(0.0, number(op.get("bottom"))) + number(dims.get(key), usual) / 2
    corners = {"2": [(x, z), (-x, z)], "4": [(x, z), (-x, z), (x, -z), (-x, -z)]}.get(op.get("copies"), [(x, z)])
    return [{"op": "add", "type": op["type"], "name": op.get("name"), "dims": dims, "pos": [a + shift, y, b]} for a, b in dict.fromkeys(corners)]


def plan(text, parts, selected, model):
    """Yields one operation at a time, as the model writes them. The workshop checks each one again before using it."""
    bench = "; ".join(f"id {p['id']} {p['type']} {p['name']} {json.dumps(p['dims']) if len(parts) < 7 or p['id'] == selected else ''} "
                      f"at {p['pos']}" for p in parts) or "empty"
    messages = [{"role": "system", "content": PROMPT},
                {"role": "user", "content": f"On the bench: {bench}. Selected: {selected or 'nothing'}.\n\n{text}"}]
    # Something new goes beside what is already there, not through it.
    shift = max((number(p["pos"][0]) + max(map(number, p["dims"].values()), default=0) / 2 for p in parts), default=-60) + 60 if NEW.search(text) else 0
    rest, found = "", 0
    for kind, value in llm.chat(messages, None, 700, model, {**SHAPE, "minItems": 3} if NEW.search(text) else SHAPE):
        if kind != "text":
            continue
        rest += value
        while (start := rest.find("{")) >= 0:
            try:
                op, end = json.JSONDecoder().raw_decode(rest, start)
            except ValueError:  # this one isn't finished yet
                break
            rest, found = rest[end:], found + 1
            for one in placed(op, shift):
                yield {"type": "op", "op": one}
    if not found and "{" in rest:
        raise llm.ModelError("That was too big for the model. Ask for something simpler, or one part at a time.")
