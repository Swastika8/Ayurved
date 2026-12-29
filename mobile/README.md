# Swasthyam mobile app

Capacitor 8 packages the existing responsive website for Android and iOS. The project uses one shared frontend and one clinic backend. The provisional application ID is `com.swastika8.swasthyam`.

## Folders

| Path | Purpose |
| --- | --- |
| `../frontend/public/` | Shared patient, doctor and admin screens, styles and browser logic |
| `../backend/` | Existing clinic API and authentication |
| `../neon/` | Shared database migrations |
| `capacitor.config.ts` | App name, bundle ID, and mobile platform settings |
| `scripts/prepare-web.mjs` | Copies frontend assets and builds the shared Neon Auth SDK into `www/` |
| `www/` | Generated mobile web bundle (Git-ignored) |
| `android/` | Native Android Studio project |
| `ios/` | Native Xcode project using Swift Package Manager |

## Getting started

Use Node.js 22.14 or later. From the repository root:

```sh
npm ci
npm --prefix mobile ci
npm --prefix mobile run sync:android
npm --prefix mobile run open:android
```

Android development uses Android Studio, JDK 21 and Android SDK 36. Capacitor's sync command copies `mobile/www` into the Android project. Whenever shared frontend code changes, run `sync:android` again. Edit the shared frontend instead of the generated bundle.

To build a debug APK:

```sh
npm --prefix mobile run build:android
```

The APK is generated at `mobile/android/app/build/outputs/apk/debug/app-debug.apk`. To run on an available emulator or connected test phone, use `npm --prefix mobile run run:android`.

## Shared API and mobile testing

The normal bundled app renders the website locally, including the existing sample appointment calendar and duration slider when the clinic endpoint has no configuration. It does not embed database credentials or create a second database.

For development against a connected HTTPS deployment, set `SWASTHYAM_MOBILE_PREVIEW_URL` to the clinic's exact public website origin before syncing. This uses Capacitor's hosted development preview, keeping requests on the same origin as the existing clinic authentication and API. For example, in PowerShell:

```powershell
$env:SWASTHYAM_MOBILE_PREVIEW_URL = 'https://your-clinic-host.example'
npm --prefix mobile run sync:android
npm --prefix mobile run open:android
Remove-Item Env:SWASTHYAM_MOBILE_PREVIEW_URL
npm --prefix mobile run sync:android
```

The hosted preview option is for development. The bundled release build must stay on local assets. Connecting the packaged app to the production API requires a mobile-compatible authentication and request-origin configuration on the existing backend. Native Google sign-in needs an external browser and an app-link callback. These must be tested before distributed apps handle real patient data. The web backend's current same-origin safeguards remain in force.

## iOS

The iOS native project is included. Install Xcode on macOS, then run `npm --prefix mobile run sync:ios` and `npm --prefix mobile run open:ios`. iOS builds require macOS and a suitable signing identity.

Reference: [Capacitor installation](https://capacitorjs.com/docs/v8/getting-started), [Android setup](https://capacitorjs.com/docs/v8/android), and [environment setup](https://capacitorjs.com/docs/v8/getting-started/environment-setup).
