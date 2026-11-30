# Inside

**Walk inside your running code.** Every function call becomes a glass room in 3D. Requests branch out live as they hit your server, values fly down the corridors, slow code glows hot, and a crash lights up red at the exact line that threw. Rewind time with the timeline, or with a sweep of your hand in front of the webcam.

![Inside running a program: rooms appear as calls happen, then "Jump to error" flies to the red room where a TypeError was thrown, with line 19 highlighted](docs/demo.gif)

**Try it in your browser: [insideyourcode.netlify.app](https://insideyourcode.netlify.app)**, no install. Pick an example, or paste your own JavaScript.

## Try it on your own machine

```sh
git clone https://github.com/divinadevosai/inside
cd inside
npm install          # also builds the viewer
npm run example      # a small shop server, watched live
```

Open the link it prints, then open http://localhost:3000/ in another tab and click around. One page is slow, one has a bug: find them from the inside.

Needs **Node 20.6 or newer** (22.13+ for TypeScript; Python 3.10+ for Python programs) and a browser with WebGL (any recent Chrome, Edge, Firefox or Safari).

## What you're looking at

- **Rooms are calls.** Deeper calls sit further away. Grab a room (click, or pinch) to see its arguments, its return value or error, and its variables at that exact moment.
- **Values move.** Blue particles carry arguments in, green ones carry return values back, red ones burst out of the call that threw.
- **Heat is time.** A call's own time (not counting the calls it made) sets its colour and height, so the slow part of a request stands out.
- **Big runs fold up.** Many calls to the same function from one place become a single wide room (`dailySales ×400`), heated by their total time so a costly loop still stands out. Huge runs are drawn top-down until a budget of rooms is spent; deeper parts close up with a count (`+412`). Double-click a room (or grab it twice) to open it. **Jump to error** and the breadcrumbs open whatever's in the way.
- **Time is yours.** Play, pause, step, scrub, jump to the first error, or jump to when any call started or finished. The line that ran lights up in the code.
- **Hands, if you like.** Point to aim, pinch to grab a room, move an open hand left or right to scrub through time, make a fist to play or pause. Tracking runs on your computer with MediaPipe; the picture never leaves it.

## Watch your own Node app

From the inside folder, link the command once:

```sh
npm link
```

Then, in your own project:

```sh
inside server.js                  # run it and watch it live
inside node --flag server.js      # pass flags through to node
inside view .inside/run-….jsonl   # open a run you saved earlier
```

Open the link it prints, then use your app. Every request builds its own branch of rooms as it happens. **● Live** keeps you at the newest moment (scrub back and it stops following), and **Clear** forgets what's happened so far, so you can press one button in your app and see only that.

- Your project's own files are instrumented as Node loads them (CommonJS and ES modules); `node_modules` is left alone.
- **React and path aliases:** `.tsx` and `.jsx` files are compiled with esbuild using your `tsconfig.json` JSX settings (React 17+'s automatic runtime by default, or classic `"jsx": "react"` with your own factory), and `"paths"` aliases like `@/components/Card` resolve as TypeScript would. Lines stay exact through esbuild's source map.
- **TypeScript works directly:** `inside server.ts`. Types are stripped with Node's built-in stripper, which keeps every line where it was, so errors point at the right line of your `.ts` file and the viewer shows your real source. `import './db.js'` finds `db.ts`, as TypeScript projects expect. Needs Node 22.13 or newer.
- Async code is followed properly with `AsyncLocalStorage`: two requests running at the same time each keep their own calls.
- Hot loops can't bury the run or take your app down: each call keeps its first 50 variable changes (then a count), each function its first 5,000 calls. Recording errors never reach your program.
- Recording adds overhead, so this is a debugging tool, not something to leave on in production.
- Every run is saved to `.inside/` as a JSON-lines file you can open again later with `inside view`.
- The viewer and your source files are served on `localhost` only, and only files the run actually used can be read.

There's also a **browser playground** ([insideyourcode.netlify.app](https://insideyourcode.netlify.app), or `npm run dev`): paste a self-contained JavaScript program and walk through it, no install needed. **Share** puts the program in the link.

## Watch a Python program

```sh
inside app.py [args]           # or: inside python3 app.py, inside python -m mypackage
```

The same 3D view, timeline, grouping and Jump to error, for Python 3.10 and newer (tested on 3.10 to 3.13). A small tracer (`python/inside_trace.py`, standard library only) runs your program with `sys.settrace` and sends the same events the JavaScript side does.

- Only your project's files are traced (not the standard library, `site-packages` or virtualenvs).
- Calls, arguments (including `self`), return values, exceptions at the exact line they were raised, variables as they're rebound, and `print()` output in the room it came from.
- Generators and `async` functions count as one call each, however often they pause. Tasks run by the event loop are filed under the function that started the loop.
- The same limits as Node: 50 variable changes per call, 5,000 calls per function. A crash still exits with Python's usual traceback (minus Inside's own frames).
- Set `INSIDE_PYTHON` to use a particular interpreter, e.g. a virtualenv's `python`.

### Other languages

The viewer doesn't know what language it's looking at. It reads a simple stream of events (`call`, `ret`, `err`, `leave`, `set`, `log`, `fn`, described at the top of `src/runtime.js`). The Python tracer is about 350 lines; anything else that writes those events (Go, Ruby, an OpenTelemetry bridge) can be walked through the same way.

## Develop

```sh
npm install
npm run dev     # http://localhost:8000, rebuilt on every change
npm run build   # a static site in dist/, host it anywhere
npm test        # the instrumenter, the trace model and the gestures
```

The first build downloads MediaPipe's hand model (about 8 MB) into `.cache/`.

## How it works

1. **`src/instrument.js`** parses the program with acorn and rewrites it with magic-string, so every function reports when it's entered and left, what it returns or throws, and every variable it changes (with the line). The program still behaves exactly as before; the tests check that.
2. **`src/run.js`** (browser) or **`node/register.mjs`** + **`bin/inside.mjs`** (Node, live) runs the rewritten program in a Web Worker with the tracer from **`src/runtime.js`**, and kills it after 4 seconds or 40,000 steps, so an endless loop can't hang the page.
3. **`src/model.js`** turns the flat list of events into a tree of calls and works out each call's own time (for the heat). `buildView` then decides what's drawn (grouping repeated calls, opening rooms breadth-first within a budget, always opening what you asked for), and `layout` places it in 3D.
4. **`src/scene.js`** draws it with three.js: instanced glass rooms, neon edges, corridors that draw themselves in, particles and bloom.
5. **`src/gestures.js`** and **`src/hand.js`** turn webcam hand landmarks into grab, scrub and play/pause. The smoothing and hand-shape reading come from [Glide](https://github.com/divinadevosai/glide).

## Limits of this first version

- In the browser playground: plain JavaScript that runs on its own (no `import`, no DOM, no network). For real projects use the `inside` command.
- TypeScript: `tsconfig` `extends` from a package (`"extends": "@tsconfig/node20"`) isn't followed yet; relative `extends` is. Front-end code that runs in the browser (React apps in Vite and so on) needs a build plugin that doesn't exist yet: Node-side React (server rendering, scripts) works.
- Python: threads are traced, but calls in different threads aren't told apart in the layout.
- Generator functions run but aren't drawn as rooms.
- A function's calls after its first 5,000 aren't recorded (they still run), and an opened group draws its first 400 calls.
- Calls that overlap in time (async) are laid out as a tree by who called whom, not by when they ran.

## Licence

MIT, see [LICENSE](LICENSE). © 2026 Sweeney Creative. Includes three.js (MIT), acorn (MIT), magic-string (MIT) and Google MediaPipe Tasks Vision with its hand landmark model (Apache 2.0). Fonts: Instrument Sans and JetBrains Mono (SIL Open Font License, see `public/fonts/LICENSE.txt`).
