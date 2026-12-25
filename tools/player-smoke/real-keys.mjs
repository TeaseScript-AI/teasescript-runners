// Keys as a keyboard gives them: to a window on a screen of its own (Xvfb), through the X server. A key sent through
// Playwright's page reaches the page whatever has the focus; one from here goes to the browser first, so it also leaves
// the page for the browser's own bar and comes back, as a player's Tab does (#8635). It needs Xvfb, python3 and libXtst.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";

/** What X calls the named keys that Playwright, whose names `press` takes, calls otherwise. */
const X_NAMES = {
  Enter: "Return",
  Space: "space",
  Backspace: "BackSpace",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
  PageUp: "Prior",
  PageDown: "Next",
  Shift: "Shift_L",
  Control: "Control_L",
  Alt: "Alt_L",
  Meta: "Super_L",
};

const PRESS = `
import ctypes, sys
x = ctypes.CDLL("libX11.so.6")
t = ctypes.CDLL("libXtst.so.6")
x.XOpenDisplay.restype = ctypes.c_void_p
x.XStringToKeysym.restype = ctypes.c_ulong
x.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
x.XkbKeycodeToKeysym.restype = ctypes.c_ulong
x.XkbKeycodeToKeysym.argtypes = [ctypes.c_void_p, ctypes.c_ubyte, ctypes.c_uint, ctypes.c_uint]
t.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
x.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
display = x.XOpenDisplay(None)
if not display:
    sys.exit("no screen")
# Firefox and WebKit take the keys of the window under the pointer, which starts in the screen's middle, beside a window
# of a phone's size: along to the first corner of a window then, which is the browser's own bar and not the page.
x.XDefaultRootWindow.restype = ctypes.c_ulong
d, under = ctypes.c_void_p(display), ctypes.c_ulong()
rest = [ctypes.byref(ctypes.c_int()) for _ in range(5)]
for at in range(0, 200, 4):
    x.XQueryPointer(d, ctypes.c_ulong(x.XDefaultRootWindow(d)), ctypes.byref(ctypes.c_ulong()), ctypes.byref(under), *rest)
    if under.value != 0:
        break
    t.XTestFakeMotionEvent(d, -1, at, at, ctypes.c_ulong(0))
    x.XSync(d, 0)
else:
    sys.exit("no window on the screen takes the keys")
codes = []
for name in sys.argv[1:]:
    # X knows a character by its code, and gives some key for a name it does not know.
    sym = ord(name) if len(name) == 1 else x.XStringToKeysym(name.encode())
    code = x.XKeysymToKeycode(display, sym)
    if sym == 0 or x.XkbKeycodeToKeysym(display, code, 0, 0) != sym:
        sys.exit("no key gives '" + name + "' by itself: a shifted character is Shift+ its key, such as Shift+a or Shift+/")
    codes.append(code)
for code in codes:
    t.XTestFakeKeyEvent(display, code, 1, 0)
for code in reversed(codes):
    t.XTestFakeKeyEvent(display, code, 0, 0)
x.XSync(display, 0)
`;

/** A screen of its own: `env` opens a browser on it, `press("Shift+Tab")` holds these keys down in turn, `close()` ends it. */
export async function openScreen() {
  const server = spawn(
    "Xvfb",
    ["-displayfd", "1", "-screen", "0", "1600x1200x24", "-nolisten", "tcp"],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const failed = once(server, "error").then(([error]) => {
    throw new Error(`no screen for real keys: ${error.message}`);
  });
  const [display] = await Promise.race([once(server.stdout, "data"), failed]);
  failed.catch(() => {});
  const env = { ...process.env, DISPLAY: `:${String(display).trim()}` };
  return {
    env,
    press(keys) {
      const names = keys.split("+").map((key) => X_NAMES[key] ?? key);
      const { status, stderr } = spawnSync("python3", ["-c", PRESS, ...names], {
        env,
        encoding: "utf8",
      });
      if (status !== 0) throw new Error(`keys("${keys}"): ${stderr.trim().split("\n").at(-1)}`);
    },
    close: () => void server.kill(),
  };
}
