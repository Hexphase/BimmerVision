# BimmerVision iDrive 8 Beta

[Download iDrive 8 beta 0.2.145](https://github.com/Hexphase/BimmerVision/releases/tag/id8-v0.2.145). Choose **x86_64** for experimental recording or **arm64-check** for a standalone [menu and input compatibility test](arm64/README.md). The ARM64 check has no recorder, playback or camera access. Both require a compatible MGU Store and BMW app runtime. Neither build has been verified on a physical head unit.

## x86-64 recorder

An experimental build of BimmerVision for **x86-64 iDrive 8 with factory 360° Surround View**. The beta includes the iDrive 7 feature updates through 0.2.140 and uses BimmerVision’s existing AVB receiver plus an independently implemented adapter for BMW’s XView3D interface. The adapter and iDrive 8 packaging have local tests. Live camera access and the iDrive 8 interface still need testing on a car.

The beta keeps BimmerVision’s continuous USB recording, library, parked playback, phone transfer and viewer, export, and remote backup paths. In-car Google Drive setup needs credentials supplied through the original release provisioning process. Vehicle data depends on signals exposed by the car. The beta ships without the inherited third-party perception helper. Raw perception and diagnostic mirror data that depended on that helper are unavailable in this build. Ordinary BMW telemetry and the OEM horn signal path are present and require car verification.

The x86-64 recorder now includes [driver-assistance metadata](../../docs/ADAS_RECORDING.md). It listens for available BMW notifications independently of the iDrive 7 perception helper. Vehicle testing is still needed to confirm which signals an iDrive 8 head unit provides.

## New in the 0.2.141 beta

- **Phone & Transfers** includes QR pairing, saved devices, continuous access, local Wi-Fi, Tailscale browser approval and live transfer statistics. Recording reads adapt to USB performance.
- **Settings & Help** includes the widget tap action and optional recording sleep. Sleep requires three continuous minutes of fresh Park, stationary and engine-off signals. It resumes on drive readiness, engine start or motion. Door unlock alone is unverified. Unsupported vehicle signals leave the timer inactive.
- **Remote Backup**, **USB storage**, parked playback and the built-in web viewer include the latest iDrive 7 updates. The iDrive 8 list layout shows status and pairing details inline. Widget availability depends on the head unit.
- The [0.2.141 prerelease](https://github.com/Hexphase/BimmerVision/releases/tag/id8-v0.2.141) includes the app, matching recorder and USB installation bundle. Direct in-car Google Drive sign-in requires separate device client provisioning.

## Install and report a test

1. Use an x86-64 iDrive 8 head unit with MGU Store already installed. Add `Hexphase/BimmerVision` as a Releases source, install **BimmerVision iDrive 8 Beta** with its recorder, and restart iDrive. For the USB bundle, unzip it and copy the included `mgu-repo` folder to the root of the USB drive. Connect it, open MGU Store and install the beta from the USB source. Restart iDrive to finish installation.
2. With the car parked, connect a writable USB drive, open the beta, acknowledge the notice and enable recording. Wait about a minute. Open BMW’s parking camera view briefly, close it, wait for recording to resume, then pause recording and check the saved views.
3. Use the feedback QR under **Settings & Help** in the app or [open an issue](https://github.com/Hexphase/BimmerVision/issues/new/choose). Include BMW model and year, full iDrive version, beta version, how many views recorded, and whether capture resumed. Attach the newest log from `BimmerVision-iD8-Beta-Logs` if available. If the recorder could not start, include a screenshot of its status or the Store install error. The beta never automatically posts feedback or video.

Recordings are stored under `BimmerVision-iD8-Beta` on the USB drive. The app and recorder have their own package identities.

## Build

From `apps/idrive8`, run `node --test tests/*.test.js` and `python3 scripts/build-id8-usb.py /tmp/bv-id8 --release` with an empty output directory. This builds both ZIPs, the Store assets and SHA256SUMS without Google device credentials. See [Google device provisioning](docs/GOOGLE_DEVICE_PROVISIONING.md) for the separate provisioning workflow.
