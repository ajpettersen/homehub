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

**To reopen the relay screen later** (the status screen), hold the tablet's
**volume-down** button for two seconds, or hold one finger still in the
**top-right corner** of the screen for five seconds (it asks for the wall
screen's exit PIN first, if one is set). That screen shows whether the relay is connected and which
rooms it found. To unpair, remove the tablet in HomeHub Settings → Music →
Sonos speakers → Sonos relay (kids at the wall can't).

## In a frame, without buttons

Everything the side and top buttons do is also on the screen. While HomeHub
is in front, short presses of the volume buttons do nothing (no change, no
volume panel); holding volume-down for 2 seconds still opens the status screen.

- **Status screen:** hold the top-right corner for 5 seconds (see above).
- **Tablet sound** (chimes, timers, spoken answers): the slider on the status
  screen, with **Test**. It's the tablet's own media volume, never Spotify's
  or the Sonos speakers'.
- **Restart app:** on the status screen, for a stuck or blank wall screen. A
  crashed page also restarts the app by itself.
- **The screen never stays off.** The wall screen keeps it on and shows over
  the lock screen. If it goes off anyway (a timeout while Android's own
  settings were open, a battery saver, the hidden power button), the app
  turns it back on after 15 seconds.
- **Dim at night (app 11).** While the page shows its night clock, the app
  turns the backlight down (never off) to the level set in Settings → Wall
  screen → Dim at night (on by default, 8%). The page tells the app over its
  private channel, `night:on:N` / `night:off:N` (N 0 = switched off), at once
  on every change and every minute (`NightDim.java`, home-hub-web
  `lib/wallAppNight.ts`). A touch brightens it at once; a timer, alarm,
  reminder or Talk takes the night clock down, so the page says off. If the
  page goes quiet for 3 minutes, the app goes by the clock instead: 10 pm to
  6 am at the last level the page sent, 2 minutes bright after a touch.
- **Battery heat.** The status screen shows the battery's temperature in °F,
  its charge and whether it's charging. If the battery reaches 113 °F (45 °C),
  a small amber banner appears at the top of the wall screen ("Tablet is
  running hot… check airflow behind the frame"). It goes away once the battery
  is back below 111 °F, and taps go straight through it. From app 8, the wall
  screen page reads the temperature, charge and charging state (nothing else)
  and sends them to HomeHub, so parents get an alert in the app and the wall
  screen can answer "how hot is the tablet?". A parent can change the warning
  temperature in HomeHub (Settings → Wall screen → Tablet heat, 104–122 °F);
  the banner then follows it, clearing 2 °F below.
- **After a power cut or an Android update** the tablet starts HomeHub by
  itself, because it's the Home app (step 7) and the relay starts at boot.

Set up once, before framing, with the buttons still in reach:

1. Android Settings → Security → **Screen lock: None**. A PIN or pattern lock
   would stop the app after every restart until someone unlocks it.
2. Settings → Display → Screen timeout: the longest. The app keeps the screen
   on anyway; this only matters while Android's own screens are open.
3. Settings → Battery: turn off battery saver or adaptive battery for HomeHub
   (Apps → HomeHub → Battery → **Unrestricted**), so Android doesn't stop the
   relay.
4. If the tablet offers it, turn on starting when the charger is connected.
   Otherwise a tablet that ran its battery flat needs the power button once.

Still needs a button: turning the tablet on after it was fully off (unless it
starts on charge), a full reboot or a hard freeze where the screen stops
responding entirely (hold power), and first-time setup. An ordinary app can't
reboot Android; that takes device-owner powers, which need a factory reset.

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

## Homie's voice on the tablet (app 12)

Android's built-in browser view (WebView, which this app and Fully Kiosk use)
can't speak by itself: it has no `speechSynthesis`. So from app 12 the page
asks the app instead, over the same private channel as the battery reading, and
the app speaks with Android's own text-to-speech:

- **What it's for.** Guided cooking's read-aloud, HomeHub's backup voice (when
  the OpenAI voice can't be made), and, when a parent picks **Tablet's own
  voice** in HomeHub Settings → Voice, every answer, reminder and timer.
- **Which voice.** Google's engine when it's installed, else the tablet's
  default, with the best English voice that works **without the internet**, so
  the words never leave the tablet. If no such voice is installed, the page
  keeps using the OpenAI voice. To add or change one: Android Settings →
  System → Languages → Text-to-speech output (Speech Services by Google →
  Install voice data → English).
- **Loudness** follows the tablet sound slider on the status screen (it plays
  as media, like the page's own sounds).
- **Limits.** Only the page's private channel can make it speak, only while
  the wall screen shows HomeHub, plain words of at most 500 characters, at
  most 30 lines a minute and 3 waiting. A new page, leaving the wall screen,
  or the page saying stop (the wake name, Talk) ends what it's saying.

## A 3D printer (app 1.1)

If a Bambu Lab printer is connected in HomeHub (Settings, Home & devices, 3D
printer), this app reads its status over your Wi-Fi and tells HomeHub. There's
nothing to set up on the tablet beyond pairing it. It only watches: it can't
start, pause or stop a print. The tablet and the printer must be on the same
Wi-Fi; if the tablet can't find the printer by itself, enter the printer's
address in HomeHub.

## Updates

From version 4 on, the app updates itself, with a parent's OK:

1. When the wall screen opens, when the screen wakes, and about every 6 hours
   (once a day before version 9), it reads the version file published with
   each release (`homehub-wall-screen.json`: version number, release name and
   the APK's SHA-256). If there's a newer version, a quiet "HomeHub update
   available" notification appears, and from version 9 on an **Update to v10**
   button (the release's name) shows in the wall screen's top-right corner. It
   stays until that version is installed or a check finds nothing newer.
   The page tells the app where in that corner it can sit without covering
   anything tappable (`lib/wallCornerSpot.ts` on the web, checked every 2 s):
   under Home's news ticker or weather alert and left of "Coming up"'s
   buttons, beside the bus countdown's Close, at the very top on other tabs.
2. Tap that **Update** button. If the wall screen has an exit PIN, the app
   asks for it first. Everything about the update then shows right there in
   the corner, never only on the status screen: the button reads
   **Downloading…**, then **Installing…**, and a small card under it says
   what's happening and which version is installed ("This is v9").
   - **Pinned screen:** the card says to unpin first (hold **Back** and
     **Recents** together), because Android's install screen can't open while
     it's pinned. Then tap **Try again**.
   - **First time only:** the button turns into **Open setting**, which opens
     Android's "Install unknown apps" page for HomeHub. Turn on "Allow from
     this source" and go back; the update carries on by itself.
   - **Something went wrong** (the download didn't match the release, isn't
     signed with this app's key, no room on the tablet, the update was
     cancelled…): the card says so in plain words and the button reads
     **Try again**.

   The messages go away by themselves once the new version is installed.
   (The older way still works too: open the status screen by holding
   **volume-down** for 2 seconds, or the top-right corner for 5, and tap
   **Update** there.)
3. Android shows its own **Update** screen; tap it to finish.

Behind the scenes, the app downloads the APK from the latest release on GitHub
and only continues if the file matches the version file's SHA-256, is this app,
is newer, and is signed with the same key as the installed app. Pairing and the
Sonos relay are kept.

The button only exists from version 9 on, so getting to version 9 itself is
done the older way (step 2's status screen).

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
  - `TabletVoice` / `TabletSpeech`: Homie's voice on the tablet (Android's
    TextToSpeech) and its message rules (`TabletSpeechTest`).
  - `PrinterWatch`, `PrinterMqtt`, `PrinterTls`, `PrinterFinder`,
    `PrinterState`: reading a Bambu Lab 3D printer for HomeHub, **watching
    only** (`PrinterTest`, `PrinterStateTest`, against a made-up printer).
    `PrinterMqtt.ASK` is the one message it ever publishes. The trusted
    certificate authorities are Bambu Lab's own public ones, in
    `src/main/resources/printer/bambu-ca.pem`. The access code comes from
    HomeHub (`POST /api/relay/printer`) and stays in memory.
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
