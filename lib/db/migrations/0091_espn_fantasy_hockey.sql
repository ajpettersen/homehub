-- ESPN fantasy hockey ('fhl') joins football, basketball and baseball as a
-- sport a followed league can be. Only widens a check; no data changes.
ALTER TABLE "espn_fantasy_leagues" DROP CONSTRAINT IF EXISTS "espn_fantasy_leagues_sport";
ALTER TABLE "espn_fantasy_leagues" ADD CONSTRAINT "espn_fantasy_leagues_sport" CHECK ("sport" IN ('ffl', 'fba', 'flb', 'fhl'));
