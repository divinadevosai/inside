#!/usr/bin/env node
// inside: run a Node program and walk through it live in the browser.
//
//   inside server.js [args…]          run it, and open the live view
//   inside node --flag server.js …    the same, passing flags to node
//   inside app.py [args…]             a Python program (or: inside python3 app.py, inside python -m pkg)
//   inside view run.jsonl             open a run you saved earlier
//
// Options (before the program): --port <n> (default 7357), --no-open, --no-vars (don't record variables)
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(here, 'dist');
const args = process.argv.slice(2);
const opts = { port: 7357, open: true, vars: true };
while (args[0]?.startsWith('--')) {
  const a = args.shift();
  if (a === '--port') opts.port = Number(args.shift());
  else if (a === '--no-open') opts.open = false;
  else if (a === '--no-vars') opts.vars = false;
  else if (a === '--help' || a === '-h') usage(0);
  else { console.error(`inside: unknown option ${a}`); usage(1); }
}
if (!args.length) usage(1);
function usage(code) {
  console.log(`Walk inside your running code.

  inside server.js [args…]         run a Node program and watch it live
  inside node --flag app.js …      the same, passing flags to node
  inside app.py [args…]            a Python program (also: inside python -m pkg)
  inside view run.jsonl            open a run you saved earlier

Options: --port <n>  --no-open  --no-vars`);
  process.exit(code);
}
if (!existsSync(join(dist, 'index.html'))) {
  console.error('inside: the viewer is not built yet. Run `npm run build` in the inside folder first.');
  process.exit(1);
}

const root = process.cwd();
const viewOnly = args[0] === 'view';
const runDir = join(root, '.inside');
mkdirSync(runDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const traceFile = viewOnly ? resolve(args[1] ?? '') : join(runDir, `run-${stamp}.jsonl`);
if (viewOnly && !existsSync(traceFile)) { console.error(`inside: no such file ${args[1] ?? ''}`); process.exit(1); }
if (!viewOnly) writeFileSync(traceFile, '');

// ---------- the trace: read the file as the program appends to it ----------
const batches = []; // every batch so far, so a viewer that connects late gets the whole run
const files = new Set(); // source files the run touched, the only files the viewer may read
const clients = new Set();
let status = { state: viewOnly ? 'saved' : 'starting', command: viewOnly ? `view ${args[1]}` : args.join(' ') };
let offset = 0, partial = '';
function poll() {
  let size;
  try { size = statSync(traceFile).size; } catch { return; }
  if (size <= offset) return;
  const fd = openSync(traceFile, 'r');
  const buf = Buffer.alloc(size - offset);
  readSync(fd, buf, 0, buf.length, offset);
  closeSync(fd);
  offset = size;
  const lines = (partial + buf.toString('utf8')).split('\n');
  partial = lines.pop();
  for (const line of lines) {
    if (!line) continue;
    let batch;
    try { batch = JSON.parse(line); } catch { continue; }
    for (const e of batch) if (e.k === 'fn' && e.file) files.add(resolve(root, e.file));
    batches.push(batch);
    send('batch', batch);
  }
}
function send(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}
function setStatus(s) {
  status = { ...status, ...s };
  send('status', status);
}

// ---------- the local server: the viewer, the live stream and the source files ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.task': 'application/octet-stream', '.txt': 'text/plain' };
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/__inside/info') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ mode: 'live', root, ...status }));
  } else if (url.pathname === '/__inside/stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(`event: status\ndata: ${JSON.stringify(status)}\n\n`);
    // catch up in big chunks, then stream as it happens
    for (let i = 0; i < batches.length; i += 50) res.write(`event: batch\ndata: ${JSON.stringify(batches.slice(i, i + 50).flat())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
  } else if (url.pathname === '/__inside/source') {
    const file = resolve(root, url.searchParams.get('file') ?? '');
    // only files the run itself reported, so this can't be used to read anything else on the computer
    if (!files.has(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(readFileSync(file, 'utf8'));
  } else {
    const path = resolve(dist, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
    if (!path.startsWith(dist + sep) || !existsSync(path) || statSync(path).isDirectory()) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
    // tell the viewer it's in live mode
    res.end(path.endsWith('index.html') ? readFileSync(path, 'utf8').replace('<html lang', '<html data-live="1" lang') : readFileSync(path));
  }
});
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `inside: port ${opts.port} is busy. Try --port ${opts.port + 1}` : `inside: ${e.message}`);
  process.exit(1);
});

server.listen(opts.port, '127.0.0.1', () => {
  const link = `http://localhost:${opts.port}`;
  console.error(`\n  \x1b[38;2;60;255;180m●\x1b[0m Inside ${viewOnly ? 'is showing a saved run' : 'is watching'}: \x1b[1m${status.command}\x1b[0m`);
  console.error(`    Open \x1b[4m${link}\x1b[0m to walk through it${viewOnly ? '' : ' live'}.`);
  if (!viewOnly) console.error(`    Recording to ${traceFile.replace(root + sep, '')}  ·  Ctrl+C to stop\n`);
  if (opts.open) openBrowser(link);
  setInterval(poll, 50).unref();
  if (viewOnly) { poll(); return; }
  start();
});

function start() {
  // Python: `inside app.py`, `inside python3 app.py`, `inside python -m package`
  const py = /^python(\d(\.\d+)?)?(\.exe)?$/.test(args[0]) || /\.py$/.test(args[0]);
  // `inside node --flag app.js` passes the flags through; `inside app.js` is the same as `inside node app.js`
  const rest = args[0] === 'node' || /^python/.test(args[0]) ? args.slice(1) : args;
  const pythonExe = /^python/.test(args[0]) ? args[0] : process.env.INSIDE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const [exe, argv] = py ? [pythonExe, [join(here, 'python/inside_trace.py'), ...rest]] : [process.execPath, ['--import', pathToFileURL(join(here, 'node/register.mjs')).href, ...rest]];
  const child = spawn(exe, argv, {
    stdio: 'inherit',
    env: { ...process.env, INSIDE_TRACE_FILE: traceFile, INSIDE_ROOT: root, ...(opts.vars ? {} : { INSIDE_VARS: '0' }) },
  });
  child.on('error', (e) => {
    console.error(e.code === 'ENOENT' ? `inside: couldn't find ${exe}. ${py ? 'Install Python 3, or set INSIDE_PYTHON to its path.' : ''}` : `inside: ${e.message}`);
    setStatus({ state: 'exited', code: 1 });
  });
  setStatus({ state: 'running', pid: child.pid });
  child.on('exit', (code, signal) => {
    setTimeout(() => {
      poll();
      setStatus({ state: 'exited', code, signal });
      console.error(`\n  \x1b[38;2;60;255;180m●\x1b[0m The program ${signal ? `was stopped (${signal})` : `exited with code ${code}`}. The run is still open at http://localhost:${opts.port}. Ctrl+C to close.`);
    }, 120);
  });
  const stop = () => { if (child.exitCode === null) child.kill('SIGINT'); setTimeout(() => process.exit(0), 300); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

function openBrowser(link) {
  const cmd = process.platform === 'darwin' ? ['open', [link]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', link]] : ['xdg-open', [link]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch {}
}
