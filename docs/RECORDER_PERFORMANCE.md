# Recorder performance checks

The CPU changes apply to both the iDrive 7 and x86-64 iDrive 8 recorders. The current capture settings, ADAS subscriptions, frame watchdog, write thresholds and sync policy remain in place.

- After a split receiver packet, resume parsing complete packets in the original chunk. Only synchronous consumers can borrow a buffer. The recorder still owns a copy before the callback returns.
- Read plain RTP headers from the archived bytes. The full parser still validates extension, CSRC and padding cases. Skip repeated H.264 fragment work only on well-formed middle fragments after retaining the metadata prefix. Track complete pictures at both input and output.
- Reuse one bounded write buffer and release completed queue entries without moving the entire backlog on every batch. Wait for all bytes of each write before reusing the buffer.
- Construct fresh telemetry snapshots directly, keeping field order, units, capture time and validity semantics. Compute the same CRC over eight bytes per step in the JavaScript fallback. The native Linux encoder stays unchanged.

## Reproduce the comparison

Run from a checkout with the candidate changes. Supply paths to the same recorder variant in two checkouts. Use an idle development computer with sufficient temporary space. For iDrive 8, substitute both corresponding `apps/idrive8/recorder/files` paths.

```sh
node scripts/benchmark-recording.js ../baseline/recorder/files 20 6 recorder/files
node --test tests/recorder-optimization.test.js
```

The benchmark creates synthetic H.264 packet structures, telemetry and ADAS events. For iDrive 7 it also feeds simulated perception notifications. It uses a temporary recording folder and synthetic USB guard. It does not run the camera receiver, hardware sensor observers, phone server, actual USB mount checks or UI.

Pass zero warms both implementations. Later passes alternate which runs first. The output reports user plus system CPU milliseconds for the recording process. Exclude pass zero and compare the sums using the same number of runs. Verification runs outside the timed section. All data after the initial record must match byte for byte, including the record timestamps, metadata and checksums. The first record contains random identifiers.

Synthetic tests cannot measure total head-unit CPU utilization or establish that an individual camera sees a useful picture. A drive comparison should also check incoming and saved frame rates, queue growth, write and sync delays, ADAS samples and skips, receiver restarts and locked clip integrity under comparable loads.

## Background work and recording helpers

During recording the `running-apps` diagnostic includes an optional `helpers` object keyed by role. The receiver and ADAS observer run on both variants. The iDrive 7 build can also report perception, camera control, mirror and horn polling, and the short-lived camera degradation probe. A process must be running during the scan to appear. The camera, mirror and perception roles share the same executable. The recorder associates each with its own child handle.

- `cpuPercent` measures one logical core as 100%. A first sample, restarted helper or missing counter gives a null reading. A missing role cannot establish zero CPU usage.
- `rssBytes` includes shared pages. Do not add RSS across processes to estimate physical RAM. Use proportional set size (PSS) from the system when comparing a process group.
- The existing application scan runs about every 30 seconds and uses one read buffer per scan. A helper may also appear within a UID group. Keep these views separate when adding up costs. The record contains no child command lines or PIDs.
- Live vehicle state and horn protection continue while recording is stopped. Full snapshots for the archive are created when the recorder accepts events. The observer retains just the notification needed by each proxy. The same cleaned values count against the same IPC byte limit.
- The phone server streams static assets with backpressure and checks their size without loading the body for HEAD. It skips static lookups for API requests and avoids a duplicate wireless interface lookup during a steady visit. Pairing and lease timing stay unchanged.
- Every USB guard reopens the live mount table. A 32 KiB scratch buffer handles common tables, with a full read of any remainder. Path checks still inspect each component in order and validate the live device and descriptor before writing.

Run the additional comparison on a development machine using two iDrive 7 recorder directories.

```sh
node scripts/benchmark-recorder-resources.js ../baseline/recorder/files recorder/files 12
node --test tests/recorder-resources.test.js
```

Exclude pass zero. Times are process CPU microseconds per workload. The fixtures exercise idle notifications, perception pipe parsing, synthetic ADAS callbacks, a 320-process scan, directory and descriptor checks, 30 seconds of simulated background phone polling, and static HEAD plus API lookups. The scan buffer count and bytes are cumulative allocations for one scan. The descriptor size is the serialized discovery inventory of a synthetic catalog. Neither measure is a live heap or RSS reading.

The test does not run native helper binaries, TLS, actual network transfers, live vehicle interfaces, Linux mount enumeration or USB media. Compare user plus system CPU, PSS, incoming and saved frame counts, packet drops, ADAS skips and write delays on the same head unit under comparable loads before drawing conclusions about the whole recorder.
