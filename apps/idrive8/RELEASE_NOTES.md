## iDrive 8 Beta 0.2.146 (prerelease)

**x86-64 iDrive 8 beta · App and recorder 0.2.146**

The car’s web player now offers the [mobile app](https://bimmervision.app/mobile/) on Home and in the connected drive list. iPhone and iPad users can open the App Store directly. Android users can join the beta. Dismiss either suggestion to hide both for the rest of the tab session.

Playback, pairing and recording behavior are unchanged. Park and pause recording before updating through MGU Store.

The separate ARM64 Check only tests menus and input. It has no camera or recording support. These builds have not been verified on iDrive 8 hardware. Google device sign-in remains unprovisioned in this beta.

## iDrive 8 Beta 0.2.145 (prerelease)

**x86-64 iDrive 8 beta** includes the matching 0.2.145 recorder.

- Saves supported driver-assistance and parking reports with recordings.
- Clears queued video in larger batches after USB delays and adds grace periods for brief slowdowns.
- Targets 10% free USB space, bounded between 5 and 16 GB on drives larger than 5 GB. Lock or export important footage first. Older unlocked clips may rotate sooner.
- Defers BMW Wi-Fi backup while recording is enabled and adds CPU usage notices for phones and browsers.

The separate **ARM64 Check** tests menu and controller input only. It has no recorder or camera access. Neither build has been verified on iDrive 8 hardware. Google device sign-in is unprovisioned in this beta.

## iDrive 8 Beta 0.2.142 (prerelease)

- **x86-64** includes the matching experimental recorder and updated pedal indicators in the web player. Use a compatible head unit with factory Surround View. This build omits Google device credentials.
- **ARM64 Check** reports the Node runtime, checks standard paths for the AVB library and counts input events. It does not include the recorder, camera access or playback.
- Each USB archive has a separate MGU Store catalog. Both builds need testing on physical hardware.

## iDrive 8 Beta 0.2.141 (prerelease)

Adds Phone & Transfers, saved phones, optional recording sleep, a home widget and updated USB, backup, playback and web controls. Retains the beta camera adapter, USB folder and device identities. Verify the widget, signals and camera handoff on an x86-64 iDrive 8 vehicle with Surround View.

## iDrive 8 Beta 0.2.106

The beta is available from the shared BimmerVision Store source. Its feedback QR opens the iDrive 8 issue form, and its update check follows the iDrive 8 component in the shared catalog.

# iDrive 8 Beta based on BimmerVision 0.2.105

- Adds independent iDrive 8 beta packages and camera diagnostics for the first parked test on a supported head unit.
- Adds in-car beta notices, a feedback QR in About, and a structured issue form for test results.
- Camera activation and feature behavior on an actual iDrive 8 car are pending validation.
