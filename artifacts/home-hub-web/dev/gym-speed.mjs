// Dev only: how fast the gym screen (/kiosk on a "workout" screen) is on a slow device, on a PRODUCTION build.
// It serves a build, answers the gym's routes with dev/kiosk-fake-gym.js, and drives its own headless Chrome over the
// DevTools protocol with the CPU slowed down. Nothing reaches a server, a speaker or the internet. Its numbers are a
// slowed-down Mac's, not a tablet's: compare two builds with it, don't read them as the tablet's own.
//   Build:  PORT=5187 BASE_PATH=/ NODE_ENV=production npx vite build --config vite.config.ts --outDir /tmp/gym-build
//   Run:    node dev/gym-speed.mjs /tmp/gym-build [cpu=6] [mode=bests] [idle=60] [runs=3] [first=0] [gpu=0] [css=file] [shot=file.png]
//     cpu    how many times slower the page's thread runs · mode  window.__gymFake · idle  seconds watched untouched
//     first  1: the screen's role isn't remembered yet (a tablet's very first opening) · light  1: forces daytime
//     gpu    1: this Mac's graphics chip; 0 (default): drawn in software, nearer a weak chip, so blur costs something
//     profile 1: also lists the functions the load spent longest in (build with --minify false for their names)
//     memory 1: instead of speed, what the page's memory is (Chrome's own memory report, page + drawing process) with a
//            photo background and album covers: Workout, Music, and after an hour's worth of timers run 30x faster
//            photo=2400x1600 (the biggest Settings saves; 0 = a gradient)
//     fake   another kiosk-fake-gym.js, to compare two branches on the same data
//     css    a stylesheet added to the page, to try a look out ("what if nothing were frosted")
// It prints one JSON object. Port 5188 (GYM_SPEED_PORT) serves the page; Chrome: CHROME=/path/to/chrome.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const [dir, ...rest] = process.argv.slice(2);
if (!dir) { console.error("node dev/gym-speed.mjs <build folder> [cpu=6] [mode=bests] [idle=60] [runs=3]"); process.exit(1); }
const opt = { cpu: "6", mode: "bests", idle: "60", runs: "3", first: "0", gpu: "0", light: "1", profile: "0", memory: "0", photo: "2400x1600", css: "", shot: "", fake: "", ...Object.fromEntries(rest.map(arg => arg.split("="))) };
const PORT = Number(process.env.GYM_SPEED_PORT || 5188);
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const round = (n, d = 0) => Math.round(n * 10 ** d) / 10 ** d;
const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

const pictures = { photo: null, cover: null };
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const name = new URL(req.url, "http://x").pathname;
  const picture = name === "/api/kiosk/gym/photo" ? pictures.photo : name.startsWith("/fake-cover/") ? pictures.cover : null;
  if (picture) { res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" }).end(picture); return; }
  if (name.startsWith("/api/")) { res.writeHead(404).end("{}"); return; }
  let file = path.join(dir, path.normalize(name));
  if (!file.startsWith(path.resolve(dir)) && !file.startsWith(dir)) { res.writeHead(404).end(); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (path.extname(name)) { res.writeHead(404).end(); return; }
    file = path.join(dir, "index.html");
  }
  // As production serves them (api-server app.ts): hashed files for a year, the page itself checked each time.
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Cache-Control": name.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" });
  fs.createReadStream(file).pipe(res);
}).listen(PORT);

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "gym-speed-"));
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
  "--disable-extensions", "--disable-background-networking", "--mute-audio", "--window-size=962,601", "--force-device-scale-factor=1.33",
  ...(opt.gpu === "1" ? [] : ["--disable-gpu"]), "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const finish = code => { chrome.kill(); server.close(); setTimeout(() => { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); process.exit(code); }, 800); };
process.on("SIGINT", () => finish(1));
const port = await new Promise((resolve, reject) => {
  let text = "";
  chrome.stderr.on("data", data => { text += data; const m = /ws:\/\/[^:]+:(\d+)\//.exec(text); if (m) resolve(m[1]); });
  chrome.on("exit", () => reject(new Error("Chrome closed")));
});

/** CPU seconds Chrome's drawing process has used: where blur is paid for when nothing else draws it. */
async function drawingCpu() {
  browser ??= await connect((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
  const { processInfo } = await browser.send("SystemInfo.getProcessInfo");
  return processInfo.filter(p => p.type === "GPU").reduce((sum, p) => sum + p.cpuTime, 0);
}
let browser = null;

/** A DevTools connection to one page. */
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise(resolve => ws.addEventListener("open", resolve, { once: true }));
  let next = 0; const waiting = new Map(); const listeners = new Map();
  ws.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) { const w = waiting.get(message.id); waiting.delete(message.id); message.error ? w.reject(new Error(message.error.message)) : w.resolve(message.result); }
    else for (const listener of listeners.get(message.method) ?? []) listener(message.params);
  });
  return {
    send: (method, params = {}) => new Promise((resolve, reject) => { const id = ++next; waiting.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); }),
    on: (method, listener) => listeners.set(method, [...(listeners.get(method) ?? []), listener]),
    close: () => ws.close(),
  };
}

// Runs in the page before its own scripts: the fakes, a server's delay, and counters.
const fake = fs.readFileSync(opt.fake || new URL("./kiosk-fake-gym.js", import.meta.url), "utf8");
const setup = `
  ${opt.memory === "1" ? `
  if (${opt.photo !== "0"}) window.__gymFakeBackground = "photo";
  const speed = Number(sessionStorage.getItem("gym-speed-hurry") || 1); const every = window.setInterval.bind(window);
  window.setInterval = (fn, ms, ...more) => every(fn, ms >= 1000 ? ms / speed : ms, ...more);` : ""}
  ${opt.first === "1" ? "" : `try { localStorage.setItem("homehub:kiosk-role", "workout"); } catch {}`}
  window.__gymFake = ${JSON.stringify(opt.mode)}; window.__gymFakePin = false;
  ${opt.light === "1" ? `window.__gymFakeTheme = "light";` : `window.__gymFakeTheme = "dark";`}
  Math.random = () => 0.99; // no cartoon visitor by chance
  const P = window.__perf = { commits: 0, rendered: 0, long: [], events: [], requests: [], usable: null, names: {} };
  // React tells this hook about every commit (production builds too). Components that ran carry flag 1.
  const nameOf = f => typeof f.type === "function" ? f.type.name || "?" : f.type && f.type.type ? "memo:" + (f.type.type.name || "?") : null;
  const walk = (fiber, before) => {
    for (; fiber; fiber = fiber.sibling) {
      const old = fiber.alternate;
      if ((fiber.tag === 0 || fiber.tag === 11 || fiber.tag === 14 || fiber.tag === 15) && (fiber.flags & 1) && fiber !== before) {
        P.rendered++; const name = nameOf(fiber) ?? "?"; P.names[name] = (P.names[name] || 0) + 1;
      }
      if (!old || fiber.child !== old.child) walk(fiber.child, old && old.child);
    }
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, renderers: new Map(), inject: () => 1, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    onCommitFiberRoot(_, root) { P.commits++; if (P.counting) walk(root.current.child, null); } };
  new PerformanceObserver(list => { for (const e of list.getEntries()) P.long.push([e.startTime, e.duration]); }).observe({ type: "longtask", buffered: true });
  new PerformanceObserver(list => { for (const e of list.getEntries()) P.events.push([e.name, e.startTime, e.duration, e.processingStart - e.startTime, e.processingEnd - e.processingStart]); }).observe({ type: "event", durationThreshold: 16, buffered: true });
  // Every type size the cards were laid out at before they settled, with when (the old value as each changes).
  P.tries = [];
  new MutationObserver(list => { for (const m of list) if (m.target.dataset?.testid === "gym-cards") P.tries.push([Math.round(performance.now()), m.attributeName.slice(5), m.oldValue]); })
    .observe(document, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["data-step", "data-fit"] });
  const seen = () => { const c = document.querySelector("[data-testid=gym-cards]"); return c && c.dataset.fit !== "measuring" && c.querySelector("section"); };
  const look = () => { if (seen()) { P.usable = performance.now(); return; } requestAnimationFrame(look); };
  requestAnimationFrame(look);
  ${fake}
  // About what the gym's Wi-Fi and the server take.
  const quick = window.fetch;
  window.fetch = async (...args) => { const url = String(args[0]?.url ?? args[0]); if (url.includes("/api/")) { P.requests.push([performance.now(), url.split("?")[0]]); await new Promise(r => setTimeout(r, 80)); } const answer = await quick(...args);
    if (!${opt.memory === "1"} || !url.includes("/gym/music") || !answer.ok) return answer;
    // Every album its own cover, 300 px as Spotify's are (each a new address, so none shares another's memory).
    const body = JSON.parse(await answer.text(), (key, value) => key === "imageUrl" && value === null ? "" : value);
    const fill = o => { if (o && typeof o === "object") { if ("imageUrl" in o) o.imageUrl = "/fake-cover/" + encodeURIComponent(o.id || o.title || "x"); Object.values(o).forEach(fill); } };
    fill(body); return new Response(JSON.stringify(body), { status: answer.status, headers: { "Content-Type": "application/json" } }); };
  document.addEventListener("DOMContentLoaded", () => { const css = ${JSON.stringify(opt.css ? fs.readFileSync(opt.css, "utf8") : "")}; if (css) { const s = document.createElement("style"); s.textContent = css; document.head.append(s); } });
`;

const metricsOf = async page => Object.fromEntries((await page.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
const evaluate = async (page, expression) => {
  const { result, exceptionDetails } = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
};

async function open(cached) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const page = await connect(target.webSocketDebuggerUrl);
  const files = new Map(); const problems = [];
  page.on("Runtime.exceptionThrown", ({ exceptionDetails: e }) => problems.push(e.exception?.description?.slice(0, 200) ?? e.text));
  page.on("Network.responseReceived", ({ requestId, response }) => files.set(requestId, { url: response.url, at: 0, size: 0 }));
  page.on("Network.dataReceived", ({ requestId, dataLength }) => { const f = files.get(requestId); if (f) f.size += dataLength; });
  for (const domain of ["Page", "Runtime", "Network", "Performance", "DOM"]) await page.send(`${domain}.enable`);
  await page.send("Network.setBypassServiceWorker", { bypass: true });
  // The Google font is left out: it depends on the internet of the day.
  await page.send("Network.setBlockedURLs", { urls: ["*fonts.googleapis.com*", "*fonts.gstatic.com*"] });
  if (!cached) await page.send("Network.clearBrowserCache");
  await page.send("Network.emulateNetworkConditions", { offline: false, latency: 40, downloadThroughput: 10e6 / 8, uploadThroughput: 5e6 / 8 });
  await page.send("Emulation.setDeviceMetricsOverride", { width: 962, height: 601, deviceScaleFactor: 1.33, mobile: true });
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await page.send("Emulation.setCPUThrottlingRate", { rate: Number(opt.cpu) });
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: setup });
  if (opt.profile === "1") { await page.send("Profiler.enable"); await page.send("Profiler.start"); }
  await page.send("Page.navigate", { url: `http://localhost:${PORT}/kiosk` });
  for (let i = 0; i < 600; i++) { await sleep(100); if (await evaluate(page, "window.__perf?.usable ?? null")) break; if (i === 599) throw new Error(`the gym screen never got usable: ${problems.join(" | ") || "no errors"} · ${await evaluate(page, "document.body.innerText.slice(0, 200)")}`); }
  return { page, files, target };
}
async function shut({ page, target }) { page.close(); await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`); await sleep(300); }

async function load(cached) {
  const opened = await open(cached);
  const { page, files } = opened;
  const usable = await evaluate(page, "window.__perf.usable");
  const at = await metricsOf(page);
  await sleep(4000);
  const settled = await metricsOf(page);
  const js = [...files.values()].filter(f => /\.js(\?|$)/.test(f.url));
  const long = await evaluate(page, "window.__perf.long");
  return { opened, result: {
    usableMs: round(usable), scriptMs: round(at.ScriptDuration * 1000), layoutMs: round((at.LayoutDuration + at.RecalcStyleDuration) * 1000), busyMs: round(at.TaskDuration * 1000),
    busyAfter4sMs: round(settled.TaskDuration * 1000), longTasks: long.length, longestMs: round(Math.max(0, ...long.map(l => l[1]))), commits: await evaluate(page, "window.__perf.commits"),
    jsKB: round(js.reduce((sum, f) => sum + f.size, 0) / 1024), jsFiles: js.length, biggest: js.sort((a, b) => b.size - a.size).slice(0, 5).map(f => `${f.url.split("/").pop()} ${round(f.size / 1024)}`),
  } };
}

/** Taps an element and waits for `until`; the tap's own time is what the browser says from the touch to the next frame drawn. */
async function tap(page, name, find, until) {
  const spot = await evaluate(page, `(() => { const e = ${find}; if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  if (!spot) return { name, missing: true };
  await evaluate(page, `(() => { const p = window.__perf; p.events.length = 0; p.long.length = 0; p.done = null; const from = p.tapAt = performance.now();
    const until = () => ${until}; const look = () => { if (until()) { p.done = performance.now() - p.down; return; } if (performance.now() - from < 2400) requestAnimationFrame(look); };
    window.addEventListener("pointerdown", () => { p.down = performance.now(); requestAnimationFrame(look); }, { once: true, capture: true }); })()`);
  await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: spot[0], y: spot[1] }] });
  await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(2500);
  const got = await evaluate(page, "({ events: __perf.events, long: __perf.long, done: __perf.done })");
  const longest = got.events.reduce((best, e) => (e[2] > (best?.[2] ?? 0) ? e : best), null);
  return { name, nextPaintMs: longest ? longest[2] : 16, handlerMs: longest ? round(longest[4]) : 0, shownMs: got.done === null ? null : round(got.done), longTaskMs: round(got.long.reduce((s, l) => s + l[1], 0)) };
}
const byLabel = text => `[...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent || "").startsWith(${JSON.stringify(text)}) && b.offsetParent)`;
const PAD = `document.querySelector("[data-testid=gym-number-pad]")`;

async function taps(page) {
  const out = [];
  const set = `document.querySelector("[data-testid=gym-kid-workout] [role=group] button:not([disabled])")`;
  await evaluate(page, `window.__firstSet = ${set}?.getAttribute("aria-label")`);
  out.push(await tap(page, "kid's set", set, `(${set})?.getAttribute("aria-label") !== window.__firstSet`));
  out.push(await tap(page, "open number pad", `document.querySelector("[data-testid=gym-kid-workout] [data-testid=gym-score-chip]")`, `!!${PAD}`));
  out.push(await tap(page, "a number", `[...(${PAD}?.querySelectorAll("button") ?? [])].find(b => b.textContent.trim() === "5")`, `${PAD}?.querySelector("[data-testid=gym-number-pad-display]").textContent.includes("5")`));
  out.push(await tap(page, "close number pad", `${PAD}?.querySelector("[aria-label=Close]")`, `!${PAD}`));
  out.push(await tap(page, "open Music", byLabel("Music"), `document.body.innerText.includes("Gym bangers")`));
  out.push(await tap(page, "back to Workout", byLabel("Workout"), `(c => c && c.dataset.fit !== "measuring")(document.querySelector("[data-testid=gym-cards]"))`));
  // The parents' one part at a time (KioskGymSections.tsx); "missing" on a build without it.
  const part = `document.querySelector("[data-testid=gym-section-check]")`;
  await evaluate(page, `window.__part = ${part}?.getAttribute("aria-label")`);
  out.push(await tap(page, "a part's check", part, `${part}?.getAttribute("aria-label") !== window.__part`));
  const done = `[...document.querySelectorAll("[data-testid=gym-workout] button")].find(b => /^(Mark|Confirm) .* done$/.test(b.getAttribute("aria-label") || ""))`;
  out.push(await tap(page, "Done", done, `/^Confirm/.test((${done})?.getAttribute("aria-label") || "")`));
  out.push(await tap(page, "Sure?", done, `!!document.querySelector('button[aria-label^="Undo:"]')`));
  return out;
}

/** Untouched for a while: work done, screens drawn again, requests, and what never stops moving. */
async function idle(page, seconds) {
  await evaluate(page, "Object.assign(__perf, { commits: 0, rendered: 0, names: {}, counting: true }), __perf.long.length = 0, __perf.requests.length = 0, 0");
  const before = await metricsOf(page);
  await sleep(seconds * 1000);
  const after = await metricsOf(page);
  const p = await evaluate(page, "({ commits: __perf.commits, rendered: __perf.rendered, names: Object.entries(__perf.names).sort((a, b) => b[1] - a[1]).slice(0, 8), long: __perf.long, requests: __perf.requests.map(r => r[1]) })");
  const per = 60 / seconds; const counts = {};
  for (const url of p.requests) counts[url] = (counts[url] || 0) + 1;
  return { busyMsPerMin: round((after.TaskDuration - before.TaskDuration) * 1000 * per), scriptMsPerMin: round((after.ScriptDuration - before.ScriptDuration) * 1000 * per), layoutsPerMin: round((after.LayoutCount - before.LayoutCount) * per),
    commitsPerMin: round(p.commits * per), componentsPerMin: round(p.rendered * per), top: p.names, longTasks: p.long.length, longestMs: round(Math.max(0, ...p.long.map(l => l[1]))), requests: counts };
}

async function look(page) {
  await page.send("HeapProfiler.collectGarbage");
  const m = await metricsOf(page);
  const layers = await new Promise(resolve => { page.on("LayerTree.layerTreeDidChange", ({ layers: list }) => { if (list) resolve(list.length); }); void page.send("LayerTree.enable"); setTimeout(() => resolve(null), 3000); });
  await page.send("LayerTree.disable");
  const drawn = await evaluate(page, `(() => { let blurred = 0, area = 0, shadows = 0, moving = document.getAnimations().filter(a => a.playState === "running" && a.effect?.getTiming().iterations === Infinity).length;
    for (const e of document.querySelectorAll("body *")) { const s = getComputedStyle(e); const f = s.backdropFilter; const r = e.getBoundingClientRect();
      if (f && f !== "none" && r.width) { blurred++; area += r.width * r.height; } if (s.boxShadow !== "none" && /[1-9]\\d*px/.test(s.boxShadow.replace(/rgba?\\([^)]*\\)/g, "")) && r.width) shadows++; }
    const cards = document.querySelector("[data-testid=gym-cards]");
    return { elements: document.querySelectorAll("body *").length, unseenCopies: cards ? [...cards.children].slice(0, -1).reduce((n, c) => n + 1 + c.querySelectorAll("*").length, 0) : 0, blurred, blurScreens: Math.round(area / innerWidth / innerHeight * 100) / 100, shadows, endlessAnimations: moving }; })()`);
  // Frames a second while the whole screen changes (a pad opening, a tab changing): what each full frame of this look costs to draw.
  const drawing = await drawingCpu();
  const fps = await evaluate(page, `new Promise(resolve => { const d = document.createElement("div"); d.style.cssText = "position:fixed;inset:-80px;background:#f002;z-index:9999;will-change:transform"; document.body.append(d);
    let n = 0; const from = performance.now(); const step = t => { n++; d.style.transform = "translateX(" + (n % 60) + "px)"; if (t - from < 3000) requestAnimationFrame(step); else { d.remove(); resolve(n / ((performance.now() - from) / 1000)); } }; requestAnimationFrame(step); })`);
  const drawnFor = (await drawingCpu() - drawing) * 1000;
  return { heapMB: round(m.JSHeapUsedSize / 1048576, 1), nodes: m.Nodes, layers, ...drawn, fpsWholeScreenMoving: round(fps, 1), drawMsPerFrame: round(drawnFor / (fps * 3), 2) };
}

/** A noisy JPEG of a size, drawn by this Chrome (a flat one would compress and decode unlike a photo). */
async function jpeg(page, width, height) {
  const url = await evaluate(page, `(() => { const c = document.createElement("canvas"); c.width = ${width}; c.height = ${height}; const g = c.getContext("2d");
    for (let i = 0; i < 4000; i++) { g.fillStyle = "hsl(" + (i * 47 % 360) + " 50% " + (20 + i * 13 % 60) + "%)"; g.fillRect((i * 7919) % ${width}, (i * 104729) % ${height}, ${width} / 12, ${height} / 12); } return c.toDataURL("image/jpeg", 0.85); })()`);
  return Buffer.from(url.split(",")[1], "base64");
}

/** Chrome's own memory report for this page's process and the drawing process (one app's memory in Android's WebView). */
async function memory(page) {
  await page.send("HeapProfiler.collectGarbage"); await sleep(1500);
  await drawingCpu();
  const events = []; const take = ({ value }) => events.push(...value);
  browser.on("Tracing.dataCollected", take);
  await browser.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["disabled-by-default-memory-infra"], excludedCategories: ["*"], memoryDumpConfig: { triggers: [] } } });
  const { success } = await browser.send("Tracing.requestMemoryDump", { levelOfDetail: "detailed" });
  const ended = new Promise(resolve => browser.on("Tracing.tracingComplete", resolve));
  await browser.send("Tracing.end"); await ended;
  if (!success) return { problem: "no memory report" };
  const { processInfo } = await browser.send("SystemInfo.getProcessInfo");
  const typeOf = new Map(processInfo.map(p => [p.id, p.type]));
  const mb = hex => parseInt(hex, 16) / 1048576; const out = {};
  for (const e of events) {
    const dumps = e.args?.dumps; if (!dumps) continue;
    const type = typeOf.get(e.pid); if (type !== "renderer" && type !== "GPU") continue;
    const totals = dumps.process_totals; const it = out[`${type} ${e.pid}`] ??= { parts: {} };
    if (totals?.private_footprint_bytes) it.privateMB = round(mb(totals.private_footprint_bytes), 1);
    for (const [name, dump] of Object.entries(dumps.allocators ?? {})) {
      const size = dump.attrs?.effective_size?.value ?? dump.attrs?.size?.value; if (!size) continue;
      const top = /^(v8|malloc|partition_alloc|blink_gc|cc|gpu|skia|discardable|web_cache|font_caches|shared_memory)$/.test(name) || /image|web_cache\/Image/i.test(name) && name.split("/").length <= 3;
      if (top && mb(size) >= 0.3) it.parts[name] = round((it.parts[name] ?? 0) + mb(size), 1);
    }
  }
  // Chrome keeps a few pages of its own open; the gym's is the biggest by far.
  const [own] = Object.entries(out).filter(([k]) => k.startsWith("renderer")).sort((a, b) => b[1].privateMB - a[1].privateMB);
  for (const k of Object.keys(out)) if (k.startsWith("renderer") && k !== own?.[0]) delete out[k];
  const pictures = await evaluate(page, `[...document.images].filter(i => i.naturalWidth).map(i => { const r = i.getBoundingClientRect(); return { of: i.src.includes("cover") ? "cover" : "photo", real: i.naturalWidth + "x" + i.naturalHeight, shown: Math.round(r.width * devicePixelRatio) + "x" + Math.round(r.height * devicePixelRatio) }; })`);
  const m = await metricsOf(page);
  return { processes: out, heapMB: round(m.JSHeapUsedSize / 1048576, 1), nodes: m.Nodes, listeners: m.JSEventListeners, elements: await evaluate(page, "document.querySelectorAll('body *').length"), pictures: Object.entries(pictures.reduce((n, p) => { const k = `${p.of} ${p.real} shown ${p.shown}`; n[k] = (n[k] || 0) + 1; return n; }, {})).map(([k, n]) => `${n} x ${k}`) };
}

async function memoryReport() {
  const blank = await connect((await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === "page").webSocketDebuggerUrl);
  const [w, h] = opt.photo === "0" ? [0, 0] : opt.photo.split("x").map(Number);
  if (w) pictures.photo = await jpeg(blank, w, h);
  pictures.cover = await jpeg(blank, 300, 300); blank.close();
  const out = {}; const opened = await open(true); const { page } = opened;
  await sleep(2000);
  if (opt.shot) fs.writeFileSync(opt.shot, Buffer.from((await page.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  out.workout = await memory(page);
  await tap(page, "open Music", byLabel("Music"), "true"); await sleep(1500); out.music = await memory(page);
  await tap(page, "Workout", byLabel("Workout"), "true"); out.backOnWorkout = await memory(page);
  // An hour of polls and ticks in two minutes, on each tab.
  for (const tab of ["Workout", "Music"]) {
    await evaluate(page, "sessionStorage.setItem('gym-speed-hurry', '30')"); await evaluate(page, "window.__perf = null");
    await page.send("Page.reload"); await sleep(5000);
    if (tab === "Music") { await tap(page, "open Music", byLabel("Music"), "true"); await sleep(1000); }
    out[`${tab} before the hour`] = await memory(page);
    await evaluate(page, "__perf.requests.length = 0, 0"); await sleep(120_000);
    const requests = await evaluate(page, "__perf.requests.length");
    out[`${tab} after the hour`] = { requests, ...await memory(page) };
  }
  await shut(opened);
  return out;
}

try {
  if (opt.memory === "1") { console.log(JSON.stringify({ build: path.basename(path.resolve(dir)), photo: opt.photo, memory: await memoryReport() }, null, 1)); finish(0); await sleep(5000); }
  const report = { build: path.basename(path.resolve(dir)), cpu: Number(opt.cpu), mode: opt.mode, drawnBy: opt.gpu === "1" ? "graphics chip" : "software", css: opt.css || undefined, load: {} };
  for (const [name, cached] of [["fresh", false], ["again", true]]) {
    const runs = [];
    for (let i = 0; i < Number(opt.runs); i++) { const { opened, result } = await load(cached); runs.push(result); await shut(opened); }
    const last = runs.at(-1);
    report.load[name] = Object.fromEntries(Object.entries(last).map(([key, value]) => [key, typeof value === "number" ? median(runs.map(run => run[key])) : value]));
  }
  const { opened } = await load(true);
  if (opt.profile === "1") {
    report.tries = (await evaluate(opened.page, "__perf.tries.map(t => t.join(' ')).concat(__perf.long.map(l => 'long ' + l.map(Math.round).join('+')))"));
    const { profile } = await opened.page.send("Profiler.stop");
    const nodes = new Map(profile.nodes.map(n => [n.id, n])); const time = new Map();
    profile.samples.forEach((id, i) => { const f = nodes.get(id).callFrame; const name = `${f.functionName || "(anonymous)"} ${f.url.split("/").pop()}:${f.lineNumber + 1}`; time.set(name, (time.get(name) || 0) + profile.timeDeltas[i] / 1000); });
    report.profileMs = [...time].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([name, ms]) => `${round(ms)} ${name}`);
  }
  if (opt.shot) fs.writeFileSync(opt.shot, Buffer.from((await opened.page.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  report.look = await look(opened.page);
  if (Number(opt.idle) > 0) report.idleWorkout = await idle(opened.page, Number(opt.idle));
  report.taps = await taps(opened.page);
  if (Number(opt.idle) > 0) { await tap(opened.page, "Music", byLabel("Music"), "true"); report.lookMusic = await look(opened.page); report.idleMusic = await idle(opened.page, Number(opt.idle)); }
  await shut(opened);
  console.log(JSON.stringify(report, null, 1));
  finish(0);
} catch (error) { console.error(error); finish(1); }
