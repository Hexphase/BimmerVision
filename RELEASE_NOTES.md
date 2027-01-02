# BimmerVision 0.2.157 for iDrive 7

**iDrive 7 · BimmerVision 0.2.157 + Recorder 0.2.142**

Home and the widget now keep showing **Recording** during ordinary buffering while video is being saved. Brief delays no longer trigger a USB speed warning.

- **Recording buffer nearly full** appears at 75% buffer usage. A chime follows only if the buffer stays at or above 75% for two seconds.
- A buffer warning no longer delays a dropped video alert. Recording interruptions and drive errors still trigger alerts.
- Recording Health still shows the live queue and frame rates.

Park and pause recording before updating through MGU Store or installing the USB package. Recorder 0.2.142 and optional Diagnostics 0.2.16 are unchanged. This update passed automated tests. In-car verification is pending.

# BimmerVision 0.2.156 for iDrive 7

**iDrive 7 · BimmerVision 0.2.156 + Recorder 0.2.142**

The car’s web player now offers the [mobile app](https://bimmervision.app/mobile/) on Home and in the connected drive list. iPhone and iPad users can open the App Store directly. Android users can join the beta. Dismiss either suggestion to hide both for the rest of the tab session.

Playback, pairing and recording behavior are unchanged. Park and pause recording before updating through MGU Store. Optional Diagnostics and Collector remain at 0.2.16.

# iDrive 7 recording health and reliability 0.2.155

**iDrive 7 · BimmerVision 0.2.155 + Recorder 0.2.141**

### Highlights since 0.2.149

- **14.9% lower CPU usage** across seven measured BimmerVision processes.
- **~12.3% of total head-unit CPU** for all BimmerVision apps and tools while recording at **~30 FPS**.
- **67% less time to clear the USB backlog** in simulated storage stalls.
- Improved camera activation, ownership and sleep/wake recovery.
- Automatic attempts to restore the four-camera view when a parking view gets stuck.
- Frozen video, missing frame and recording failure detection.
- Automatic video receiver recovery.
- New Recording Health screen and drive history.
- Standard ADAS recording, including blind-spot alerts and ultrasonic sensor reports where supported.
- 10% USB free-space target and warning grace periods of 30 seconds at startup and 10 seconds during recording.
- 90-second USB speed test with a progress bar.
- Expanded CPU, RAM and recording diagnostics.
- Updated built-in web player.
- BMW Wi-Fi backup waits until recording is switched off and the current clip is saved.
- CPU usage notices on first phone pairing and each browser connection.

**Before upgrading**, park and pause recording. Lock or export important clips first. The new free-space target is bounded between 5 and 16 GB on drives larger than 5 GB, so older unlocked clips may rotate sooner.

CPU figures are from one parked BMW. The 90-second comparison used builds 0.2.152 and 0.2.153. The full-suite reading is from 0.2.153. Results vary by vehicle and workload.

# iDrive 7 player and recording diagnostics 0.2.150

Install **BimmerVision 0.2.150** with **recorder 0.2.136** on iDrive 7 while parked. The USB ZIP includes installation instructions and optional [Diagnostics 0.2.15](https://github.com/Hexphase/BimmerVision/releases/tag/diagnostics-v0.2.15). iDrive 8 is unchanged.

- **Car-hosted player** — Browse drives, filter locked recordings and use the updated camera calibration and Driving View controls. Supported browsers can play recordings over the car’s local HTTP connection without internet access. Online map layers still need internet access.
- **Update notices** — Home and Drives show a dismissible card when a newer app release is available. Playback stays clear. The check uses the installed iDrive app version. Touch navigation no longer leaves a blue outline around headings and back buttons.
- **USB and CPU diagnostics (#15)** — The USB speed test runs for 90 seconds with a live progress bar. The recorder logs CPU and memory use for accessible apps and tools alongside write queue depth and storage delays. iDrive shows the likely source of slowdowns.
- **Camera recovery (#9)** — If a recognized parking or panoramic view persists in Drive above 50 km/h or beyond 250 metres of estimated travel, the recorder can request the four-camera view up to three times. Retries stop if the gear or camera view changes or telemetry goes stale. The recorder checks for confirmation from the camera.

Camera recovery was tested with recorded data and simulated responses. Confirmation on affected cars is still pending. This update cannot recover camera views missing from existing clips.

# iDrive 7 camera recovery 0.2.149

Install with recorder 0.2.130. Optional Diagnostics 0.2.15 shows the estimated forward distance, which threshold triggered a check, and the camera state after reconnecting.

For issue #9, the recorder refreshes its camera control connection when a known parking or panoramic view persists in Drive above 50 km/h or beyond 250 metres. The video recorder stays running. These thresholds use the highest G42 PDC/Top View settings listed by [BimmerCode](https://bimmercode.app/vehicles/g42/).

BimmerVision requests the four-camera view after BMW releases the camera. If BMW keeps reporting parking ownership, the recording can still show that view. This change has been tested with recorded data and simulated camera responses. In-car confirmation is pending. iDrive 8 is unchanged.

# iDrive 7 telemetry 0.2.148

Install the app with recorder 0.2.129. Diagnostics 0.2.14 is optional. This iDrive 7 release includes the camera recovery watchdog, passive recording monitor, adaptive transfers, revised backup menu, five-minute sleep option, locked clips and persistent recording previews.

The recorder stores timestamped telemetry fields when BMW publishes valid samples. The car-hosted web player and exports show accelerator position and experimental braking levels. In Diagnostics, open **Recorder, USB and parked history → Active recording monitor** to capture a session while the app is closed.

| Field | Meaning |
|---|---|
| acceleratorPositionPct | Actual accelerator pedal position in percent. The original on/off field remains available. |
| driverBrakeCode, brakeStage | Raw driver braking status and experimental relative level 0–3. Levels are ordinal. No hydraulic pressure units or percentage are inferred. |
| selector, gear | P, R, N or D and the forward gear number when supplied. |
| transmissionProgram | S or M when explicitly reported. This can remain absent on some cars. |
| driveMode, driveModeRaw | Driving experience and BMW mode identifier. Sport driving mode does not imply transmission program S. |
| headlights, lowBeams, highBeams | Either beam active, dipped beam, and main beam including flashes. Running lights alone do not count as headlights. |

New metadata omits unavailable gear and lighting signals and expires old samples. Earlier recordings cannot recover new fields. Motion can flag persistent camera ownership but never forces the factory camera to switch. iDrive 8 remains at its existing beta.

# BimmerVision multi-app release

- **BimmerVision 0.2.140 for iDrive 7** pairs with recorder 0.2.121. This release includes the split-screen home and storage views, recording widget, manual phone pairing, live session status, faster browser catalog, adaptive transfers and per-device disconnect controls.
- **BimmerVision Diagnostics 0.2.12 for iDrive 7** adds top-level alarm and deep-sleep monitors. A shared parked capture records available head-unit evidence for both views. Finish the session to review findings or export a USB report.
- **BimmerVision iDrive 8 Beta 0.2.106** has separate app and recorder IDs restricted to ID8. The beta targets x86-64 head units with factory Surround View. Live recording on iDrive 8 still requires vehicle verification.

The root Store catalog includes all three apps and their matching tool dependencies. Each release has its own GitHub tag and downloadable artifacts.

# BimmerVision 0.2.105

Update BimmerVision and BimmerVision Recorder to **0.2.105** in MGU Store.

- Fixed a phone transfer bug that could stall downloads near 1% and prevent viewing saved videos while recording was enabled. You can now open a completed clip in the phone app or car-hosted web player while the car continues recording.
- The iDrive Remote Backup menu now recommends BimmerVision Web for backups and advises enabling in-car backup only when parked near fast Wi-Fi. The note stays visible after setup.

## BimmerVision 0.2.104

Update BimmerVision and BimmerVision Recorder together in MGU Store. Both components are version **0.2.104**.

- Recording uses less CPU. In separate parked tests on one BMW G20, the recorder and its camera and sensor helpers averaged 40% of one CPU core, down from 65% on 0.2.97. Both versions recorded about 2,010 video packets per second with zero application-reported drops.
- When the factory parking view closes, BimmerVision can request the four-camera recording view as soon as it detects the release.
- At 5 GB of free USB space or less, recording can continue by removing the oldest eligible completed clips. Locked recordings and clips needed to play another recording are protected.
- Remote Backup stays idle until setup, an upload, or another backup task needs it. Background Wi-Fi checks stop when backup has no work.

If another program changes recordings or lock files while the USB drive stays mounted, the counts shown in iDrive can remain stale until the drive is remounted. The recorder rechecks clip protection before automatic deletion.

## BimmerVision 0.2.97

Install the BimmerVision app and recorder service together through MGU Store. Both are version **0.2.97**.

- With the car in Park and recording disabled, open **Recordings** in iDrive. Browse up to ten clips per page and select one to play. The list uses dashboard time.
- Press the iDrive knob to play or pause. Turn it to scrub in five-second steps. The highlighted marker shows the seek position while you turn.
- During four-camera playback, tap a camera to enlarge it. Tap again to return to all four.
- Press **Options** on a highlighted or playing recording to lock, unlock, or delete it. Unlock a protected recording before deleting it.

## BimmerVision 0.2.91

Install the app and recorder service together through MGU Store. Both are version **0.2.91**.

- The in-car web player opens your car recordings automatically. You can also choose Google Drive or a USB folder.
- The player loads the recording list faster and exports higher-quality video. Recordings made with this release use the head unit’s display time for timestamps.
- Camera startup and recorder write handling have been updated.
- The About screen credits IterioDev for hmictl, bundled as the renamed perception-receiver metadata tool.

## BimmerVision 0.2.87

Install both the app and recorder service at **0.2.87** through MGU Store.

- Connect the phone player through the Wi-Fi network the car has joined, including a phone hotspot.
- Check USB write speed and see recording-health feedback in iDrive.
- Choose a camera view when exporting recordings.

See the [README](README.md) for USB recording, Android playback options, and Google Drive backups from the car or phone.

## BimmerVision 0.2.78 — Remote Backup and horn protection

BimmerVision now includes **Remote Backup through Google Drive**, with automatic Wi-Fi uploads from the car and selected uploads from your phone. View your saved BimmerVision Google Drive recordings at [BimmerVision.app](https://bimmervision.app/).

- **Protect a moment with the horn:** automatically locks the complete clips covering 30 seconds before and after a honk, even across clip boundaries. With Google Drive connected and Auto Upload enabled, protected clips can also back up automatically. The locked-only option includes horn-protected clips.
- **Manage recordings in iDrive:** browse the newest drives first and lock important drives. Remote Backup shows the queue, per-drive progress, time remaining, recent completions and storage errors.
- **Choose your upload conditions:** the car uploads only over Wi-Fi, including phone hotspots, and never uses vehicle cellular. Uploads are allowed at any speed unless “Do not backup while driving” is checked. “Pause Recording During Remote Backup” pauses recording only while stationary during eligible backup work.
- **Manage backups from your phone:** add recordings or whole drives, remove queued items and view status/history. While the phone player is connected, car-side cloud work pauses. Phone uploads use the phone browser and its own internet, with explicit confirmation before cellular use. A persistent upload screen shows progress, recordings remaining and estimated completion; successful completion returns to the car player.
- **Updated players:** clearer mobile recording rows, direct “Back up current recording” actions, an accessible More menu, immediate Google sign-in feedback and reliable timeline transitions. Playback continues to download each recording fully before opening it.

## Before you back up

Back up **important clips first**, especially unless your car has a strong Wi-Fi signal. A typical two-minute clip is about **300 MB**; size varies. Vehicles commonly sleep about **5–15 minutes after locking**, depending on the vehicle and conditions, so large uploads may not finish before sleep.

Incomplete car backups resume automatically when the car is awake and eligible Wi-Fi returns. Verified completed files are kept; a partially uploaded phone file may restart when the car takes over. Keep the original car tab connected and the phone upload window open during phone uploads.

You are responsible for your Google account and Google Drive storage limits. Full remote storage pauses backup. BimmerVision’s Drive viewer shows files created by or explicitly authorized for BimmerVision. Local website uploads require confirmation that your device is on Wi-Fi.

**Privacy:** recordings and recording metadata go directly from your car/device to your own Google Drive. They are never uploaded to BimmerVision servers, and BimmerVision developers cannot see them. Browsers process recordings and metadata locally for playback.

Install **app and recorder 0.2.78 together** through MGU Store. Existing recording preferences are preserved. Recorded-drive timestamps use explicitly labeled UTC unless a local display timezone is configured.

Validation: 482 car tests and 285 website tests pass. Homepage layouts were checked at 320, 390 and 1280 pixels. The preceding 0.2.77 build’s phone upload, progress and return flow was confirmed on the test vehicle; the additional fresh-account setup fix and release provisioning were checked locally. This publication does not install 0.2.78 on the test vehicle.
