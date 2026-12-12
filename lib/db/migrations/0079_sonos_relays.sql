-- The wall screen app's Sonos relay: plays Spotify links on Sonos rooms over
-- the home network for HomeHub. Pairing code and token are stored only as
-- SHA-256 hashes; revoked_at stops a token at once. Additive; nothing else
-- reads this table until the relay is paired.
CREATE TABLE IF NOT EXISTS sonos_relays (
  id SERIAL PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_by TEXT NOT NULL,
  pair_code_hash TEXT,
  pair_expires_at TIMESTAMPTZ,
  token_hash TEXT UNIQUE,
  paired_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sonos_relays_household_idx ON sonos_relays (household_id);
