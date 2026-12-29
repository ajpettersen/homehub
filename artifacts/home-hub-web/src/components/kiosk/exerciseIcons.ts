// Pictures for kids' exercises (owner, 2026-12-24) that lucide-react doesn't
// have: simple side-on figures drawn on lucide's own grid (24 × 24, round 2 px
// strokes, as gymKindIcon.ts's running figure), so they sit beside its icons in
// the routine picker, on the wall screen and on the gym screen.

import { createLucideIcon } from "lucide-react";

export const SquatFigure = createLucideIcon("squat-figure", [
  ["circle", { cx: "9", cy: "4", r: "2", key: "head" }],
  // Back down to the hips, the thigh level, the shin down to the floor.
  ["path", { d: "M9 7.5 8 13h6v7", key: "body-leg" }],
  ["path", { d: "M9.5 9.5H18", key: "arms" }],
  ["path", { d: "M4 21h14", key: "floor" }],
]);

export const LungeFigure = createLucideIcon("lunge-figure", [
  ["circle", { cx: "12", cy: "3.5", r: "2", key: "head" }],
  ["path", { d: "M12 6.5V13", key: "body" }],
  // Front leg: thigh forward, shin down. Back leg: knee near the floor.
  ["path", { d: "M12 13h5v7", key: "front-leg" }],
  ["path", { d: "m12 13-3 6H5", key: "back-leg" }],
  ["path", { d: "m9 11 3-2.5 3 2.5", key: "arms" }],
]);

export const PlankFigure = createLucideIcon("plank-figure", [
  ["circle", { cx: "4.5", cy: "9", r: "2", key: "head" }],
  ["path", { d: "M7 11.5 21 16", key: "body" }],
  // Forearm on the floor.
  ["path", { d: "M7.5 12v5H12", key: "arm" }],
  ["path", { d: "M2 19h20", key: "floor" }],
]);

export const PushUpFigure = createLucideIcon("push-up-figure", [
  ["circle", { cx: "4.5", cy: "6.5", r: "2", key: "head" }],
  ["path", { d: "M7 9 21 16", key: "body" }],
  // A straight arm, hand on the floor.
  ["path", { d: "M8 9.5V19", key: "arm" }],
  ["path", { d: "M2 19h20", key: "floor" }],
]);

export const SitUpFigure = createLucideIcon("sit-up-figure", [
  ["circle", { cx: "7", cy: "6", r: "2", key: "head" }],
  // Back curling up to the hips on the floor, then knees bent.
  ["path", { d: "m8 8.5 3.5 9.5 4-6 4 7", key: "body-legs" }],
  ["path", { d: "m8.5 10.5 4 1", key: "arms" }],
  ["path", { d: "M2 19h20", key: "floor" }],
]);

export const CrawlFigure = createLucideIcon("crawl-figure", [
  ["circle", { cx: "19.5", cy: "7.5", r: "2", key: "head" }],
  ["path", { d: "M17 10H7", key: "back" }],
  // Hands and feet on the floor, one knee bent.
  ["path", { d: "m17 10 1.5 9", key: "front" }],
  ["path", { d: "m7 10-2 4.5L7 19", key: "back-leg" }],
  ["path", { d: "M14 10v9", key: "far-arm" }],
]);

export const PullUpFigure = createLucideIcon("pull-up-figure", [
  ["path", { d: "M3 3h18", key: "bar" }],
  ["circle", { cx: "12", cy: "7.5", r: "1.8", key: "head" }],
  // Hands on the bar, arms to the shoulders, hanging.
  ["path", { d: "M7 3l3 7h4l3-7", key: "arms" }],
  ["path", { d: "M12 10v6", key: "body" }],
  ["path", { d: "m12 16-2 5m2-5 2 5", key: "legs" }],
]);

export const JumpRopeFigure = createLucideIcon("jump-rope-figure", [
  ["circle", { cx: "12", cy: "3.5", r: "2", key: "head" }],
  ["path", { d: "M12 6.5V13", key: "body" }],
  ["path", { d: "m12 13-2 5m2-5 2 5", key: "legs" }],
  ["path", { d: "m12 8.5-4 3m4-3 4 3", key: "arms" }],
  // The rope, swung under the feet.
  ["path", { d: "M8 11.5c-3.5 4-2.5 10 4 10s7.5-6 4-10", key: "rope" }],
]);

export const BalanceFigure = createLucideIcon("balance-figure", [
  ["circle", { cx: "12", cy: "3.5", r: "2", key: "head" }],
  ["path", { d: "M12 6.5V14", key: "body" }],
  ["path", { d: "M12 14v7", key: "standing-leg" }],
  // The other leg lifted, knee out.
  ["path", { d: "m12 14 4.5 1-1 4", key: "lifted-leg" }],
  ["path", { d: "M5 9h14", key: "arms" }],
]);

// A baseball: its two rows of stitches curving in from the sides.
export const BaseballIcon = createLucideIcon("baseball-icon", [
  ["circle", { cx: "12", cy: "12", r: "10", key: "ball" }],
  ["path", { d: "M5.5 4.5c4 4 4 11 0 15", key: "left-seam" }],
  ["path", { d: "M18.5 4.5c-4 4-4 11 0 15", key: "right-seam" }],
  ["path", { d: "m6.5 9.5 3-1m-3 6 3 1", key: "left-stitches" }],
  ["path", { d: "m17.5 9.5-3-1m3 6-3 1", key: "right-stitches" }],
]);

export const HoopIcon = createLucideIcon("hoop-icon", [
  ["path", { d: "M5 2h14v8H5z", key: "board" }],
  ["path", { d: "M8.5 10h7", key: "rim" }],
  // The net.
  ["path", { d: "m9 10 1.5 6h3L15 10", key: "net" }],
  ["circle", { cx: "17.5", cy: "19", r: "2.5", key: "ball" }],
]);
