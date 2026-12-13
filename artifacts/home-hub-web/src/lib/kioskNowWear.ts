import { Shirt } from "lucide-react";
import type { HomeNowItem, HomeNowSource } from "./kioskHomeNow.ts";

// Home's "now" strip line for what to wear (the server's rules, api-server
// lib/weatherWear.ts, sent as summary.weather.wear). Shown when it helps:
// - in the morning, until 10 am, for today ("Rain jacket and boots — rain by 2 pm");
// - in the evening, from 6 pm, for tomorrow ("Tomorrow: winter coat, hat…"), to lay clothes out.
// Priority 20: anything time-bound (leaving, routines) comes first. Pure.

export const WEAR_MORNING_UNTIL = 10;
export const WEAR_EVENING_FROM = 18;
const SKY = "bg-sky-500/15 text-sky-700 dark:text-sky-300";

interface Wear { line: string; day: "today" | "tomorrow" }

export const wearNowSource: HomeNowSource = ({ summary, now }) => {
  const weather = summary.weather as { wear?: Wear | null } | null | undefined;
  const wear = weather?.wear;
  if (!wear || typeof wear.line !== "string" || !wear.line) return [];
  const hour = now.getHours();
  const wanted = wear.day === "today" ? hour < WEAR_MORNING_UNTIL : hour >= WEAR_EVENING_FROM;
  if (!wanted) return [];
  // "Clothes — when" (the server's form): the when is the detail, dropped first when space runs out.
  const [text, detail] = wear.line.split(" — ");
  const item: HomeNowItem = { key: `wear:${wear.day}`, priority: 20, Icon: Shirt, tone: SKY, text, ...(detail ? { detail } : {}) };
  return [item];
};
