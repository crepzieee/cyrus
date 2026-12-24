"""Opens the assistant in its own window. Closing the window stops everything it started.

Double-click the desktop icon, or run: pythonw app.pyw
"""
import faulthandler
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
os.chdir(HERE)
sys.path.insert(0, str(HERE))
if sys.stdout is None or sys.stderr is None:  # started without a console: keep messages in a file
    LOG = HERE / "cyrus.log"
    # Kept between starts, so a problem can still be looked up after reopening. Emptied once it gets long.
    sys.stdout = sys.stderr = open(LOG, "a" if LOG.exists() and LOG.stat().st_size < 200_000 else "w", encoding="utf-8", buffering=1)
faulthandler.enable()  # records where it was if a part written in C crashes

PORT = 8765
PROFILE = HERE / ".window"
UPDATE = HERE / "update"
WINDOWS = os.name == "nt"


def note(message):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), os.getpid(), message)


def window_open():
    """True while the window's browser is running. It keeps this file locked for as long as it lives."""
    if not WINDOWS:
        return False
    try:
        open(PROFILE / "lockfile", "r+b").close()
        return True
    except PermissionError:
        return True
    except OSError:
        return False


def running():
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", PORT)) == 0


def update():
    """Puts a waiting update in place. Updates wait in the update folder, so files never change under an open window."""
    if not (UPDATE / "READY").is_file():  # written last, so a half-copied update is never used
        return
    for _ in range(20):  # when it was closed a moment ago, the old one needs a little time to finish
        if not running():
            break
        if window_open():
            return
        time.sleep(0.5)
    else:
        return
    for new in [p for p in UPDATE.rglob("*") if p.is_file() and p.name != "READY"]:
        place = HERE / new.relative_to(UPDATE)
        place.parent.mkdir(parents=True, exist_ok=True)
        os.replace(new, place)
    shutil.rmtree(UPDATE, ignore_errors=True)
    note("Updated.")


if __name__ == "__main__":
    try:
        update()
    except OSError:
        traceback.print_exc()  # what is left is tried again next time

import llm  # noqa: E402
import server  # noqa: E402
import settings  # noqa: E402

BROWSERS = [  # any of these can show a page as a plain window
    r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe", r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe",
    r"%ProgramFiles%\Google\Chrome\Application\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]


def tell(message):
    note(message)
    if WINDOWS:
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, message, settings.NAME, 0x40)


def show_open_window():
    """Brings a window that is already open to the front."""
    if WINDOWS:
        import ctypes
        user32 = ctypes.windll.user32
        user32.FindWindowW.restype = ctypes.c_void_p
        window = ctypes.c_void_p(user32.FindWindowW("Chrome_WidgetWin_1", settings.NAME))
        if window:
            if user32.IsIconic(window):
                user32.ShowWindow(window, 9)  # restore
            user32.SetForegroundWindow(window)
            return True
    return False


def start_server():
    """Returns the running app, or nothing if a window is already open."""
    for _ in range(40):  # when it was closed a moment ago, the old one needs a little time to finish
        try:
            return server.make_server(PORT, HERE / "memory.db")
        except OSError:
            if show_open_window():
                time.sleep(1)  # it may be just about to close, so look again before relying on it
                if show_open_window() and app_answers():
                    return None
            time.sleep(0.5)
    raise RuntimeError(f"Something else on this computer is using port {PORT}.")


def answers(address):
    try:
        urllib.request.urlopen(address, timeout=3).close()
        return True
    except OSError:
        return False


def ollama_answers():
    return answers(llm.URL + "/api/version")


def app_answers():
    return answers(f"http://127.0.0.1:{PORT}/api/status")


def start_ollama():
    """Starts Ollama if it isn't running. It uses little memory until a model is loaded."""
    if ollama_answers():
        return
    programs = [Path(os.path.expandvars(r"%LOCALAPPDATA%\Programs\Ollama\ollama.exe")), Path("/usr/local/bin/ollama"),
                Path("/Applications/Ollama.app/Contents/Resources/ollama")]
    program = next((p for p in programs if p.is_file()), None)
    if program:
        subprocess.Popen([program, "serve"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, creationflags=0x08000000 if WINDOWS else 0)  # no console window


def warm_up(model):
    """Loads the model while the window opens, so the first answer doesn't wait for it."""
    for _ in range(20):
        if ollama_answers():
            return llm.load(model)
        time.sleep(1)


def main():
    web = start_server()
    if not web:
        return note("Already open, so its window was brought to the front.")
    note("Started.")
    try:
        browser = next((b for b in map(os.path.expandvars, BROWSERS) if os.path.isfile(b)), None)
        if not browser:
            return tell("This needs Microsoft Edge or Google Chrome to show its window.")
        threading.Thread(target=web.serve_forever, daemon=True).start()
        start_ollama()
        threading.Thread(target=warm_up, args=(web.settings.current["model"],), daemon=True).start()
        # Its own profile keeps this window apart from normal browsing, so it ends when the window closes.
        done = subprocess.run([browser, f"--app=http://127.0.0.1:{PORT}/", f"--user-data-dir={PROFILE}",
                               "--window-size=1280,820", "--no-first-run", "--no-default-browser-check", "--disable-sync",
                               "--disable-extensions", "--disable-background-mode",
                               "--autoplay-policy=no-user-gesture-required"])
        note(f"The browser returned {done.returncode}.")
        # The browser sometimes hands the window to another copy of itself and returns at once.
        # Stopping then would leave a window with nothing behind it.
        gone = 0
        while gone < 3:
            if window_open():
                if gone == 0 and done:
                    note("Its window is still open, so the app keeps running.")
                    done = None
                gone = 0
            else:
                gone += 1
            time.sleep(0.4)
    finally:
        web.shutdown()
        web.server_close()  # lets the next start use the port straight away
        note("Closed.")
        time.sleep(2)
        if not app_answers():  # unless it was reopened already, give the memory back
            llm.unload(web.settings.current["model"])
            llm.unload(llm.EMBED_MODEL)


if __name__ == "__main__":
    try:
        main()
    except Exception as problem:
        traceback.print_exc()
        tell(f"{settings.NAME} couldn't start. {problem}\n\nThe details are in {HERE / 'cyrus.log'}")
