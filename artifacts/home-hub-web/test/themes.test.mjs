// Every household theme (src/lib/themes.ts) must keep text readable: each
// pairing the app uses reads at 4.5:1 (WCAG AA) in light and in dark, and
// every person colour a theme hands out reads with its text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Node 24 runs the TypeScript files as is (they only have erasable types).
const { THEMES, DEFAULT_THEME_ID, DESTRUCTIVE, themeById, themeCss, hslTriple } = await import("../src/lib/themes.ts");
const { contrast, personStyle } = await import("../src/lib/personColors.ts");

function mix(top, bottom, amount) {
  const ch = hex => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const [a, b] = [ch(top), ch(bottom)];
  return `#${a.map((v, i) => Math.round(v * amount + b[i] * (1 - amount)).toString(16).padStart(2, "0")).join("")}`;
}

const failures = [];
const check = (label, fg, bg) => {
  const ratio = contrast(fg, bg);
  if (ratio < 4.5) failures.push(`${label}: ${fg} on ${bg} = ${ratio.toFixed(2)}`);
};

assert.ok(THEMES.length >= 8, "several themes");
assert.equal(new Set(THEMES.map(theme => theme.id)).size, THEMES.length, "unique ids");
assert.ok(THEMES.filter(theme => theme.mood === "pastel").length >= 5, "plenty of pastels");
assert.equal(themeById(DEFAULT_THEME_ID).mood, "pastel", "a pastel theme is the default");
assert.equal(themeById("nope").id, DEFAULT_THEME_ID);

for (const theme of THEMES) {
  for (const mode of ["light", "dark"]) {
    const t = { ...theme[mode], ...DESTRUCTIVE[mode] };
    const at = name => `${theme.name} ${mode} ${name}`;
    for (const surface of ["background", "card", "muted"]) {
      check(at(`text on ${surface}`), t.foreground, t[surface]);
      check(at(`muted text on ${surface}`), t.mutedForeground, t[surface]);
    }
    for (const surface of ["background", "card"]) {
      check(at(`primary as text on ${surface}`), t.primary, t[surface]);
      // Active tabs and chips: primary text on a 10–15% primary tint.
      check(at(`primary on its tint over ${surface}`), t.primary, mix(t.primary, t[surface], 0.15));
      check(at(`destructive as text on ${surface}`), t.destructive, t[surface]);
    }
    check(at("button text"), t.primaryForeground, t.primary);
    check(at("secondary text"), t.secondaryForeground, t.secondary);
    check(at("accent text"), t.accentForeground, t.accent);
    check(at("destructive button text"), t.destructiveForeground, t.destructive);
  }
  assert.ok(theme.people.length >= 6, `${theme.name}: enough person colours`);
  assert.equal(new Set(theme.people.map(color => color.hex.toLowerCase())).size, theme.people.length, `${theme.name}: no repeated person colours`);
  for (const color of [...theme.people, theme.family]) {
    const style = personStyle(color.hex);
    check(`${theme.name} person ${color.name}`, style.color, style.backgroundColor);
  }
  const css = themeCss(theme);
  assert.ok(css.includes(`--primary: ${hslTriple(theme.light.primary)}`) && css.includes(".dark"), `${theme.name}: css`);
}
// Plain page colours (Settings → Look & feel → Background) replace the theme's
// background in light mode: the theme's text has to read on each of them too.
const { APP_BACKGROUNDS } = await import("../src/lib/appBackgrounds.ts");
for (const option of APP_BACKGROUNDS.filter(option => option.hex)) {
  for (const theme of THEMES) {
    const t = { ...theme.light, ...DESTRUCTIVE.light };
    const at = name => `${theme.name} on ${option.label} ${name}`;
    check(at("text"), t.foreground, option.hex);
    check(at("muted text"), t.mutedForeground, option.hex);
    check(at("primary as text"), t.primary, option.hex);
    check(at("primary on its tint"), t.primary, mix(t.primary, option.hex, 0.15));
    check(at("destructive as text"), t.destructive, option.hex);
  }
}
// Wall screen cards over the household's photo (src/lib/kioskGlass.ts): the photo, squeezed into a known range
// by the backdrop filter, shows through the card. Text, muted text and primary must read on the darkest and
// the lightest backdrop it can be.
const { PHOTO_GLASS, backdropRange } = await import("../src/lib/kioskGlass.ts");
const overGray = (hex, alpha, gray) => {
  const n = parseInt(hex.slice(1), 16);
  return `#${[(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => Math.round(v * alpha + gray * 255 * (1 - alpha)).toString(16).padStart(2, "0")).join("")}`;
};
for (const theme of THEMES) {
  for (const mode of ["light", "dark"]) {
    const t = theme[mode];
    const glass = PHOTO_GLASS[mode];
    for (const gray of backdropRange(glass)) {
      const card = overGray(t.background, glass.alpha, gray);
      for (const name of ["foreground", "mutedForeground", "primary"]) check(`${theme.name} ${mode} ${name} on a photo card (backdrop ${gray.toFixed(2)})`, t[name], card);
    }
  }
}
assert.ok(PHOTO_GLASS.light.blurPx < 40 && PHOTO_GLASS.dark.blurPx < 40 && PHOTO_GLASS.light.alpha <= 0.78, "over a photo the cards blur it far less than the ordinary glass (40 px), so the photo shows");
// The gym screen's light look (index.css [data-kiosk-light]): nothing blurs or tones down the photo behind a card, so
// its cards must be solid enough to read on pure black and pure white.
const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
const lightLook = css.slice(css.indexOf("[data-kiosk-light] [data-kiosk-root]"));
for (const [mode, name] of [["light", "--kiosk-glass"], ["dark", "--kiosk-glass-dark"]]) {
  const alpha = Number(new RegExp(`${name}: ([\\d.]+) !important`).exec(lightLook)?.[1]);
  assert.ok(alpha > 0.5 && alpha <= 1, `the light look sets ${name}`);
  for (const theme of THEMES) for (const gray of [0, 1]) {
    const card = overGray(theme[mode].background, alpha, gray);
    for (const color of ["foreground", "mutedForeground", "primary"]) check(`${theme.name} ${mode} ${color} on a light-look card over ${gray ? "white" : "black"}`, theme[mode][color], card);
  }
}
assert.match(lightLook, /\[class\*="backdrop-blur"\] \{ backdrop-filter: none; \}/, "the light look blurs nothing");
assert.deepEqual(failures, [], `Too little contrast:\n${failures.join("\n")}`);

assert.equal(hslTriple("#FF0000"), "0 100% 50%");
assert.equal(hslTriple("#FFFFFF"), "0 0% 100%");

// The server only accepts ids it knows; keep its list in step.
const server = readFileSync(new URL("../../api-server/src/lib/householdTheme.ts", import.meta.url), "utf8");
for (const theme of THEMES) assert.ok(server.includes(`"${theme.id}"`), `server knows ${theme.id}`);
assert.ok(server.includes(`DEFAULT_THEME_ID = "${DEFAULT_THEME_ID}"`), "same default on the server");
// The server knows each theme's Family colour (events for everyone) too.
for (const theme of THEMES) assert.ok(server.includes(`"${theme.id}": "${theme.family.hex}"`), `server has ${theme.id}'s family colour ${theme.family.hex}`);


// Theme colours are also in the person palette, under the same names, so the picker can name them.
const { PERSON_COLORS } = await import("../src/lib/personColors.ts");
for (const theme of THEMES) {
  for (const color of [...theme.people, theme.family]) {
    const entry = PERSON_COLORS.find(item => item.hex.toUpperCase() === color.hex.toUpperCase());
    assert.ok(entry, `${theme.name}: ${color.name} ${color.hex} is in PERSON_COLORS`);
    assert.equal(entry.name, color.name, `${theme.name}: ${color.hex} has the palette's name`);
  }
}

console.log(`themes: ${THEMES.length} themes readable in light and dark`);
