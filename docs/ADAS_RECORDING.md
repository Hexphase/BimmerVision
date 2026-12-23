# Driver-assistance data in BimmerVision recordings

The iDrive 7 recorder 0.2.138 and x86-64 iDrive 8 beta recorder 0.2.143 automatically listen for available driver-assistance notifications during video recording. They do not require a USB marker. The observer can run for the full recording session, including after 30 minutes. Removing an old `BV-ADAS-BETA.txt` file has no effect on these versions.

### Which signals can be present?

| Signal family | Examples |
| --- | --- |
| Parking and nearby objects | Driver and passenger side ultrasonic object reports, left and right side-protection distances, rear parking distances, and two supported front-distance notifications |
| Following distance | Keep-distance object reports and parameters |
| Warnings and assistance | Cross-traffic alert status, mirror alerts, side-collision and lane warnings, traffic lights, drive-off reminders and collision assistance status |

The recorder uses the notification interfaces exposed by each head unit. A subscription can be available even when the car sends no measurements. An absent event is not evidence of an empty road or an inactive warning. These reports do not provide raw radar or ultrasonic waveforms. The separate iDrive 7 mirror indicator and front-camera perception paths are unchanged. The iDrive 8 observer has been tested with simulated signals only.

### How to check a drive

1. Download an original recording ZIP and open `metadata.jsonl`. The original USB file `capture.bvr` also contains the time-stamped events. A rendered MP4 may show selected overlays and does not contain the full event log.
2. Look for `event.type` equal to `adas-value`. Each row has an `atMonotonicUs` timestamp in microseconds. The event identifies its BMW service, signal, source interface, topic and value. Use the clip's start time to calculate the offset. For example, `statusCrossTrafficAlert` reports a system state. Its presence alone does not establish that an alert fired.
3. Check `manifest.json` for `adas.samples`, per-signal counts in `adas.signals`, and reported skips in `adas.skipped`. A missing summary may indicate an older or recovered recording. The observer carries source status across clip boundaries and never re-dates a previous measurement.
4. Use `adas-source`, `adas-scan-complete`, `adas-heartbeat`, `adas-error` and `adas-end` to distinguish a silent source from an unsupported or interrupted observer. Health diagnostics store observer counters separately from the sensor values.

### Resource limits

The observer is a separate read-only process. It attempts up to 24 subscriptions per session launch, prioritizing known parking and assistance signals. It filters sensitive fields, coalesces repeated data and limits messages to 32 KiB per second. Under heavy USB backlog the recorder can skip additional observations to protect video. Reported skips reflect delivery pressure and exclude normal sampling and duplicate filtering.

Observer failures have an independent retry delay of 30 seconds to five minutes. If the BMW notification transport is missing, video can continue without the extra data. Original downloads and backups include the recorded metadata. Review it before sharing a clip.
