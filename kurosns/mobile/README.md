# KURO SNS Mobile

This directory is an independently maintained mobile application. The PC application remains at `/kurosns/index.html` and is not imported or modified by this mobile entry point.

## Separation boundary

- Mobile UI, styles, and app metadata live in this directory.
- The existing Cloudflare API, authentication service, and database remain shared.
- The mobile page is a separately maintained snapshot of the existing feature-complete SNS UI; future mobile UI changes must be made here, not in the PC entry point.
- The PC page must not import files from this directory.

## Web preview

After this branch is merged and published:

- Mobile web: `https://kurosns.cc.cd/mobile/`
- PC web: `https://kurosns.cc.cd/`

## Capacitor

Install dependencies and build the local web bundle:

```sh
npm install
npm run build
npx cap add android
npx cap sync android
```

The initial Android shell opens the mobile web origin hosted on KURO Lab. This keeps the existing same-origin Cloudflare API and authentication flow working during the first app validation. It requires an internet connection; offline-first bundling and native OAuth/deep-link handling are follow-up work.

Build a debug APK:

```sh
cd android
./gradlew assembleDebug
```

The debug APK is generated at `android/app/build/outputs/apk/debug/app-debug.apk`.

## Safety checks

- Do not change `../index.html` when implementing mobile-only UI.
- Keep the shared API contract backward-compatible with the PC client.
- Validate PC and mobile separately when shared API behavior changes.


## Background calling (native builds)

The mobile app uses a small local Capacitor plugin at `plugins/kuro-call-background`:

- Android starts an ongoing microphone foreground service and displays a persistent call notification while Agora is connected.
- iOS configures `AVAudioSession` for voice chat and enables the `audio` background mode in the generated app's Info.plist.
- The plugin is started before Agora requests the microphone and stopped when the call ends.
- The browser/PWA version remains unchanged and cannot promise background-call continuity.

Prepare native projects:

```sh
npm install
npm run android:debug
npm run ios:prepare
```

The iOS project must be built and signed with Xcode on macOS. iOS background audio is not a guarantee after the user force-quits the app. Reliable incoming calls while the app is suspended or terminated additionally require APNs VoIP PushKit registration, CallKit reporting, and server-side VoIP push credentials; those credentials are not present in this repository and are not fabricated here.
