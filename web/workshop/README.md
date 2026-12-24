# Cyrus workshop

A holographic workbench: add parts, move them, cut holes, pull the design apart, measure it, export STL.
It makes no network requests. Units are millimetres, Y is up.

## Files
- `index.html`: the whole workshop, about 1 MB.
- `hands.js`: the hand tracker (13 MB). Read only when hand control is switched on. Keep it beside `index.html`.
- `src/`, `build.mjs`, `package.json`: the source. `npm install`, then `node build.mjs`. The build also needs
  `model/hand_landmarker.task` from https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task

## Adding it to Cyrus
Serve this folder from Cyrus's own address and put it in a frame on the right, at least 600 px wide:

    <iframe id="workshop" src="/workshop/index.html" allow="camera; microphone"></iframe>

The page's security policy must allow inline scripts, `blob:` workers and scripts, and WebAssembly for this page.

Messages work only between pages on the same address. Send:

    frame.contentWindow.postMessage({ target: 'cyrus-workshop', id: 1, method: 'command', args: ['add a 40 mm gear'] }, location.origin)

The reply is `{ source: 'cyrus-workshop', id: 1, result }`. Methods: `command(text)`, `run(ops)`, `getState()`, `wake()`,
`sleep()`, `pause()`, `resume()`. Call `pause()` when the section is hidden, so it stops drawing.
Events arrive as `{ source: 'cyrus-workshop', event, data }`: `ready`, `wake`, `sleep`, `change`, `say`.
Speak `say` events in Cyrus's own voice. Inside a frame the workshop never speaks by itself.

- Spoken words: pass the transcript to `command`. "Wake up, daddy's home" wakes it.
- Common sentences are read by plain code, instantly. For anything else, `command` returns `ok: false`. The model can then
  answer with a JSON list of operations for `run`, for example
  `[{"op":"add","type":"tube","dims":{"dia":40,"bore":30,"h":20}},{"op":"explode","amount":1}]`.
  Unknown operations are refused, sizes are limited, and nothing can touch files or run code. Every change can be undone.
- Part types and sizes: `CyrusWorkshop.types`. Operations: `CyrusWorkshop.ops`. Both can be read in the browser console.

Two claps only work while Cyrus is open and the clap switch is on, because something has to be listening.

## Libraries
three.js, three-mesh-bvh and three-bvh-csg (MIT), MediaPipe Tasks Vision and its hand model (Apache 2.0). Licence texts are in `licenses/`.
