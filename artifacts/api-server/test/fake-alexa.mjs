// A pretend Amazon for testing lib/alexaClient.ts: device registration, the
// cookie exchange, and the few Alexa site endpoints HomeHub may call. Anything
// else is recorded in state.refused and answered 404, so tests can prove the
// client never asks for it.
import { createHash } from "node:crypto";
import { createServer } from "node:http";

export function createFakeAlexaState() {
  return {
    /** code → code_challenge, set by fakeSignIn. */
    codes: new Map(),
    refreshToken: "Atnr|fake-refresh-1",
    revoked: false,
    cookieVersion: 1,
    cookieValid: true,
    csrf: "fake-csrf-1",
    devices: [
      { accountName: "Kitchen Echo", serialNumber: "G090KITCHEN01", deviceType: "A3S5BH2HU6VAYF", deviceFamily: "ECHO", capabilities: ["AUDIO_PLAYER", "VOLUME_SETTING"], deviceOwnerCustomerId: "A1CUSTOMER", online: true, clusterMembers: [] },
      { accountName: "Basement Echo", serialNumber: "G090BASEMENT1", deviceType: "A3S5BH2HU6VAYF", deviceFamily: "ECHO", capabilities: ["AUDIO_PLAYER"], deviceOwnerCustomerId: "A1CUSTOMER", online: true, clusterMembers: [] },
      { accountName: "Downstairs", serialNumber: "WHAGROUP0001", deviceType: "A3C9PE6TNYLTCH", deviceFamily: "WHA", capabilities: [], deviceOwnerCustomerId: "A1CUSTOMER", online: true, clusterMembers: ["G090KITCHEN01", "G090BASEMENT1"] },
      { accountName: "Living Room TV", serialNumber: "FIRETV000001", deviceType: "A2GFL5ZMWNE0PX", deviceFamily: "FIRE_TV", capabilities: ["AUDIO_PLAYER"], deviceOwnerCustomerId: "A1CUSTOMER", online: true },
      { accountName: "Adam's Alexa app", serialNumber: "APPDEVICE001", deviceType: "A2IVLV5VM2W81", deviceFamily: "VOX", capabilities: [], deviceOwnerCustomerId: "A1CUSTOMER", online: true },
    ],
    volumes: new Map([["G090KITCHEN01", 40], ["G090BASEMENT1", 25]]),
    /** What was played: { serial, phrase, provider }. */
    plays: [],
    /** np/command bodies with their serial. */
    commands: [],
    /** Requests outside what HomeHub may call. */
    refused: [],
    calls: [],
    registerBodies: [],
    rateLimit: 0,
  };
}

/** Plays the parent's part: signs in on "Amazon" with the URL HomeHub made, and returns the landing address. */
export function fakeSignIn(state, signInUrl, code = "ANfakeAuthCode1234") {
  const url = new URL(signInUrl);
  state.codes.set(code, { challenge: url.searchParams.get("openid.oa2.code_challenge"), clientId: url.searchParams.get("openid.oa2.client_id") });
  return `https://www.amazon.com/ap/maplanding?openid.assoc_handle=amzn_dp_project_dee_ios&openid.oa2.authorization_code=${code}&openid.return_to=x`;
}

function readBody(req) {
  return new Promise(resolve => {
    let data = "";
    req.on("data", chunk => { data += chunk; });
    req.on("end", () => resolve(data));
  });
}

function cookies(header) {
  return Object.fromEntries((header ?? "").split(/;\s*/).filter(Boolean).map(pair => pair.split("=")).map(([k, ...v]) => [k, v.join("=")]));
}

export function startFakeAlexa(state = createFakeAlexaState()) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fake");
    const raw = await readBody(req);
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    state.calls.push(`${req.method} ${url.pathname}`);

    if (req.method === "POST" && url.pathname === "/auth/register") {
      const body = JSON.parse(raw || "{}");
      state.registerBodies.push(body);
      const auth = body.auth_data ?? {};
      const known = state.codes.get(auth.authorization_code);
      const challenge = createHash("sha256").update(auth.code_verifier ?? "").digest("base64url");
      if (!known || known.challenge !== challenge || known.clientId !== `device:${auth.client_id}`) {
        return send(400, { response: { error: { code: "InvalidValue", message: "bad code" } } });
      }
      state.codes.delete(auth.authorization_code);
      return send(200, { response: { success: { tokens: { bearer: { access_token: "Atna|x", refresh_token: state.refreshToken, expires_in: "3600" }, website_cookies: [] }, extensions: { customer_info: { user_id: "A1CUSTOMER" } } } } });
    }

    if (req.method === "POST" && url.pathname === "/ap/exchangetoken/cookies") {
      const form = new URLSearchParams(raw);
      if (state.revoked || form.get("source_token") !== state.refreshToken || form.get("source_token_type") !== "refresh_token") {
        return send(400, { response: { error: { code: "InvalidToken" } } });
      }
      state.cookieVersion += 1;
      state.cookieValid = true;
      return send(200, { response: { tokens: { cookies: { ".amazon.com": [
        { Name: "at-main", Value: `"Atza|cookie-${state.cookieVersion}"` },
        { Name: "session-id", Value: "123-456" },
      ] } } } });
    }

    if (req.method === "GET" && url.pathname === "/api/language") {
      return send(200, { language: "en-US" }, { "Set-Cookie": `csrf=${state.csrf}; Path=/; Secure` });
    }

    // The Alexa site: signed-in only.
    const jar = cookies(req.headers.cookie);
    const signedIn = state.cookieValid && jar["at-main"] === `Atza|cookie-${state.cookieVersion}` && req.headers.csrf === state.csrf && jar.csrf === state.csrf;
    const path = `${url.pathname}${url.search}`;
    if (req.method === "GET" && path === "/api/devices-v2/device?cached=true") {
      if (!signedIn) return send(401, { message: "signed out" });
      if (state.rateLimit > 0) { state.rateLimit -= 1; return send(429, {}); }
      return send(200, { devices: state.devices });
    }
    const serial = url.searchParams.get("deviceSerialNumber");
    if (req.method === "GET" && url.pathname === "/api/np/player") {
      if (!signedIn) return send(401, {});
      return send(200, { playerInfo: { volume: { volume: state.volumes.get(serial) ?? null, muted: false } } });
    }
    if (req.method === "POST" && url.pathname === "/api/np/command") {
      if (!signedIn) return send(401, {});
      const body = JSON.parse(raw || "{}");
      state.commands.push({ serial, ...body });
      if (body.type === "VolumeLevelCommand") state.volumes.set(serial, body.volumeLevel);
      return send(200, {});
    }
    if (req.method === "POST" && url.pathname === "/api/behaviors/operation/validate") {
      if (!signedIn) return send(401, {});
      const body = JSON.parse(raw || "{}");
      const payload = JSON.parse(body.operationPayload ?? "{}");
      if (body.type !== "Alexa.Music.PlaySearchPhrase" || !payload.searchPhrase) return send(200, { result: "INVALID" });
      // Amazon adds a sanitized phrase.
      return send(200, { result: "VALID", operationPayload: JSON.stringify({ ...payload, sanitizedSearchPhrase: payload.searchPhrase.toLowerCase() }) });
    }
    if (req.method === "POST" && url.pathname === "/api/behaviors/preview") {
      if (!signedIn) return send(401, {});
      const body = JSON.parse(raw || "{}");
      const sequence = JSON.parse(body.sequenceJson);
      const payload = JSON.parse(sequence.startNode.operationPayload);
      state.plays.push({ serial: payload.deviceSerialNumber, phrase: payload.searchPhrase, provider: payload.musicProviderId, type: sequence.startNode.type });
      return send(200, null);
    }
    state.refused.push(`${req.method} ${url.pathname}`);
    return send(404, { message: "not here" });
  });
  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ state, url: `http://127.0.0.1:${port}`, close: () => new Promise(done => server.close(done)) });
    });
  });
}
