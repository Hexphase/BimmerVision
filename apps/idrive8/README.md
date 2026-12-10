# BimmerVision iDrive 8 Beta

An experimental build of BimmerVision for **x86-64 iDrive 8 with factory 360° Surround View**. The beta derives from BimmerVision 0.2.105 and uses BimmerVision’s existing AVB receiver plus an independently implemented adapter for BMW’s XView3D interface. The adapter and iDrive 8 packaging have local tests. Live camera access and the iDrive 8 interface still need testing on a car.

The beta keeps BimmerVision’s continuous USB recording, library, parked playback, phone transfer and viewer, export, and remote backup paths. In-car Google Drive setup needs credentials supplied through the original release provisioning process. Vehicle data depends on signals exposed by the car. The beta ships without the inherited third-party perception helper. Raw perception and diagnostic mirror data that depended on that helper are unavailable in this build. Ordinary BMW telemetry and the OEM horn signal path are present and require car verification.

## Install and report a test

1. Use an iDrive 8 head unit with MGU Store already installed. Add `Hexphase/BimmerVision` as a Releases source, install **BimmerVision iDrive 8 Beta** with its recorder, and restart iDrive. For the USB bundle, unzip it and copy the included `mgu-repo` folder to the root of the USB drive. Connect it, open MGU Store and install the beta from the USB source. Restart iDrive to finish installation.
2. With the car parked, connect a writable USB drive, open the beta, acknowledge the notice and enable recording. Wait about a minute. Open BMW’s parking camera view briefly, close it, wait for recording to resume, then pause recording and check the saved views.
3. Use **Beta feedback** in the app or [open an issue](https://github.com/Hexphase/BimmerVision/issues/new/choose). Include BMW model and year, full iDrive version, beta version, how many views recorded, and whether capture resumed. Attach the newest log from `BimmerVision-iD8-Beta-Logs` if available. If the recorder could not start, include a screenshot of its status or the Store install error. The beta never automatically posts feedback or video.

Recordings are stored under `BimmerVision-iD8-Beta` on the USB drive. The app and recorder have their own package identities.

## Build

Run `node --test tests/*.test.js` and `node scripts/build-release.js` from the checkout. For publishing, include the beta entries in the shared Store catalog and upload the two packages and `store-icon.png` to release tag `id8-v0.2.106`. Use the existing external credentials workflow in [Google device provisioning](docs/GOOGLE_DEVICE_PROVISIONING.md) for a release with in-car Google Drive authorization.
