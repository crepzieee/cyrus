# Cyrus

A private AI assistant that runs entirely on your own laptop. It reads your documents, answers questions about them, shows where each fact came from, and checks its own claims. No account, no API key, no cost per message.

![Cyrus thinking: the brain unfolds, and the white cells are the passages it found](pictures/working.jpg)

## What it does

- **Answers from your documents** (PDF, Word, .txt, .md) with numbered sources. Click a number to see the exact passage.
- **Checks itself.** Ordinary code, not the AI, compares every sentence with its source and underlines what it can't match.
- **Says when it doesn't know** instead of guessing from documents that don't hold the answer.
- **Talks.** Press the microphone, start a hands-free call, or clap twice to wake it. Speech is recognised and spoken on the laptop too.
- **Shows its work as a living brain.** At rest it's a clenched cluster. When it works it unfolds, and a different region lights up for each job. The bright white cells aren't decoration: they are the passages the search really returned.
- **Builds things.** The workshop is a holographic workbench. Say "add a 40 mm gear" or "make me a table", pull the design apart, measure it, and export it for 3D printing. It has optional hand control through the camera.

| | |
|---|---|
| ![An answer with numbered sources, one sentence underlined as unmatched](pictures/answer.jpg) | ![A gearbox on the workshop bench](pictures/workshop-gearbox.jpg) |

The company in the pictures and in `samples/` is made up.

## How it works

    question -> search documents -> model answers, or uses a tool -> code checks every claim -> answer

Cyrus doesn't train its own AI model. It runs two existing open models through [Ollama](https://ollama.com): `qwen3.5:4b` writes the answers and `embeddinggemma:300m` searches by meaning. This project is everything around them.

| File | Job |
|---|---|
| `store.py` | Reads documents, splits them into passages, searches them |
| `agent.py` | Runs the steps above |
| `tools.py` | Calculator, Wikipedia |
| `citations.py` | Checks each sentence against its source |
| `settings.py` | Name, personality, answer length, model |
| `llm.py` | Talks to Ollama |
| `voice.py` | Turns speech into text and text into speech |
| `workshop.py`, `web/workshop/` | The 3D workbench |
| `server.py`, `web/` | The app and the brain |
| `app.pyw` | Opens the desktop window and cleans up when it closes |

### Why it's built this way

- **Search happens before the model runs.** A small model sometimes forgets to search. Doing it in code is more reliable and saves a slow model call.
- **Two kinds of search, combined.** Search by meaning finds "time off" when the document says "holiday". Search by exact words finds names and codes.
- **Code checks the citations, not the model.** A small model is a poor judge of its own work. Every number in a claim must appear in the source, and most of its words must too.
- **The model gets at most three rounds,** and the last has no tools, so it can't loop forever.
- **Tools can only read.** If a document contains hidden instructions, there is nothing harmful for the model to do with them.
- **The brain is drawn by the graphics chip,** because the model needs the processor.

## What leaves your computer

Nothing you ask or add, unless you tick **Allow Wikipedia**. Then the model's search words are sent to Wikipedia, and they can include words from your question or documents. The app only accepts connections from the same computer, and the workshop page is blocked from contacting anything.

## Run it

Made for Windows, with Python 3.13 and Microsoft Edge or Google Chrome. It was built and tested on one laptop with 15 GB of memory and no separate graphics card.

1. Install [Ollama](https://ollama.com), then get the two models:

       ollama pull qwen3.5:4b
       ollama pull embeddinggemma:300m

2. In this folder:

       py -m venv .venv
       .venv\Scripts\pip install -r requirements.txt

3. Run `start.bat` to open Cyrus in your browser. For its own window, run `install_shortcuts.ps1` once and use the icon it makes.
4. Add the files in `samples/` and ask, "What is our refund policy?"

### Voice (optional)

The speech files are too large to include. Download these from the [sherpa-onnx releases](https://github.com/k2-fsa/sherpa-onnx/releases) and unpack them. The voice buttons appear once they are there.

| From release | File | Unpack to |
|---|---|---|
| `asr-models` | `sherpa-onnx-moonshine-base-en-quantized-2026-02-27.tar.bz2` | `voice/listen` |
| `tts-models` | `sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2` | `voice/speak` |
| `asr-models` | `silero_vad.onnx` | `voice/silero_vad.onnx` |

Each comes with its own licence.

## How well it does

One run on 24 December 2026, with 14 questions about the sample documents:

| | |
|---|---|
| Correct answers | 11 of 11 |
| Admitted it didn't know | 3 of 3 |
| Right document ranked first by search | 9 of 10 |
| Typical answer time | 23 seconds, on battery |

This is a small test on short, clean documents, run before personality and voice were added. Expect worse results on long or messy ones.

    python -m unittest discover tests          fast, no model needed
    python evals/run_eval.py                   full answers, compared with the saved baseline

## Limits

- It's a small model, so its reasoning is weaker than that of large online assistants.
- The checker compares words and numbers, not meaning. It can miss a claim that reverses its source ("can" instead of "cannot"). It can also flag a correct sentence, usually one that combines two documents, as in the picture above.
- Scanned documents don't work, because there is no text recognition yet.
- It remembers the last two questions of a conversation, not more.

## Credits

A project by [crepzieee](https://github.com/crepzieee), built with Claude, Anthropic's AI, which wrote the code.

The workshop includes [three.js](https://github.com/mrdoob/three.js), [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) and [three-bvh-csg](https://github.com/gkjohnson/three-bvh-csg) (MIT), and [MediaPipe](https://github.com/google-ai-edge/mediapipe) with its hand model (Apache 2.0). Their licences are in `web/workshop/licenses/`. The rest is under the [MIT licence](LICENSE).
