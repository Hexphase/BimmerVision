# BimmerVision Camera Diagnostics 0.2.16

While parked, open BimmerVision Diagnostics. **Check car compatibility** is the first item. Choose **Alarm trigger monitor** or **Head-unit deep sleep monitor** to record the next parking session. Both views use the same capture, so you can compare alarm events, suspend evidence and recorder activity.

**Camera diagnostics** includes the guided stuck parking-view test, stream checks and optional previews. **Recorder, USB and parked history** includes live status, resource checks and recent history.

The stream and resource tests save DIAGNOSTICS-BV logs in the USB root. Wait for Saved before removing the drive. A live-monitor count of zero means that traffic was unavailable to the app. A recorded stream can contain several camera views. Use the original recording to confirm the image layout.

## Monitor an active recording on iDrive 7

While parked, choose **Recorder, USB and parked history → Active recording monitor → Start 30-minute monitor**. Use the watchdog recorder build for camera details. Close Diagnostics and use BimmerVision normally. No guided tests or camera button sequences are required. After parking, reopen the monitor, stop it if needed and choose **Export report to USB**. Wait for the saved message and use normal safe removal. The USB root will contain a DIAGNOSTICS-BV file ending in RECORDING and a random suffix.

The collector saves one private session locally for up to 30 minutes or 3.5 MB. Starting a replacement requires confirmation. A collector restart stops the session and retains complete rows for export. Each second includes recorder heartbeat age, clip ID, packet and write counters, USB and pause indicators, speed, accelerator position, experimental braking stage and raw driver braking code, gear, transmission program, drive mode, light states, camera state age and recent changes when available. App process count, resident memory and cumulative CPU ticks are sampled every ten seconds. The report excludes video, GPS, pairing data and account credentials. Share only with a trusted recipient.

A parking-moving alert indicates a reported parking or side view during sustained motion. It cannot confirm the displayed image or whether the driver closed the camera screen. With the updated iDrive 7 recorder, the speed or distance threshold prompts a fresh camera read. BimmerVision waits for OFF before requesting the four-camera view and requires a subsequent getter to return `323207` before taking ownership. The report separates parking rechecks, stale reader restarts, attempts, confirmations, intervening views, unconfirmed requests, read timeouts and transport errors. The `stillOff` count tracks requests where a fresh read still showed the original OFF state after the confirmation deadline. A `service-unavailable` event means the helper could not reach XView3D. A missing confirmation alone cannot establish that the ECU rejected the request. Recording sleep and wake, clock or data gaps, and a confirmed view returning to OFF have separate counters or events. A verified profile means at least one complete video frame was recorded after confirmation. Check footage separately for all four views. The report is JSON for troubleshooting, separate from the guided clip inspector format.

## Inspect a recording you already have

1. On your computer, unzip the kit and open **Camera-Clip-Inspector.html** in a current Safari, Firefox, Chrome or Edge browser. It runs offline.
2. Choose **capture.bvr** inside the affected clip folder on your recording USB (BimmerVision → clip folder → capture.bvr). Pick the original BimmerVision recording. A converted MP4 contains different information. If you have one, add a clip from before the problem or after the panoramic-button cycle.
3. Review the same clip in your usual BimmerVision player. In the inspector, choose **Add a playback observation**. Enter the seconds into the clip, what the picture actually shows and, if available, the separate player label. The inspector shows the last recorded observation and how old it was at that point. Include one point after the factory display was closed. If the player's label or crop seems wrong, mention the player/version and what the original full frame shows.
4. Select **Save evidence JSON** and send the resulting **camera-evidence.json** to the developer. The app processes the files locally. The export contains timing, clip IDs, camera-state events and counts. Video, GPS, account details and unrelated telemetry stay out of the export.

## Install the parked test

Use a BMW iDrive 7 MGU with BimmerVision and the existing MGU Store installed. The collector uses the camera-state reader shipped with the BimmerVision Recorder; the case was reported on recorder 0.2.117 and 0.2.114. An unavailable reader is recorded as a gap.

1. From the unzipped kit, copy **mgu-repo/bv-camera-diagnostics** into **mgu-repo** at the top of the USB drive. Create mgu-repo if needed. Keep your existing recordings and other source folders. The resulting path is **mgu-repo/bv-camera-diagnostics/catalog.json**.
2. While parked, open **MGU Store → USB**. Choose **BimmerVision Diagnostics 0.2.16** and install with **BimmerVision Diagnostics Collector 0.2.16**. If the Store lists them independently, install both. The collector requires mgu-deploy 0.8.18+ and mgu-updater 0.8.45+. The normal BimmerVision app and recorder can stay installed.
3. Open **BimmerVision Diagnostics** from the iDrive app list. For the test, connect exactly one writable USB drive, the one used for recording, with at least 2 MiB free for the report plus normal recording capacity. If you used a separate installation stick, remove it first using the usual safe-removal procedure.

Choose **How to test and share logs** under **Parking / car-wash view test** to read the guide in iDrive.

## Run the parked test

Keep the vehicle stationary in Park for the entire test. Use the physical parking-view button. There is no driving or reversing step. If the factory camera shows a black image or a malfunction warning, end the test when you can safely return to Diagnostics. That partial run is useful.

1. Close the factory camera screen, enable normal BimmerVision recording, and choose **Test: Parking view**. Select **Start parked capture**. Leave the display closed during the 15-second baseline.
2. At the prompt, open the factory parking view for about 10 seconds, then close it. Return to Diagnostics and choose **Confirm factory view closed**. This marks when you returned; the actual screen closure happened just before the mark.
3. Leave the display closed for 20 seconds. At the panoramic prompt, optionally cycle the panoramic button on and off once, return and choose **Confirm panoramic on then off**. Leave the screen closed for the final 20 seconds. Choose **Finish and save** if you skip this comparison. Use **Stop: black image or warning** if applicable.
4. Wait for **Saved**. Follow BimmerVision’s normal safe-removal procedure for the recording drive. Open the dated **BV-Camera-…** folder. Send **summary.txt** and **report.json**. If the run lost power or the USB disconnected, send **timeline.jsonl** from the partial folder if present.
5. For the strongest evidence, also load **report.json** into the desktop inspector. It lists the clip folders observed during the run. Load their **capture.bvr** files, review the visible layout at the indicated times, then export **camera-evidence.json**. You can send these three small files without sharing recordings.
6. If needed, make a separate run with **Test: Car-wash view**. To check the recorder-off case, turn recording off before starting, select **Parking with recording off**, open and close the factory view at the prompt, then re-enable recording and confirm in Diagnostics. Each run writes a new folder. A main recording may contain no camera events while recording is disabled.

If recording never gets stuck while parked, send the report and inspect an existing affected drive recording at home. A parked run cannot rule out an issue that happened on the road.

## Reading the evidence

| Evidence in the same interval | What to investigate |
| --- | --- |
| The owner closed the screen. The live getter still reports parking ownership while video writes advance. | Compare the exact three-byte states before and after the panoramic cycle. Check which release transition the recorder actually sees. |
| The live getter reports idle; no mosaic request appears in the matching clip. | Check startup settling, observation freshness, retry timing and whether camera-control metadata was being recorded. Some repeat requests are silent in 0.2.114. |
| A mosaic request appears, but subsequent fresh observations still show parking. | Inspect the interval between request and observation. A sent request establishes intent only. |
| Both sources report mosaic, but the owner sees parking in playback. | Compare the full encoded frame at that timestamp with the player's view label and crop. This can separate an upstream video-source mismatch from playback presentation. |
| The owner reports a black screen and packet or write counters stop advancing. | Check recorder enablement, USB readiness, backup pause, sequence gaps, drops and errors around the mark. |
| The getter is unavailable, a clip lacks events, counters reset, or a phase was skipped. | Treat that part of the run as inconclusive. Preserve the raw timestamps and the available comparison phases. |

The live client reads ICAM.XView3D current state once per second and expires responses after 2.5 seconds. Short transitions can fall between polls. The recorder status freshness limit is 6 seconds. The two clients observe the same camera service. The clip inspector checks camera metadata CRCs and counts video record headers. It does not decode pixels or validate the video payload. A clip ID match and the head unit’s monotonic clock align user marks and recorded events. The event table preserves raw state, request target and restore target. A snapshot represents the recorded state at a segment boundary. No state change within a clip may legitimately yield only one snapshot. Runs stop automatically after four minutes. The collector checkpoints a local USB journal about every five seconds and on phase transitions.

## Existing evidence and verification

To remove the two diagnostic components, use MGU Store’s Installed page. The source archive includes the build script and regression checks. Use Python 3 to run **build.py** and Node.js 20+ to run **check.js** on a development computer. On-car JavaScript targets the head unit runtime. The BimmerVision MIT notices are included in both component packages.

## Parked recording, alarm indicator or unexpected full boot

Write down the local date, time and timezone when you locked the car, noticed the indicator or alarm, and returned. Note whether the recording USB and an OBD adapter were connected. Close diagnostics before locking. After returning, choose **Recorder, USB and parked history → Parked recording / alarm / restart → Export recent parked history**. Share the timestamped PARKED-HISTORY JSON and your times. The export reads existing USB manifests and recent recorder logs. Each boot number represents one observed Linux kernel boot. Missing records leave a gap in coverage. An alarm cause or vehicle wake source requires independent vehicle evidence.

## Sleep monitor

While parked, choose **Head-unit deep sleep monitor → Start deep sleep monitoring** or **Alarm trigger monitor → Start alarm monitoring**. Close Diagnostics, leave the recording setup as you normally use it, and lock the vehicle. Write down the date, timezone, lock time, first alarm or unusual indicator time, return time, and whether an OBD adapter was attached. On return, open either monitor, finish monitoring, view the findings, then export to your recording USB. Share the SLEEP-MONITOR JSON with those observations.

The collector samples existing head-unit clocks, kernel wake-source counters and recorder status once per awake minute. It keeps the session on internal storage, survives collector restarts, and normally closes at 24 hours. It checks kernel power messages at session and collector boundaries. It sends no camera or vehicle queries. Unflushed samples can be lost if power is cut. A boot change, Linux suspend and a recorder restart are distinct observations. An alarm trigger or vehicle-wide sleep state needs separate evidence.

## Check car compatibility

Choose the first Diagnostics item, **Check car compatibility**, while parked. The check reads the platform and firmware, installed apps, recorder enrollment, camera controller, writable recording media, recorder write counters and a short sample of recorded RTP frames. Choose **View check details** or **Save report to recording USB**. Compatible requires evidence of live recording on a supported head unit. Not compatible requires a confirmed unsupported platform. A missing recorder, inactive stream, disconnected USB or unavailable field can give Unable to determine. A composite stream can contain multiple physical camera views.

## Alarm trigger evidence

Sleep monitor also checks recent local journal messages during each awake sample and when finishing. In the exported report, alarmEvidence lists recognized explicit anti-theft activation messages, their timestamps, the logging process or service, and the trigger when named. Each scan covers up to the latest 512 entries for its interval. Read limitedOrUnavailable before interpreting a quiet timeline. If the alarm ECU keeps its trigger history private, include the observed alarm time and obtain the vehicle alarm event memory through service diagnostics.
