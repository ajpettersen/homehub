# HomeHub wall screen app (Android)

A small Android app for the wall tablet. It does two jobs:

1. **Shows the wall screen.** HomeHub's `/kiosk` fills the whole screen. The
   screen stays on, the status bar is hidden, and the microphone works for the
   wake name and Talk. Sound plays without a tap first. Only HomeHub's own
   address can open in it.
2. **Acts as the Sonos relay.** The app finds the Sonos rooms on the home Wi-Fi
   and plays Spotify on them directly, so "play it in the Sport Court" works
   even when nobody has used the room from a phone.
   - It keeps one outbound connection to HomeHub and opens no ports on the
     tablet.
   - It only does play (Spotify links), pause, resume, next, previous and
     volume, and only for rooms it found itself.

## Install it on the tablet (one time)

Before starting, make sure:
- Spotify is added in the Sonos app (Settings → Services & Voice → Music &
  Content), signed in with the account whose music the kids should play.
- A household admin can sign in to HomeHub on a phone or computer.

Then:

1. **Download.** On the tablet, open Chrome and go to HomeHub → Settings →
   Music → Sonos speakers → Sonos relay → **Get the app**. Or type
   `github.com/ajpettersen/homehub/releases/latest` and tap
   `homehub-wall-screen.apk`.
2. **Allow installing.** Android asks whether Chrome may install apps. Tap
   **Settings**, turn on **Allow from this source**, then go back. This is only
   needed once.
3. **Install.** Tap **Install**. If Play Protect warns that it doesn't know the
   app, tap **More details → Install anyway**. It's your own app; it isn't on
   the Play Store.
4. **Open it.**
   - When it asks for the **microphone**, tap **Allow**. This is for the wake
     name and Talk.
   - When it asks for **notifications**, tap **Allow**. That shows one quiet
     notice that the Sonos relay is running.
5. **Pair the Sonos relay.**
   1. The app opens on "Play music on your Sonos rooms".
   2. On your phone, go to HomeHub → Settings → Music → Sonos speakers →
      Sonos relay and tap **Pair the wall screen app**.
   3. Type the 8-character code into the tablet and tap **Pair**.
   4. Within a few seconds the tablet says "Paired and connected", and
      Settings shows the Sport Court rooms.
6. **Pair the wall screen** (only the first time in this app). The wall screen
   asks for its key, the same as before. Type the wall screen key, or tap
   **Use my HomeHub sign-in** and sign in as a parent. This app has its own
   browser storage, so the pairing from Chrome or Fully Kiosk doesn't carry
   over.
7. **Make it the Home app.** This lets it open by itself after a restart and
   keeps kids in it. In Android Settings → Apps → Default apps → Home app,
   choose **HomeHub**. Pressing Home now brings back the wall screen.
8. **Optional: pin it.**
   1. In Android Settings → Security (or Security & privacy → More security
      settings) → **App pinning**, turn it on.
   2. Open Recents, tap the HomeHub icon above its card, and tap **Pin**.
   3. To unpin, hold Back and Recents together.

**To reopen the relay screen later**, hold the tablet's **volume-down** button
for two seconds. That screen shows whether the relay is connected and which
rooms it found. To unpair, remove the tablet in HomeHub Settings → Music →
Sonos speakers → Sonos relay (kids at the wall can't).

## If Fully Kiosk Browser (or Chrome) ran the wall screen before

- **Fully Kiosk.** Open Fully's settings (swipe from the left edge, or use its
  admin PIN). Turn off **Kiosk Mode**, and turn off **Start on Boot** under
  Device Management. If Fully was set as the Home app, Android asks which Home
  app to use the next time Home is pressed: choose **HomeHub**, then
  **Always**. You can uninstall Fully afterwards, or keep it and not open it.
- **Chrome screen pinning.** Unpin first: hold Back and Recents together.
  Then pin HomeHub instead (step 8).
- **Fully's "Enable Microphone Access"** doesn't matter any more. This app
  asks Android for the microphone itself.

## Updates

From version 4 on, the app updates itself, with a parent's OK:

1. When it starts, and about once a day, it reads the version file published
   with each release (`homehub-wall-screen.json`: version number and the APK's
   SHA-256). If there's a newer version, a quiet "HomeHub update available"
   notification appears.
2. **Unpin the screen**, hold **volume-down** for 2 seconds, and tap **Update**.
   If the wall screen has an exit PIN, the app asks for it first.
3. The first time only, Android asks to "Allow from this source" for HomeHub.
   Turn it on, go back, and tap **Update** again.
4. The app downloads the APK from the latest release on GitHub. It only
   continues if the file matches the version file's SHA-256 and is signed with
   the same key as the installed app. Then Android asks **Update**. Pairing
   and the Sonos relay are kept.

Nothing downloads or installs without that tap and Android's own question.
Before version 4, or if it ever goes wrong, install a newer APK over the old
one by hand, the same way as above (steps 1–3). It keeps its pairing. It must
be signed with the same key: Android refuses an update signed with a different
key, and then the old app has to be uninstalled first.

## For developers

- **Plain Java, no libraries.** minSdk 29, target 35.
  - `MainActivity`: the WebView.
  - `PairActivity`: the relay screen.
  - `RelayService`: the long-poll and the command allow-list.
  - `SonosLan`: SSDP and SOAP, the same requests SoCo's ShareLinkPlugin sends.
  - `Updates` / `UpdateReceiver`: the update check, download, checks and
    Android's installer. `.github/workflows/wall-screen-android-update-check.yml`
    tests them on an emulator (accept/refuse cases, a real update, data kept).
  - The server side is `api-server/src/lib/sonosRelay.ts` and
    `routes/sonosRelay*.ts`.
- **Build.** With JDK 17 and the Android SDK:
  `gradle -p artifacts/wall-screen-android assembleDebug`.
- **Signed release build.** Set these environment variables:
  - `HOMEHUB_KEYSTORE`: a PKCS12 file
  - `HOMEHUB_KEYSTORE_PASSWORD`
  - `HOMEHUB_KEY_ALIAS` (default `homehub-wall`)
- **Never commit the keystore.** This repository is public. The release key
  lives outside git, on the owner's Mac in `~/.homehub-keys/`. In GitHub it
  lives as the secrets `WALL_APP_KEYSTORE_B64` and
  `WALL_APP_KEYSTORE_PASSWORD`.
- **CI.** `.github/workflows/wall-screen-android.yml`. It
  builds a debug APK on every change, plus a signed one when the secrets are
  set. A tag `wall-app-v<N>` publishes the signed APK as a release asset.
