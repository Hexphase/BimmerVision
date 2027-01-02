# BimmerVision

Save footage from up to four BMW Surround View cameras to a USB drive with **[iDrive 7](https://github.com/Hexphase/BimmerVision/releases/latest)** or **[iDrive 8 (beta)](https://github.com/Hexphase/BimmerVision/releases/tag/id8-v0.2.146)**.

## The mobile apps are live

Replay all four cameras in sync, follow your route and save clips to your phone or tablet.

- **iPhone & iPad** — [Get it on the App Store](https://apps.apple.com/app/id6839821631)
- **Android** — [Join the Google Play beta](https://bimmervision.app/mobile/#android-beta)

<p align="center">
  <a href="#install-record-watch"><img src="docs/images/idrive-four-cameras.jpg" width="69%" alt="Four-camera playback on iDrive 7"></a>
  <a href="https://apps.apple.com/app/id6839821631"><img src="docs/images/mobile-playback.png" width="12%" alt="BimmerVision on iPhone, available on the App Store"></a>
  <a href="https://bimmervision.app/mobile/#android-beta"><img src="docs/images/android-driving.png" width="12%" alt="Driving View in the BimmerVision Android beta"></a>
</p>

**[Set up recording in iDrive](#install-record-watch)** · **[Connect your phone](#bimmervision-on-mobile)** · **[Open the web player](https://bimmervision.app/player.html)**

[Wiki](https://bimmervision.app/wiki/index.html) · [Troubleshooting](https://bimmervision.app/wiki/index.html#troubleshooting) · [GitHub Releases](https://github.com/Hexphase/BimmerVision/releases)

## iDrive 7 updates

The car-hosted player includes a new drive list, locked recording filters and local playback in supported browsers over HTTP. Update notices appear on Home and Drives. The 90-second USB speed test shows live progress in iDrive. The recorder also logs CPU and memory use alongside USB write delays to help diagnose recording interruptions.

The [0.2.157 release](https://github.com/Hexphase/BimmerVision/releases/tag/v0.2.157) keeps ordinary buffering quiet while video is being saved. It uses recorder 0.2.142. [Recording Health](docs/RECORDING_HEALTH.md) shows saved frame rates, USB progress and drive history. Recordings include [supported ADAS reports](docs/ADAS_RECORDING.md). Optional [Diagnostics 0.2.16](https://github.com/Hexphase/BimmerVision/releases/tag/diagnostics-v0.2.16) logs camera activation and recovery events.

New recordings include pedal position, relative braking levels, selector position, gear, transmission program, driving mode and low/high beam status where supported. The car-hosted player shows accelerator percentage and experimental braking levels. Brake levels are based on BMW driver braking status. They do not measure hydraulic pressure. Older recordings retain their on/off indicators.

## Install, record, watch

You’ll need a BMW with **factory 360° Surround View**, **MGU Store** on an **iDrive 7** or **x86-64 iDrive 8** head unit, and a writable **USB 3.0 or newer** flash drive formatted as **exFAT** or **FAT32**.

1. **Install on iDrive.** In MGU Store, add `Hexphase/BimmerVision` as a GitHub source, select the **Releases** channel, and refresh. Choose **BimmerVision** for iDrive 7 or **BimmerVision iDrive 8 Beta** for iDrive 8. The Store installs the matching recorder. If prompted to restart iDrive, park first.
2. **Record to USB.** Plug the flash drive into a supported USB data port. Open **BimmerVision** and select **Enable recording**. The app remembers this for future drives.
3. **Watch your clips.** Use the [mobile app](#bimmervision-on-mobile) or the [web player](https://bimmervision.app/player.html). In iDrive, park and pause recording before opening **Recordings**.

BimmerVision captures the camera stream directly and works with the factory Drive Recorder feature switched off on the test vehicle. That car has an entitlement. Recording on a car that has never had a Drive Recorder entitlement still needs verification.

For ARM64 head units, use the [ARM64 compatibility check](apps/idrive8/arm64/README.md) to test menu and controller input only. It cannot record video.

On x86-64 iDrive 8, follow the [parked camera test](apps/idrive8/README.md#install-and-report-a-test) before relying on recordings. Live capture and widget support still need verification on iDrive 8 hardware.

[Setup guide](https://bimmervision.app/wiki/index.html#setup)

## BimmerVision on iDrive 7

| Recording | Four-camera playback |
| --- | --- |
| [![iDrive home showing active USB recording, free space and a connected phone](docs/images/idrive-recording.jpg)](docs/images/idrive-recording.jpg) | [![iDrive player showing the front, rear, left and right camera views](docs/images/idrive-four-cameras.jpg)](docs/images/idrive-four-cameras.jpg) |
| See recording status, free USB space and phone connection status. | Park, pause recording, then open **Recordings**. Tap a camera to enlarge it. |

| USB storage | Remote Backup |
| --- | --- |
| [![USB storage screen showing free space, locked clips and Safe to remove status](docs/images/idrive-usb-storage.jpg)](docs/images/idrive-usb-storage.jpg) | [![Remote Backup menu showing phone and iDrive backup options](docs/images/idrive-remote-backup.jpg)](docs/images/idrive-remote-backup.jpg) |
| Check storage and recording counts, test drive speed, or wait for **Safe to remove** before unplugging. | Set up Google Drive backup from iDrive over Wi‑Fi or use the phone player to upload selected footage. |

## BimmerVision on mobile

**iPhone and iPad** — [Download BimmerVision on the App Store](https://apps.apple.com/app/id6839821631).

**Android beta** — [Join the Google Group and become a tester](https://bimmervision.app/mobile/#android-beta) using the same Google account you use for Google Play. Follow the install link on the tester confirmation page.

1. In iDrive, open **Phone & Transfers → Connect Phone**.
2. In the app, tap **Connect** on the BMW card and follow the pairing instructions.
3. Open **Drives**, choose a recording and tap a camera to enlarge it.

<p align="center">
  <img src="docs/images/mobile-home.png" width="25%" alt="Home screen with the BMW Connect button">
  <img src="docs/images/mobile-drives.png" width="25%" alt="Drives grouped by recording date">
  <img src="docs/images/mobile-playback.png" width="25%" alt="Four synchronized camera views on iPhone">
</p>

[Phone connection guide](https://bimmervision.app/wiki/index.html#phone) · [Open the web player](https://bimmervision.app/player.html)

## Record, protect and review footage

- **Continuous USB recording.** The recorder captures four views during normal driving. Reversing, Parking Assistant and Front Wide View can temporarily change the camera stream. Other camera apps can also interfere with capture.
- **Clip protection.** Lock important clips from **Recordings**. Pressing the horn protects the complete clips covering the 30 seconds before and after the honk. The recorder targets 10% free USB space, with a 5 GB minimum and a 16 GB maximum on volumes larger than 5 GB. It gradually removes the oldest eligible completed clips when below the target. The [storage guide](docs/RECORDING_HEALTH.md#usb-storage) explains the impact on existing recordings. Locked clips are protected from automatic cleanup.
- **Recording priority.** Pause recording to use iDrive Wi-Fi backup. Enabling recording stops car-side uploads and keeps the queue. Mobile app backup remains available. Playback and downloads while recording can increase iDrive CPU usage. Connect Phone explains this on each phone’s first pairing. The in-car browser player repeats the notice on each connection.
- **Phone and computer playback.** On iDrive, open **Phone & Transfers → Connect Phone** to connect from your phone. You can also pause recording, wait for **Safe to remove**, and open the USB recordings directly in the web player. USB playback and export run locally in the browser.
- **Driver-assistance metadata.** Both recorders automatically save supported BMW parking distances, ultrasonic side-object reports, cross-traffic status and other assistance signals alongside video. Availability varies by car. The [ADAS recording guide](docs/ADAS_RECORDING.md) explains how to check a raw download.
- **Telemetry and export.** Choose the cameras and overlays to include. Depending on what your BMW records, playback and exports can show GPS, speed, steering, turn signals, pedals, and a Driving View with detected lanes and traffic.

[Connect a phone](https://bimmervision.app/wiki/index.html#phone) · [Playback and export](https://bimmervision.app/wiki/index.html#playback) · [Google Drive backup](https://bimmervision.app/wiki/index.html#backup)

[![Exported video with four camera views, a route map, Driving View and vehicle telemetry](docs/images/exported-video-metadata.png)](docs/images/exported-video-metadata.png)

Driving View uses recorded KAFAS perception data. BimmerVision’s `perception-receiver` is based on IterioDev’s [`hmictl` tool](https://github.com/IterioDev/car-apps/blob/main/tools/iteriodev-comfort/hmictl).

## Apps in MGU Store

| App | Head unit | What it does |
| --- | --- | --- |
| **BimmerVision** | iDrive 7 | Records Surround View footage to USB and plays back clips while parked. |
| **BimmerVision Diagnostics** | iDrive 7 | Checks compatibility and camera streams, monitors active recordings, parked-car alarm and head-unit deep-sleep activity, and exports reports to USB. |
| **BimmerVision iDrive 8 Beta** | x86-64 iDrive 8 with factory Surround View | Separate experimental build. Live camera capture on iDrive 8 still needs verification. |

[Diagnostics guide](apps/diagnostics/README.md) · [iDrive 8 beta instructions](apps/idrive8/README.md) · [Release notes](RELEASE_NOTES.md)

Update each app with its matching companion through MGU Store. Updates and app removal preserve existing USB footage.

## Troubleshooting

- **No new clips or USB drive missing.** Check **USB storage** for a writable drive and free space. Try another supported USB data port. Clips appear in the library after they finish recording.
- **Missing camera views.** Compare normal driving with footage captured during a parking maneuver. If views are missing throughout a normal drive, close other apps that use the camera stream and check all four factory views in iDrive.
- **Phone can’t connect or playback is slow.** Check the phone and car connection. If Android Auto blocks access to the car-hosted player, try a shared Wi‑Fi connection or open the USB recordings directly in the web player. To test a slow transfer, park, pause recording and retry with a completed clip.

If the problem persists, include your BMW model and year, iDrive generation, BimmerVision and recorder versions, approximate date and local time, and steps to reproduce it.

Please attach the relevant `DIAGNOSTICS-BV-*.json` report from the root of your USB drive if available. For recorder logs, ZIP just the files from the time of the problem in `BimmerVision-Logs/` (iDrive 7) or `BimmerVision-iD8-Beta-Logs/` (iDrive 8 beta). **GitHub attachments are public.** Remove personal details from a copy first. Keep footage, VINs, locations, pairing codes and QR screenshots private. If unsure, use [private support](https://bimmervision.app/support/#files) with your issue number.

[Troubleshooter](https://bimmervision.app/support/) · [Full troubleshooting guide](https://bimmervision.app/wiki/index.html#troubleshooting) · [Report an issue on GitHub](https://github.com/Hexphase/BimmerVision/issues/new/choose)

## Repository and license

The stable iDrive 7 app and recorder live in `idrive/` and `recorder/`. Diagnostics and the iDrive 8 beta live in `apps/diagnostics/` and `apps/idrive8/`. MGU Store uses `mgu-repo.json` for source builds and the shared `catalog.json` on the `catalog` release for the Releases channel.

Maintainers can follow the [MGU Store publication checklist](AGENTS.md#mgu-store-publication) to update and verify the live catalog.

The project began as a way to make full-drive recording available on the developer’s own G20 using the cameras already in the car.

The BimmerVision Personal Use License covers newer Hexphase-owned additions for personal, noncommercial use. Versions 0.2.87 and earlier and third-party components retain their existing terms. See the [full license](LICENSE).

BimmerVision is an independent project with no affiliation with BMW AG. Use recording controls and playback only while parked.
