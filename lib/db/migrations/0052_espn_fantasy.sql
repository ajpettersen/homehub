-- The kids' ESPN fantasy teams on the wall screen. Additive only.

-- The household's ESPN account: its espn_s2 + SWID cookies (a full ESPN
-- login), AES-GCM encrypted by the API server, used for every league. Never
-- sent back to a browser. needs_reconnect is set when ESPN refuses it.
CREATE TABLE IF NOT EXISTS "espn_accounts" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "encrypted_login" text NOT NULL,
  "needs_reconnect" boolean NOT NULL DEFAULT false,
  "connected_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

-- A league a household follows.
CREATE TABLE IF NOT EXISTS "espn_fantasy_leagues" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "sport" text NOT NULL,
  "league_id" text NOT NULL,
  "name" text NOT NULL DEFAULT '',
  "added_by" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "espn_fantasy_leagues_sport" CHECK ("sport" IN ('ffl', 'fba', 'flb')),
  CONSTRAINT "espn_fantasy_leagues_league_id" CHECK ("league_id" ~ '^[0-9]{1,12}$'),
  CONSTRAINT "espn_fantasy_leagues_unique" UNIQUE ("household_id", "sport", "league_id")
);

-- Which ESPN team in a league is which kid's. One team per kid per league.
CREATE TABLE IF NOT EXISTS "espn_fantasy_teams" (
  "id" serial PRIMARY KEY,
  "league_row_id" integer NOT NULL REFERENCES "espn_fantasy_leagues"("id") ON DELETE CASCADE,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "family_member_id" integer NOT NULL,
  "team_id" integer NOT NULL,
  "team_name" text NOT NULL DEFAULT '',
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "espn_fantasy_teams_member_household_fk" FOREIGN KEY ("family_member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE,
  CONSTRAINT "espn_fantasy_teams_team_id" CHECK ("team_id" BETWEEN 1 AND 999),
  CONSTRAINT "espn_fantasy_teams_one_per_kid" UNIQUE ("league_row_id", "family_member_id")
);
CREATE INDEX IF NOT EXISTS "espn_fantasy_teams_household_idx" ON "espn_fantasy_teams" ("household_id");
