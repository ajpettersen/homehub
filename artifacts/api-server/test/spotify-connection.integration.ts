// A rotated Spotify refresh token is saved only over the login its refresh loaded
// (src/lib/spotifyConnection.ts), on real Postgres: a throwaway schema with a copy of
// the one table, dropped at the end. Spotify itself is a stub.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import type PgModule from "pg";

const pg = createRequire(path.resolve(process.cwd(), "../../lib/db/package.json"))("pg") as typeof PgModule;

const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) throw new Error("DATABASE_URL is required");
process.env.SESSION_SECRET ||= "spotify-connection-test-secret";
const schema = `spotify_connection_test_${crypto.randomUUID().replaceAll("-", "")}`;
const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let failed: unknown = null;

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await admin.query(`CREATE TABLE "${schema}"."spotify_connections" (LIKE public."spotify_connections" INCLUDING ALL)`);
  process.env.DATABASE_URL = `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  const { deleteSpotifyConnection, saveSpotifyConnection, spotifyTokenStore: store } = await import("../src/lib/spotifyConnection");
  const { forgetSpotifySession, spotifySession } = await import("../src/lib/spotifyClient");
  const { pool } = await import("@workspace/db");
  const connect = (refreshToken: string) => saveSpotifyConnection(1, { spotifyUserId: "u", displayName: null, refreshToken, scopes: "", connectedBy: "test" });
  const now = async () => { const row = await store.load(1); return row && [row.refreshToken, row.needsReconnect]; };

  await connect("first");
  const loaded = (await store.load(1))!;
  await store.saveRefreshToken(1, "second", loaded.version);
  assert.deepEqual(await now(), ["second", false], "rotated: saved");
  await store.saveRefreshToken(1, "late", loaded.version);
  await store.markNeedsReconnect(1, loaded.version);
  assert.deepEqual(await now(), ["second", false], "an older refresh changes nothing");

  // Two servers sent the same token: the refused one marked it first, the other's new token still counts.
  const both = (await store.load(1))!;
  await store.markNeedsReconnect(1, both.version);
  assert.deepEqual(await now(), ["second", true]);
  await store.saveRefreshToken(1, "third", both.version);
  assert.deepEqual(await now(), ["third", false]);

  // The same login connected again (the very same token) is still another login.
  const before = (await store.load(1))!;
  await connect("third");
  await store.saveRefreshToken(1, "stale", before.version);
  assert.deepEqual(await now(), ["third", false]);

  // The whole way: a refresh under way while a parent connects another account, or disconnects.
  const config = { clientId: "id", clientSecret: "secret", redirectUri: "https://home.test/api/spotify/callback" };
  let asked = () => {}, answer = () => {};
  globalThis.fetch = (async () => {
    asked();
    await new Promise<void>(resolve => { answer = resolve; });
    return Response.json({ access_token: "a", refresh_token: "rotated", expires_in: 3600 });
  }) as typeof fetch;
  for (const change of [() => connect("other account"), () => deleteSpotifyConnection(1)]) {
    const sent = new Promise<void>(resolve => { asked = resolve; });
    const refresh = assert.rejects(spotifySession(1, config, store).request("GET", "/me/player"));
    await sent;
    await change();
    const after = await now();
    forgetSpotifySession(1);
    answer();
    await refresh;
    assert.deepEqual(await now(), after);
  }
  await pool.end();
  console.log("spotify connection tests passed");
} catch (error) {
  failed = error;
  console.error(error);
} finally {
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => console.error("Couldn't drop the test schema"));
  await admin.end();
}
process.exit(failed ? 1 : 0);
