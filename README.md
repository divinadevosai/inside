# Inside

**Walk inside your running code.** Run a JavaScript program and it becomes a place: every function call is a glass room, corridors lead to the calls it made, values fly down the corridors, and slow calls glow hot. Rewind and fast-forward time with the timeline, or with a sweep of your hand in front of the webcam.

- **Rooms are calls.** Deeper calls sit further away. Grab a room to see its arguments, its return value or error, and its variables at that exact moment.
- **Values move.** Blue particles carry arguments in, green ones carry return values back, red ones burst out of the call that threw.
- **Time is yours.** Play, pause, step, scrub, jump to the first error, or jump to when a call started or finished. The line of code that ran lights up in the editor.
- **Hands, if you like.** Point to aim, pinch to grab a room, move an open hand left or right to scrub through time, make a fist to play or pause. Tracking runs on your computer with MediaPipe; the picture never leaves it.
- **Private.** Your code runs in a Web Worker on your machine and is never sent anywhere. The hand model is served with the app.
- **Shareable.** "Share" puts the program in the link, so anyone who opens it can walk through the same run.

## Run it

```sh
npm install
npm run dev     # http://localhost:8000, rebuilt on every change
npm run build   # a static site in dist/, host it anywhere
npm test        # the instrumenter, the trace model and the gestures
```

The first build downloads MediaPipe's hand model (about 8 MB) into `.cache/`.

## How it works

1. **`src/instrument.js`** parses the program with acorn and rewrites it with magic-string, so every function reports when it's entered and left, what it returns or throws, and every variable it changes (with the line). The program still behaves exactly as before; the tests check that.
2. **`src/run.js`** runs the rewritten program in a Web Worker with the tracer from **`src/runtime.js`**, and kills it after 4 seconds or 40,000 steps, so an endless loop can't hang the page.
3. **`src/model.js`** turns the flat list of events into a tree of calls, works out each call's own time (for the heat), and lays the tree out in 3D.
4. **`src/scene.js`** draws it with three.js: instanced glass rooms, neon edges, corridors that draw themselves in, particles and bloom.
5. **`src/gestures.js`** and **`src/hand.js`** turn webcam hand landmarks into grab, scrub and play/pause. The smoothing and hand-shape reading come from [Glide](https://github.com/divinadevosai/glide).

## Limits of this first version

- Plain JavaScript that runs on its own: no `import`, no DOM, no network.
- Async code runs, but calls that overlap in time are drawn as if they were nested.
- Generator functions run but aren't drawn as rooms.
- Big runs show the first 1,500 calls.

## Licences

Code © 2026 Sweeney Creative. Includes three.js (MIT), acorn (MIT), magic-string (MIT) and Google MediaPipe Tasks Vision with its hand landmark model (Apache 2.0). Fonts: Instrument Sans and JetBrains Mono (SIL Open Font License, see `public/fonts/LICENSE.txt`).
