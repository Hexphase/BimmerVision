<p align="center">
  <img src="docs/images/bimmervision-readme.png" alt="BimmerVision" width="600">
</p>

# BimmerVision

**Your BMW's 360° cameras. Now a continuous dashcam.**

BimmerVision brings continuous, multi-camera dashcam recording to compatible BMW vehicles running **iDrive 7 (MGU)**.

Unlike BMW's factory Drive Recorder, which saves short clips, BimmerVision continuously captures footage from your vehicle's 360° Surround View camera system and saves it **directly to a USB flash drive**.

Record your drives automatically, review all four cameras simultaneously, and export footage with detailed vehicle telemetry—all from your phone or computer.

**[Website](https://BimmerVision.App)** · **[Latest Release](https://github.com/Hexphase/BimmerVision/releases/latest)**

---

## See playback and exports

<table>
<tr>
<td width="30%" valign="top">
<a href="docs/images/playback-mobile.png"><img src="docs/images/playback-mobile.png" alt="Full-length mobile BimmerVision playback screen with four cameras, telemetry, timeline, camera selector, driving view and GPS map" width="240"></a>
<p><sub>Full mobile playback screen. Select either image to see it at its original size.</sub></p>
</td>
<td width="70%" valign="top">
<h3>Your whole drive, in one place</h3>
<p>Watch the front, rear, left and right cameras together, then choose an individual camera from the top-down vehicle selector. On mobile, the video and compact instrument bar stay pinned while you scroll through the drive timeline, camera controls, Driving view and map.</p>
<ul>
<li><strong>Follow the recording:</strong> scrub the timeline across clips, tap the video to play or pause, or double-tap either edge to skip ten seconds.</li>
<li><strong>Read the instruments:</strong> speed, detected speed limit, turn signals, steering, brake and accelerator activity stay synchronized with the footage.</li>
<li><strong>See the driving context:</strong> the metadata-based 3D view shows the blue driver vehicle, supported traffic detections, lead distance in feet, lane information and recognized road signs.</li>
<li><strong>Review the route:</strong> recorded GPS positions connect the video to its location on the map. Available details depend on the metadata captured by the car.</li>
</ul>
<p><strong>Powered by your BMW’s KAFAS camera data:</strong> Driving View is generated from the built-in KAFAS camera perception data captured in the metadata alongside your recordings, combined with recorded vehicle telemetry and GPS.</p>
<p>BimmerVision’s perception transport, <code>perception-receiver</code>, is a renamed copy of <a href="https://github.com/IterioDev/car-apps/blob/main/tools/iteriodev-comfort/hmictl"><code>hmictl</code></a>, a tool built by <a href="https://github.com/IterioDev">IterioDev</a>. It collects the BMW’s KAFAS driver-assistance data, including lane markings, detected traffic, distance to the vehicle ahead, and recognized road signs. BimmerVision saves these detections alongside the video for Basic Driving View playback and part of the Enhanced Driving View.</p>
<p>The playback design shown above is available in a browser through Connect Phone or BimmerVision Web. Local USB recordings and metadata are processed in your browser; they are not uploaded to BimmerVision.</p>
<h3>Export the footage and its context</h3>
<p>The example below is a frame from an exported video: all four camera views, the GPS map, Driving view and synchronized instrument overlays, including speed, speed limit, blinkers, steering and pedal activity. Choose the cameras and overlays you want when exporting.</p>
<a href="docs/images/exported-video-metadata.png"><img src="docs/images/exported-video-metadata.png" alt="Exported BimmerVision video showing four camera views, GPS map, 3D driving visualization, lead distance, speed limit and instrument overlays" width="640"></a>
<p><sub>Exported video with camera footage and recorded vehicle metadata.</sub></p>
</td>
</tr>
</table>

## Apps in MGU Store

Add **Hexphase/BimmerVision** as a GitHub source and select the **Releases** channel. Refresh the Store catalog. Select an app to install it with its matching companion.

| App | Head unit | Release |
| --- | --- | --- |
| BimmerVision | iDrive 7 | [0.2.140](https://github.com/Hexphase/BimmerVision/releases/tag/v0.2.140), recorder 0.2.121 |
| BimmerVision Diagnostics | iDrive 7 | [0.2.12](https://github.com/Hexphase/BimmerVision/releases/tag/diagnostics-v0.2.12), collector 0.2.12 |
| BimmerVision iDrive 8 Beta | x86-64 iDrive 8 with factory Surround View | [0.2.106 prerelease](https://github.com/Hexphase/BimmerVision/releases/tag/id8-v0.2.106), beta recorder 0.2.106 |

**Diagnose a parked car.** Open BimmerVision Diagnostics. The first item checks compatibility. Choose **Alarm trigger monitor** or **Head-unit deep sleep monitor** to start a parked capture. After returning to the car, finish monitoring in either view, review the findings, and export the report to USB. A cause can be identified only when the available logs report it. [Diagnostics instructions](apps/diagnostics/README.md)

**Pair a phone manually.** On iDrive 7, open **Phone & Transfers → Connect Phone → Pairing details** for the IP address, port and eight-digit code. The connected-device view shows transfer activity and lets you disconnect the device.

See the [release notes](RELEASE_NOTES.md) and [iDrive 8 beta testing instructions](apps/idrive8/README.md).

## Features

### Continuous 360° Recording

Turn your BMW's existing cameras into a full-time, four-channel dashcam.

- **Four-camera recording:** Capture front, rear, left, and right camera views.
- **Continuous recording:** Automatically capture your drives without manually starting a new recording.
- **Direct USB storage:** Footage is saved directly to your connected USB drive.
- **Automatic storage management:** At 5 GB of free USB space or less, the recorder deletes the oldest eligible completed clips to make room.
- **Protected recordings:** Lock important clips to prevent automatic deletion.
- **Persistent recording:** Enable recording once, and BimmerVision remembers your preference for future drives.
- **Manual control:** Pause and resume recording whenever needed.

A recording indicator in iDrive lets you know when recording is active.

![Blinking BimmerVision recording indicator in iDrive](docs/images/recording-indicator.gif)

### Recording storage

BimmerVision records directly to a USB drive. Recording to the iDrive head unit’s internal flash is unsupported because continuous video writes would rapidly wear that storage and could eventually leave the head unit unusable. USB recording keeps that write load on a replaceable drive.

### Remote Backup and horn protection

Remote Backup can upload footage from the car or from your phone. Connect your Google account in **Remote Backup** to get started.

**From the car.** Open **MGU Store** in iDrive and connect the car to Wi-Fi. The car will often rejoin that network when you start it or reopen MGU Store. In BimmerVision, enable **Auto Upload on Wi-Fi**. Car uploads can be slow, so we recommend using automatic uploads for horn-protected clips. Choose the locked-only option, which also includes drives you manually lock.

**From your phone.** Open the phone player’s **Remote Backup** manager and select the clips or drives you want to upload using your phone’s internet connection.

- Pressing the horn automatically protects the complete clips covering the 30 seconds before and after the honk, including adjacent clips when needed. Automatic backup of these protected clips requires Google Drive setup and Auto Upload to be enabled.
- The car uploads **only over Wi-Fi**, including a phone hotspot. BimmerVision never uses the car’s cellular connection. Backups can run at any speed unless **Do not backup while driving** is checked; pausing recording is a separate option and applies only while stationary.
- While your phone is connected to the car player, car-side cloud work pauses. Select **Back up current recording** or use **Remote Backup** to upload selected recordings with your phone browser and its own internet connection. Phone cellular use requires your confirmation. Keep the car tab connected and the upload window open; completion returns you to the car player.
- At [BimmerVision.app](https://bimmervision.app/), connect Google Drive to view recordings created by or explicitly authorized for BimmerVision. You can also back up local recordings after confirming the device is on Wi-Fi.

**Choose important clips first.** Unless your car has a strong Wi-Fi signal, large queues may take several sessions. A typical two-minute clip is about **300 MB**, depending on the recording. Vehicles commonly sleep around **5–15 minutes after locking**, with timing varying by vehicle and conditions. Unfinished car backups automatically resume when the car is awake and eligible Wi-Fi returns. Verified completed files are retained; an unfinished phone-uploaded file may restart when the car takes over.

Recordings and recording metadata travel directly between your device/car and your own Google Drive. They are never uploaded to BimmerVision servers, and BimmerVision developers cannot view them. You are responsible for your Google account and Drive storage limits; a full Drive pauses backup. Original USB recordings are retained after backup; normal unlocked-recording retention still applies.

### How Camera Recording Works

BimmerVision normally records all four Surround View cameras simultaneously.

However, BMW's built-in camera functions can temporarily change the video stream available to BimmerVision.

| Vehicle activity | Recorded footage |
|---|---|
| Normal driving | All four camera views |
| Reversing / Parking Assistant | Active BMW parking camera view |
| Front Wide View activated | Front wide-angle camera |
| Return to normal driving | Four-camera recording resumes |

In normal driving conditions, all four cameras are recorded. When a factory BMW camera function takes control of the camera stream, BimmerVision records the available camera view instead.

**Important:** Third-party camera applications that modify or take control of the camera stream may interfere with BimmerVision. Running other camera applications simultaneously is not recommended, as this can prevent all four views from being recorded.

### Vehicle Telemetry

BimmerVision does more than record video. It also captures supported vehicle information alongside your recordings, allowing you to reconstruct what happened during a drive.

Supported telemetry includes:

- **Vehicle speed** — Current driving speed
- **Speed limit detection** — Detected posted speed limit
- **Turn signals** — Left and right blinker activation
- **Steering angle** — Steering wheel position
- **Braking** — Brake pedal activation
- **Acceleration** — Accelerator pedal activation
- **Horn** — Horn activation
- **GPS location** — Geographic position throughout the drive
- **Date and time** — Recording timestamps
- **Forward vehicle detection** — Vehicles detected ahead and their estimated distance
- **Lane detection** — Detected road lanes and lane positioning

Telemetry availability depends on the vehicle's hardware, configuration, and accessible data signals. Not every BMW exposes every data point.

### Watch recordings in iDrive

1. Put the car in **Park** and **disable recording** in BimmerVision. Both are required for iDrive playback.
2. Open **Recordings** in BimmerVision and select a clip. Press the iDrive knob to play or pause. Turn it to seek in five-second steps.
3. In the four-camera grid, tap a camera to watch that view full screen. Tap again to return to all four cameras.

The iDrive player shows video only. To see recorded metadata such as speed, braking, turn signals, and GPS location, use **Connect Phone** in BimmerVision to open the car’s web player on your phone, or open your recording at [BimmerVision.app](https://bimmervision.app/).

### Web Playback & Video Export

Review your recordings using BimmerVision's player on your phone or computer.

**Multi-camera playback**

- View all four cameras in a synchronized grid.
- Switch between individual camera views.
- Navigate recordings using an interactive timeline.
- Review footage alongside available vehicle telemetry.
- Follow your recorded route on a GPS map.

**Customizable exports**

Choose how much information appears in your exported video.

Export options include camera selection, multi-camera layouts, timestamps, driving telemetry, and supported visual overlays.

You can create anything from a clean camera-only video to a detailed driving visualization featuring speed, steering, turn signals, GPS route information, detected lanes, and surrounding vehicles where supported.

Your footage, your choice.

---

## Compatibility & Requirements

BimmerVision requires:

- A compatible **BMW equipped with the 360° Surround View camera system**.
- **iDrive 7 with an MGU head unit**.
- **MGU Store** installed on the head unit.
- A writable **USB 3.0 or newer** flash drive formatted as **exFAT or FAT32**, connected to a supported vehicle USB port.

**A standard rear-view camera alone is not sufficient.** BimmerVision requires the multi-camera Surround View system.

**iDrive 8 has a separate experimental build.** Live camera operation still needs verification on an iDrive 8 vehicle. See the beta entry above for supported hardware and testing instructions.

Compatibility and telemetry availability may vary between BMW models and configurations.

### Is a BMW Drive Recorder Subscription Required?

BimmerVision is designed to capture the camera stream independently of BMW's official Drive Recorder recording service.

Starting with version **0.2.10**, BimmerVision requests the camera stream directly rather than relying on the official Drive Recorder recording function.

Testing has confirmed recording works with the factory Drive Recorder feature disabled.

However, the test vehicle still has an active Drive Recorder entitlement. Recording on a vehicle that has never had a Drive Recorder subscription **has not yet been physically verified**.

A factory Drive Recorder subscription is therefore not currently a confirmed requirement, but subscription-free operation cannot yet be guaranteed for every compatible vehicle.

---

## Installation

BimmerVision is installed directly through **MGU Store**.

1. Open MGU Store on your BMW.
2. Add **`Hexphase/BimmerVision`** as a source.
3. Find **BimmerVision** and select **Install**.
4. The required recorder companion installs automatically. No additional companion installation is necessary.
5. If prompted to restart iDrive to finish setup, park the vehicle and use MGU Store's restart option.

### Start Recording

1. Plug your USB 3.0 or newer flash drive, formatted as exFAT or FAT32, into your BMW.
2. Open **BimmerVision** in iDrive.
3. Select **Enable recording**.

That's it.

BimmerVision remembers your recording preference, so you won't need to launch the application and manually start recording every time you drive.

Recording automatically resumes on subsequent drives when the required cameras and USB storage are available.

You can pause recording at any time using the app.

---

## Watch Recordings on Your Phone

BimmerVision includes a browser-based player accessible directly from your phone.

No separate mobile application is required.

On supported vehicles, the player can use the existing wireless CarPlay connection. For Android, use one of the four options below.

### Connect Your Phone

1. Open **Connect Phone** in BimmerVision on your vehicle's iDrive screen.
2. Connect your phone to your BMW's Wi-Fi network.
3. Scan the QR code displayed on the vehicle's screen.
4. Open the BimmerVision player in your phone's browser.

Keep the **Connect Phone** page open in iDrive while accessing recordings.

![BimmerVision Connect Phone interface](docs/images/connect-phone.png)

### Android Auto and local network access

BMW’s Android Auto connection blocks local network access to the car-hosted player. Until a workaround is available, use one of these four methods. For the wireless methods, open **Connect Phone** in iDrive and keep that screen open while using the player.

1. **USB playback.** Stop recording, remove the USB drive from the car, and connect it directly to your phone or computer. Open the web player and select the recordings on the drive. [BimmerVision.app](https://bimmervision.app/)
2. **Car hotspot.** Enable the car’s Wi-Fi hotspot, join it from your Android phone, and scan the QR code in **Connect Phone**. Local playback works even without an active hotspot data plan.
3. **Phone hotspot (fastest wireless option).** Turn on your phone’s mobile hotspot. Open **MGU Store** and change the car’s Wi-Fi network to your phone’s hotspot. In **Connect Phone**, enable **Use the Wi-Fi network the car is connected to** and scan the displayed QR code with the same phone.
4. **Shared Wi-Fi (slowest wireless option).** Connect the car through **MGU Store** to your home Wi-Fi or another network your phone has also joined. Enable **Use the Wi-Fi network the car is connected to** in **Connect Phone**, then scan the QR code with your phone.

### Review & Manage Recordings

From your phone, you can:

- Browse recorded drives and individual clips.
- Watch synchronized multi-camera footage.
- Switch between camera perspectives.
- Navigate recordings using the playback timeline.
- Review GPS routes and available driving information.
- View drive duration and average speed.
- Lock important recordings to prevent deletion.
- Delete recordings you no longer need.
- Download and export footage.

**Playback behavior:** Each recording downloads completely before playback begins. Loading time depends on its size and the connection speed.

Clips currently being recorded appear in the library once recording of that clip has finished.

### Web Playback During Active Recording

BimmerVision prioritizes recording performance over playback and downloads.

When the vehicle is actively recording, file transfers may run more slowly to reduce USB storage contention and avoid interrupting footage capture.

For the best playback and download performance, **pause recording before reviewing or transferring large files**.

---

## Watch Recordings on Your Computer

BimmerVision recordings can also be reviewed directly from the USB drive.

1. Safely remove the USB drive from your BMW.
2. Connect it to your Windows PC or Mac.
3. Visit **[BimmerVision.App](https://BimmerVision.App)**.
4. Open your BimmerVision recordings.
5. Review, manage, or export your footage.

The computer player supports reviewing synchronized camera footage and associated vehicle information.

You can also access the [BimmerVision Web Player on GitHub Pages](https://hexphase.github.io/BimmerVision-Web/).

---

## USB Storage Management

BimmerVision manages recordings directly on your USB flash drive.

Open **USB storage** in the iDrive application to view:

- Connected USB storage information
- Used and available storage space
- Total recording count
- Number of protected recordings
- Recording and storage management controls

![BimmerVision USB storage management](docs/images/usb-storage.png)

### Automatic Recording Cleanup

When the USB drive fills up, BimmerVision automatically removes the oldest **unlocked** recordings to make room for new footage.

**Locked recordings are never deleted by automatic cleanup.**

This allows continuous recording without requiring you to manually clear storage after every drive, provided sufficient space remains available.

### Protecting Important Recordings

Press **Options** on a highlighted or playing clip in the iDrive **Recordings** menu to lock it. You can also lock recordings through the connected phone player.

Locked recordings are protected from automatic storage cleanup and the app's bulk erase operation.

To delete unlocked footage, select **Erase all unlocked recordings** in the USB storage menu and confirm the action.

Removing or updating BimmerVision does not erase existing recordings stored on your USB drive.

### Safely Removing Your USB Drive

To prevent corruption or incomplete recordings:

1. Pause recording.
2. Open **USB storage**.
3. Wait for the **Safe to Remove** status.
4. Disconnect the USB drive.

Avoid disconnecting storage while recording is active.

---

## Important Limitations

### Camera Stream Availability

BimmerVision records the camera stream made available by the vehicle.

If BMW's factory reversing, parking, or camera preview functions change the active camera stream, the recording may temporarily switch away from the normal four-camera view.

Other third-party applications that access or manipulate the same camera stream may also cause interruptions or unexpected recording behavior.

For reliable four-camera recording, avoid running competing camera applications.

### Vehicle Data Availability

Vehicle telemetry depends on the signals available from each BMW model and configuration.

Features such as lane detection, surrounding vehicle visualization, detected speed limits, and GPS overlays require corresponding vehicle data.

Unavailable values will not be fabricated.

### Recording & Playback Performance

Camera capture and recording take priority over viewing, downloads, and exports.

Playback and transfers may be intentionally slower while recording is active to reduce the risk of dropped frames or interrupted recording.

---

## Diagnostics & Troubleshooting

Starting with **BimmerVision 0.2.36**, diagnostic logs are written to the connected USB drive while recording is enabled.

Logs are stored in:

`BimmerVision-Logs/`

This folder is located alongside the main `BimmerVision` recordings directory.

Diagnostic information includes recording health, failures, and CPU utilization.

For privacy, diagnostic logs do not include raw location telemetry or phone-pairing credentials.

BimmerVision automatically rotates app-owned logs with a combined storage limit of **64 MiB**.

Diagnostic logs are preserved when recordings are erased.

### Reporting an Issue

If you encounter a recording problem, please include:

1. Your BMW model and model year.
2. Your iDrive and BimmerVision versions.
3. A description of the issue and what was happening when it occurred.
4. The approximate date and time of the incident.
5. A ZIP archive of your `BimmerVision-Logs` folder, if available.

Report problems through [GitHub Issues](https://github.com/Hexphase/BimmerVision/issues).

---

## Updates

BimmerVision and its required recorder companion are updated together through MGU Store.

For rollback, retain the previous versions of both packages and reinstall them together.

Existing recordings on your USB drive are preserved through application updates and removal.

---

## License

Future Hexphase-owned additions distributed under the BimmerVision Personal Use License are for personal, noncommercial use. Redistribution, resale, and other commercial use of those additions require written permission from Hexphase. You may share the official download link. Version 0.2.87 and earlier retain their original terms, as do third-party components. [Full license](LICENSE)

## Disclaimer

BimmerVision is an independent project and is not affiliated with, endorsed by, or supported by BMW AG.

This software interacts with vehicle camera systems and is intended for compatible hardware. Behavior may vary depending on vehicle configuration and software versions.

Always prioritize safe driving. Do not interact with recording controls, playback, or video displays while driving.

### About The Dev

Located in the United States, I’m a Full Time Student, with a Day job as an Analyst working on building and maintaining internal applications at a services company. My G20 is my primary Vehicle replacing my F30, Over the past few years i’ve taught myself a lot about BMW’s and cars overall, as someone who is very into the Tech world it was very disappointing to me to see the lack of features and support from BMW for our vehicles, From day one seeing my 360 Cameras i was surprised by the lack of constant recording available especially seeing vehicles like the Teslas have it natively and have for years while BMW only offers up to 40 second recordings and with a paid subscription or one time license! When i saw that the iDrive 7 & 8 Headunits had root access i knew there must be a way to obtain constant recordings of the 360 cameras, but i wanted to make sure if i built an application to do it, that it would feel native, that it wouldn’t be packed full of useless features that nobody needs or never work right, and that you could rely on it without it slowing down your headunit. I’ll continue to do that because it’s what i want for my own car. I’ve tested out some features here and there but haven’t been happy with some of the performance and reliability of those features so they never made it to the public. I’m sure with time we’ll learn so much more about these vehicles and the technology inside and how we can mold them to fit our lives in the modern day while preserving the experience we bought the car for.

---

**BimmerVision — Every camera. Every drive.**

### Repository and release layout

The root `mgu-repo.json` declares every app and companion for MGU Store source builds. Stable iDrive 7 sources are in `idrive/` and `recorder/`. Diagnostics and iDrive 8 have independent projects under `apps/diagnostics/` and `apps/idrive8/`.

Each app has a versioned GitHub release with its own packages and Store icon. Generate the combined catalog from those exact release assets with `node scripts/store-catalog.js <stable-assets> <diagnostics-assets> <id8-assets>`. Save the result as the root `catalog.json` and upload the same file as `catalog.json` on the existing `catalog` release after the versioned assets are available. The Releases channel reads that shared index.
