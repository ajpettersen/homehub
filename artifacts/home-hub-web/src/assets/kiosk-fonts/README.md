# Wall screen clock fonts

The faces the wall screen's clocks and countdowns can use (Settings → Wall
screen → Clock font; `src/lib/kioskClockFonts.ts`). Bundled here so the tablet
never asks a font CDN: Vite gives each file a hashed name under `/assets`,
which the server caches for a year.

Each is the Latin subset of one weight, as published by Fontsource (npm
`@fontsource/<name>` 5.3.x), under the SIL Open Font License 1.1 (the
`*-OFL.txt` next to it):

| File | Face | Clock font id |
| --- | --- | --- |
| `archivo-black.woff2` | Archivo Black 400 | `block` (default) |
| `bebas-neue.woff2` | Bebas Neue 400 | `tall` |
| `atkinson-hyperlegible-bold.woff2` | Atkinson Hyperlegible 700 | `clear` |
| `nunito-bold.woff2` | Nunito 700 | `rounded` |

All four have tabular figures, so the clock doesn't shift as digits change.
Oswald and Anton were tried and left out: their Latin subsets have no
tabular figures.
