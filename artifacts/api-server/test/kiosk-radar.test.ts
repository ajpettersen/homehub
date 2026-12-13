import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import {
  MAP_TILE, RADAR_FRAMES, RADAR_REACH, RADAR_TILE, RadarBusyError,
  kioskRadar, mapSquare, radarGrid, radarSquare, setRadarDepsForTests,
} from "../src/lib/kioskRadar";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, "../src");

// Minneapolis-ish, rounded to two decimals like Settings stores it.
const LAT = 44.98;
const LON = -93.27;

// --- The grid: home in the middle, enough to cover a 1472-wide screen, never more than 4×4 ---
const grid = radarGrid(LAT, LON, "secret");
assert.ok(grid.cols >= 3 && grid.cols <= 4 && grid.rows >= 3 && grid.rows <= 4, JSON.stringify(grid));
assert.ok(grid.homeX >= RADAR_REACH && grid.homeX <= grid.cols * RADAR_TILE - RADAR_REACH, "home has the reach on the left and right");
assert.ok(grid.homeY >= RADAR_REACH && grid.homeY <= grid.rows * RADAR_TILE - RADAR_REACH, "and above and below");
// Zoom 7 square holding Minneapolis is x=30, y=46 (standard web map numbering).
assert.ok(grid.x0 <= 30 && grid.x0 + grid.cols > 30 && grid.y0 <= 46 && grid.y0 + grid.rows > 46, "the grid covers home's real square");
assert.equal(radarGrid(LAT, LON, "secret").area, grid.area, "same place, same area");
assert.notEqual(radarGrid(46.5, LON, "secret").area, grid.area, "a new place busts the screen's cached squares");
assert.match(grid.area, /^[A-Za-z0-9_-]{12}$/);

// --- A fake RainViewer and OpenStreetMap ---
const calls: string[] = [];
let now = 1_800_000_000_000;
const png = (bytes = 10) => new Response(new Uint8Array(bytes), { headers: { "content-type": "image/png" } });
let frames = Array.from({ length: 13 }, (_, i) => ({ time: 1_800_000_000 + i * 600, path: `/v2/radar/${1_800_000_000 + i * 600}` }));
setRadarDepsForTests({
  now: () => now,
  fetch: async url => {
    calls.push(url);
    if (url.startsWith("https://api.rainviewer.com/")) {
      return new Response(JSON.stringify({ host: "https://evil.example", radar: { past: [...frames, { time: 1, path: "/../../etc" }, { time: "x", path: "/v2/radar/1" }] } }), { headers: { "content-type": "application/json" } });
    }
    return png();
  },
});

const radar = await kioskRadar(LAT, LON);
assert.equal(radar.frames.length, RADAR_FRAMES, "the last hour only");
assert.deepEqual(radar.frames, frames.slice(-RADAR_FRAMES).map(frame => frame.time), "oldest first, bad entries dropped");
assert.equal(radar.mapTile, MAP_TILE);
// Nothing the screen gets says where home is on Earth.
const json = JSON.stringify(radar);
for (const leak of ["44.98", "-93.27", "x0", "y0", "lat", "lon", "rainviewer.com", "openstreetmap"]) assert.ok(!json.includes(leak), `kiosk radar JSON leaks ${leak}`);

// --- Squares: only this grid, only current frames, only from the fixed hosts ---
const latest = radar.frames[radar.frames.length - 1];
const area = radarGrid(LAT, LON).area;
const square = await radarSquare(LAT, LON, area, latest, 0, 0);
assert.ok(square && square.body.byteLength === 10);
const radarUrl = calls.find(url => url.includes("tilecache"));
assert.match(radarUrl ?? "", /^https:\/\/tilecache\.rainviewer\.com\/v2\/radar\/\d+\/512\/7\/\d+\/\d+\/2\/1_1\.png$/, "the list's own host is ignored");
assert.equal(await radarSquare(LAT, LON, "wrong-area-1", latest, 0, 0), null, "another place's area");
assert.equal(await radarSquare(LAT, LON, area, latest - 1, 0, 0), null, "a time that isn't a current frame");
assert.equal(await radarSquare(LAT, LON, area, frames[0].time, 0, 0), null, "a frame older than the last hour");
assert.equal(await radarSquare(LAT, LON, area, latest, radar.cols, 0), null, "past the grid's edge");
assert.equal(await radarSquare(LAT, LON, area, latest, 0, -1), null);
assert.equal(await radarSquare(LAT, LON, area, latest, 1.5, 0), null);
assert.ok(await mapSquare(LAT, LON, area, radar.cols * 2 - 1, radar.rows * 2 - 1), "the map is 2×2 squares per radar square");
assert.equal(await mapSquare(LAT, LON, area, radar.cols * 2, 0), null);
assert.match(calls.find(url => url.includes("openstreetmap")) ?? "", /^https:\/\/tile\.openstreetmap\.org\/8\/\d+\/\d+\.png$/);

// Cached: asking again costs nothing upstream.
const before = calls.length;
await radarSquare(LAT, LON, area, latest, 0, 0);
await mapSquare(LAT, LON, area, 0, 0);
await kioskRadar(LAT, LON);
assert.equal(calls.length, before + 1, "only the map square that wasn't fetched yet");

// --- Upstream limits shared by every household: past 80 RainViewer requests a minute, "busy" ---
setRadarDepsForTests({ fetch: async url => { calls.push(url); return url.includes("weather-maps") ? new Response(JSON.stringify({ radar: { past: frames } }), { headers: { "content-type": "application/json" } }) : png(); } });
await kioskRadar(LAT, LON);
let busy = 0;
const wide = radarGrid(LAT, LON);
for (const time of frames.slice(-RADAR_FRAMES).map(frame => frame.time)) {
  for (let col = 0; col < wide.cols; col++) for (let row = 0; row < wide.rows; row++) {
    try { await radarSquare(LAT, LON, wide.area, time, col, row); } catch (err) { assert.ok(err instanceof RadarBusyError); busy++; }
  }
}
const asked = RADAR_FRAMES * wide.cols * wide.rows;
assert.equal(busy, Math.max(0, asked - 79), "80 a minute including the frame list");
now += 61_000;
assert.ok(await radarSquare(LAT, LON, wide.area, latest, 0, 0), "a minute later it works again");

// --- Upstream checks: wrong type, too big, failure ---
setRadarDepsForTests({ fetch: async url => url.includes("weather-maps") ? new Response(JSON.stringify({ radar: { past: frames } }), { headers: { "content-type": "application/json" } }) : new Response("<html>", { headers: { "content-type": "text/html" } }) });
await assert.rejects(radarSquare(LAT, LON, area, latest, 0, 0), /upstream_type/);
setRadarDepsForTests({ fetch: async url => url.includes("weather-maps") ? new Response(JSON.stringify({ radar: { past: frames } }), { headers: { "content-type": "application/json" } }) : png(2_000_000) });
await assert.rejects(radarSquare(LAT, LON, area, latest, 0, 0), /upstream_size/);
// A square that just failed isn't fetched again for a minute (it can't eat the shared cap).
let squareCalls = 0;
setRadarDepsForTests({ fetch: async url => { if (url.includes("weather-maps")) return new Response(JSON.stringify({ radar: { past: frames } }), { headers: { "content-type": "application/json" } }); squareCalls++; return new Response("", { status: 500 }); } });
await assert.rejects(radarSquare(LAT, LON, area, latest, 0, 0), /upstream_500/);
await assert.rejects(radarSquare(LAT, LON, area, latest, 0, 0), RadarBusyError);
assert.equal(squareCalls, 1);
now += 61_000;
await assert.rejects(radarSquare(LAT, LON, area, latest, 0, 0), /upstream_500/);
assert.equal(squareCalls, 2, "tried again after the pause");
// No length header: still stops past 1 MB.
setRadarDepsForTests({ fetch: async url => url.includes("weather-maps") ? new Response(JSON.stringify({ radar: { past: frames } }), { headers: { "content-type": "application/json" } }) : new Response(new ReadableStream({ start(controller) { for (let i = 0; i < 20; i++) controller.enqueue(new Uint8Array(100_000)); controller.close(); } }), { headers: { "content-type": "image/png" } }) });
await assert.rejects(radarSquare(LAT, LON, area, latest, 0, 0), /upstream_size/);
// The frame list fails: the last one (under 30 minutes old) still answers.
let listUp = true;
setRadarDepsForTests({ fetch: async url => listUp ? new Response(JSON.stringify({ radar: { past: frames } }), { headers: { "content-type": "application/json" } }) : new Response("", { status: 500 }) });
await kioskRadar(LAT, LON);
listUp = false;
now += 6 * 60_000;
assert.equal((await kioskRadar(LAT, LON)).frames.length, RADAR_FRAMES);
now += 30 * 60_000;
await assert.rejects(kioskRadar(LAT, LON), /upstream_500/);

// --- The routes: GET only, behind pairing, and Express matches the square paths ---
const route = readFileSync(path.join(src, "routes/kioskRadar.ts"), "utf8");
assert.ok(!/router\.(post|put|patch|delete|all|use)\(/.test(route), "the radar routes are GET only");
assert.equal((route.match(/router\.get\(/g) ?? []).length, (route.match(/requireKioskPairing, async/g) ?? []).length, "every route needs a paired screen");
assert.ok(!/latitude:|longitude:|res\.json\(\{[^}]*place/.test(route), "no place sent from the route");
const paths = [...route.matchAll(/router\.get\("([^"]+)"/g)].map(found => found[1]);
const app = express();
for (const routePath of paths) app.get(routePath, (req, res) => { res.json({ path: routePath, params: req.params }); });
const server = app.listen(0);
const port = (server.address() as { port: number }).port;
const hit = (url: string) => fetch(`http://127.0.0.1:${port}${url}`).then(async response => response.ok ? response.json() : null);
assert.deepEqual((await hit(`/kiosk/radar/${area}/rain/${latest}/2/1.png`))?.params, { area, time: String(latest), col: "2", row: "1" });
assert.deepEqual((await hit(`/kiosk/radar/${area}/map/7/5.png`))?.params, { area, col: "7", row: "5" });
assert.equal((await hit("/kiosk/radar"))?.path, "/kiosk/radar");
server.close();
assert.ok(readFileSync(path.join(src, "routes/index.ts"), "utf8").match(/router\.use\(kioskRadarRouter\);[\s\S]*router\.use\(requireApprovedHousehold\)/), "mounted in the kiosk group");
// The tablet never talks to RainViewer or OpenStreetMap itself.
const web = readFileSync(path.join(here, "../../home-hub-web/src/components/kiosk/KioskRadar.tsx"), "utf8");
assert.ok(!/https?:\/\/(?!www\.rainviewer\.com|www\.openstreetmap\.org\/copyright)/.test(web), "the radar view only loads from /api");

console.log("kiosk-radar tests passed");
