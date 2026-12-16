# BimmerVision for iDrive 8

Run these commands from `apps/idrive8` with Python 3, Node 20 or newer, tar and unzip available.

```sh
node --test tests/*.test.js
python3 scripts/build-id8-usb.py /tmp/bv-id8
```

The builder uses a temporary staging directory. It leaves the pinned Store package and production catalog unchanged. Each ZIP has its own local MGU Store catalog. No upload or publication occurs.

* **x86_64** bundles the current experimental recording app and its matching recorder for compatible Intel head units with factory Surround View. Direct Google device sign-in requires separate provisioning. Live camera capture remains unverified.
* **arm64-check** contains a standalone JavaScript app with distinct identifiers. It requires a working BMW Online App Platform (OAP), its Node SDK, Remote HMI and a compatible installer. The app reports the Node runtime architecture and checks standard paths for the AVB bridge. A visible library alone cannot confirm camera access. A missing library can also mean the app sandbox hides it. No camera, recording, playback, network transfer or cloud functions are enabled.

For a parked bench test with MGU Store already available, extract the appropriate ZIP and copy its mgu-repo directory to the USB root. Select the USB source and verify the package title. On ARM64, launch BimmerVision ARM64 Check and press Test iDrive controller or touch. Verify that the counter increases. The emulator's current MGU22 image lacks OAP and MGU Store, so the package cannot be launched there.

The recorder requires an ARM64 camera receiver and a replacement for the Intel Media SDK playback helper. The Wi-Fi launcher and archive addon also ship as x86-64 ELF files. Validate the platform services and native dependencies on ARM64 before enabling the recorder. Keep the existing x86-64 runtime guard in place.
