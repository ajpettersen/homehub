# Wall screen fonts

The families the wall screen can wear (Settings → Wall screen → Font;
`src/lib/kioskClockFonts.ts`). Each is a clock face for the clocks and
countdowns plus a text face, in the same style, for everything else. Bundled
here, never fetched from a font CDN: Vite gives each file a hashed name
under `/assets`, which the server caches for a year. A wall screen declares
only the family it wears, so it downloads two of these files. (The app's own
Inter, Outfit and Fraunces still come from Google Fonts: `index.html` and
`index.css` ask for their stylesheets on every page, the wall screen's too.)

Each is the Latin subset as published by Fontsource (npm `@fontsource/<name>`
and `@fontsource-variable/<name>` 5.3.x), under the SIL Open Font License 1.1
(the `*-OFL.txt` next to it):

| Font id | Clock face (one weight) | Text face (variable) |
| --- | --- | --- |
| `block` (default) | `archivo-black.woff2`, Archivo Black 400 (18.2 KB) | `archivo.woff2`, Archivo 100–900 (34.1 KB) |
| `tall` | `bebas-neue.woff2`, Bebas Neue 400 (13.4 KB) | `oswald.woff2`, Oswald 200–700 (27.8 KB) |
| `clear` | `atkinson-hyperlegible-bold.woff2`, Atkinson Hyperlegible 700 (17.1 KB) | `atkinson-hyperlegible-next.woff2`, Atkinson Hyperlegible Next 200–800 (33.2 KB) |
| `rounded` | `nunito-bold.woff2`, Nunito 700 (15.8 KB) | `nunito.woff2`, Nunito 200–1000 (38.2 KB) |

The clock faces all have tabular figures, so a clock doesn't shift as its
digits change; Oswald and Anton were left out as clock faces because their
Latin subsets have none. Bebas Neue is capitals only, so the tall family's
words are Oswald, the closest condensed gothic with lowercase. Each text face
covers every weight the wall screen uses (200 to 600), so nothing is faked bold.
