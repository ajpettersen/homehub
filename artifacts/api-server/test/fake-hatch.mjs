// A pretend Hatch for local UI work on Kids → Alarms. Keeps a few lights in
// memory and applies alarm edits the way dahlb/hatch_rest_api expects Hatch
// to (routine/v2/editMultiple, then v2/dataVersion). Never the real Hatch.
//
// By hand: `node artifacts/api-server/test/fake-hatch.mjs [port]` (default
// 5077), then start the API server with
//   HATCH_API_URL=http://127.0.0.1:5077/
// and connect Hatch in Settings with any email and the password "fake-hatch".
// FAKE_HATCH_MODE=refuse|down|ignore makes every alarm edit fail that way.
// Never used in production (HATCH_API_URL is ignored there).

import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

export const FAKE_HATCH_PASSWORD = "fake-hatch";
const DAY = "2026-12-15";

export function createFakeHatchState() {
  return {
    devices: [
      { macAddress: "FA:KE:00:00:00:01", name: "Rest 2nd gen", product: "riot" },
      { macAddress: "FA:KE:00:00:00:02", name: "Restore 3", product: "restoreV5" },
      { macAddress: "FA:KE:00:00:00:03", name: "My Restore", product: "restore" },
      { macAddress: "FA:KE:00:00:00:04", name: "Bedroom Restore", product: "restoreV4" },
    ],
    routines: {
      "FA:KE:00:00:00:01": [
        { id: 11, type: "wake", name: "Green light", enabled: true, startTime: "2026-01-07 06:45:00", endTime: null, daysOfWeek: 62 },
        { id: 12, type: "sleep", name: "Sleep", enabled: true, startTime: "2022-12-12 19:30:00", endTime: null, daysOfWeek: 127 },
      ],
      "FA:KE:00:00:00:02": [
        { id: 21, type: "alarm", name: "School", active: true, enabled: true, displayOrder: 1, startTime: `${DAY}T06:15:00`, endTime: `${DAY}T06:45:00`, daysOfWeek: 62 },
        { id: 22, type: "alarm", name: "Weekend", active: true, enabled: false, displayOrder: 2, startTime: `${DAY}T07:30:00`, endTime: `${DAY}T08:00:00`, daysOfWeek: 65 },
      ],
      "FA:KE:00:00:00:04": [
        { id: 41, type: "alarm", name: "Work", active: true, enabled: true, displayOrder: 1, startTime: `${DAY}T05:30:00`, endTime: `${DAY}T06:00:00`, daysOfWeek: 62 },
      ],
    },
    restoreAlarms: {
      "FA:KE:00:00:00:03": [
        { id: 301, active: true, enabled: true, daysOfWeek: 62, time: "2026-01-05 06:20:00" },
        { id: 302, active: false, enabled: true, daysOfWeek: 62, time: "2026-01-05 06:00:00" },
      ],
    },
  };
}

export function startFakeHatch(port = 5077, state = createFakeHatchState()) {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const send = (body, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    let raw = "";
    req.on("data", chunk => { raw += chunk; });
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : null;
      const path = decodeURIComponent(url.pathname);
      if (path === "/public/v1/login") {
        return body?.password === FAKE_HATCH_PASSWORD ? send({ status: "success", token: "fake-token" }) : send({ status: "failure", errorCode: "1001", message: "Login failed" });
      }
      if (req.headers["x-hatchbaby-auth"] !== "fake-token") return send({ status: "failure", errorCode: "1001" });
      if (path === "/service/app/v2/member") return send({ status: "success", payload: { products: [...new Set(state.devices.map(d => d.product))] } });
      if (path === "/service/app/iotDevice/v2/fetch") {
        const asked = url.searchParams.getAll("iotProducts");
        return send({ status: "success", payload: state.devices.filter(d => asked.includes(d.product)) });
      }
      if (path === "/service/app/routine/v3/fetch") {
        const list = state.routines[url.searchParams.get("macAddress") ?? ""] ?? [];
        const types = url.searchParams.get("types");
        return send({ status: "success", payload: types ? list.filter(r => r.type === types) : list });
      }
      if (path === "/service/app/routine/v2/fetch") return send({ status: "success", payload: [] });
      if (path.startsWith("/service/app/alarm/v1/fetch/")) {
        const mac = path.slice("/service/app/alarm/v1/fetch/".length);
        return send({ status: "success", payload: state.restoreAlarms[mac] ?? [] });
      }
      if (path === "/service/app/routine/v2/editMultiple" && req.method === "POST") {
        const mode = process.env.FAKE_HATCH_MODE;
        if (mode === "refuse") return send({ status: "failure", errorCode: "3003", message: "Invalid routine" });
        if (mode === "down") return send({}, 503);
        const mrd = body?.mrds?.[0];
        const entry = Object.entries(state.routines).find(([, list]) => list.some(r => r.id === mrd?.id));
        if (!entry || body?.type !== "alarm") return send({ status: "failure", errorCode: "3004" });
        if (mode !== "ignore") {
          const list = entry[1];
          const index = list.findIndex(r => r.id === mrd.id);
          list[index] = { ...list[index], ...mrd };
        }
        return send({ status: "success", payload: { confirmDataVersion: true, dataVersion: `v-${Date.now()}`, item: [mrd] } });
      }
      if (path === "/service/app/v2/dataVersion" && req.method === "POST") {
        return send({ status: "success", payload: state.routines[body?.macAddress] ?? [] });
      }
      send({}, 404);
    });
  });
  return new Promise(resolve => server.listen(port, "127.0.0.1", () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] ?? 5077);
  await startFakeHatch(port);
  console.log(`Fake Hatch on http://127.0.0.1:${port}/ (password "${FAKE_HATCH_PASSWORD}")`);
}
