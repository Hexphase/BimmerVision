# Recording Health on iDrive 7

Open **BimmerVision → Recording Health**. Three short rows show status and camera view, incoming and saved frame rates, and USB queue and CPU use. Turn the knob to **Details**, press it and choose **Overview**, **Video timing**, **Cameras**, **Receiver** or **USB & system**. The readings change in place. Returning from history keeps the selected section.

With a USB drive connected, select **Drive health history** and choose a drive by date and time. The summary shows checked, flagged and unchecked clips, gaps and time with limited coverage. Drives recorded before quality tracking show **No health data for this drive**. The lock control protects all completed clips in the selected drive. History is unavailable while the recorder is under storage pressure or the drive is busy with a speed test or deletion.

## Reading the screen

- **In** counts complete H.264 pictures assembled from the incoming RTP stream after the parser obtains picture headers and a recovery point. **Saved** counts pictures parsed after successful file writes. The two rates use a rolling window of about five seconds. A write can still be waiting for filesystem synchronization.
- **Recording** requires recent complete pictures, writes and a current recorder heartbeat on the updated app and recorder. The widget can show a quality warning even while the recorder is saving video. Older recorder versions only provide packet and write information.
- **Mosaic** describes the reported view. A single composite stream cannot prove that all four lenses work. A sustained drop in concurrently observed RTP sources is a separate warning. A limited view while moving at 15 km/h or more for 10 seconds also raises a warning. A stationary parking view can be intentional.
- **Possible frozen video** means compressed samples repeat for five seconds. A stationary scene can produce this warning. A stalled RTP timestamp for three seconds is a separate failure. No continuous image decoding is required.
- A dash means a measurement is unavailable. The camera fault probe reads top, side and recorder fields when supported. The raw recorder code has no assumed meaning. CPU and USB pressure can coincide. The readings alone cannot prove the cause.

## Recovery behavior

| Observation | Response |
| --- | --- |
| Three seconds without complete frames | Check incoming and saved frames, receiver status, camera readback and USB progress. Stop showing healthy recording when saved pictures are stale. |
| Five seconds without input in a confirmed recorder view | Restart the video receiver alone if the queue is small and there is no indication of blocked storage. Keep the active clip and camera controller. |
| OFF, stale camera state, parking, crash recording or another view | Leave activation to the camera controller. The frame watchdog issues no camera commands. |
| Write or sync pending for three seconds, or excessive queue growth | Pause optional work, limit background reads and avoid restarting the receiver for storage delays. |
| Repeated recovery attempts | Back off from 10 seconds to two minutes for input failures. Unexpected process exits use a separate one to 60 second delay. Thirty seconds of stable delivery resets escalation. |
| Recording resumes after an interruption | Require three seconds of sustained frame delivery before clearing the watchdog failure. Notifications have their own grace period. |

The initial interruption alert allows 20 seconds for startup. After healthy recording, interruption alerts normally wait five seconds from the unhealthy state. Repeated alerts are rate limited. A missing recovery frame is flagged after 15 seconds of packets without a recovery point.

## Saved clips and diagnostic logs

Each normally finalized clip stores a `quality` summary. The recorder checks the archive header and size and verifies checksums on sample records at the first recovery point and last video packet. A sampled check cannot guarantee full playback. Flagged clips remain available. Older clips and recovered tails without quality measurements are unchecked.

A gap is the measured interval between complete recorded pictures when that interval exceeds one second. Startup and the final tail can also contribute. Times bracket missing footage and include normal frame spacing. Each manifest retains up to 64 intervals in monotonic microseconds and totals across all detected intervals.

The USB **BimmerVision-Logs** directory contains the following records when the logger is attached.

- `health` records every five seconds include video timing, CPU, memory, I/O wait, USB queue, write and sync latency, and camera outcomes.
- `incident-start`, `incident-sample` and `incident-end` share a serial within a logging session. Use the sample's `atMs` for the original observation time. The in-memory history covers up to 60 seconds before a trigger at about one sample per second. Related events can extend the 30-second follow-up window.
- `appSampleMs` links a sample to the most recent `running-apps` record by `sampleMs`. The asynchronous scan runs about every 30 seconds. It is limited to readable processes and reports unknown third-party apps by UID. Short spikes can fall between samples.

An early shutdown, log rotation, a full log queue, or an unavailable USB drive can leave a partial incident. The recorder does not store video frames in the incident history.

## USB storage

**Protect important clips before upgrading.** On a drive already close to capacity, the recorder gradually reclaims extra space from the oldest eligible completed clips. USB Storage displays the target in GiB. The policy uses 10% of the mounted volume, with a minimum of 5 decimal GB and a maximum of 16 decimal GB. Volumes of 5 GB or smaller retain their previous exclusion from automatic deletion. On a 123 GB volume the target rises from 5 GB to 12.3 GB, equivalent to roughly 40 minutes of recording at 3 MB/s.

Above 5 GB, extra cleanup runs only while saving video and attempts at most one removal per 30 seconds. The existing five-second space checks can reclaim space faster below 5 GB. Cleanup defers while the recorder is under pressure, except at 512 MiB free or less. This exception changes the timing only. Locked clips, active recordings, clips in use and clips needed by retained successors remain protected. If there are no eligible clips, free space can remain below target.

A new write starts a one-second timer. A backlog of at least 1 MiB allows the writer up to three seconds from the first dirty write before requesting a checkpoint. A stalled operating system call can still delay completion. Catch-up batches can contain up to 768 records within the existing 1 MiB byte limit. The writer flushes once ready data drains after a slow sync. Clip rollover and stop still force a final sync. The application queue stays at 64 MiB by default.

The iDrive 7 recorder temporarily limits downloads and defers backup and overview work when a pending write or flush lasts a second and at least 2 MiB is queued. The three-second stall warning remains separate. Health samples add the running totals and peaks below.

| Field | Meaning |
| --- | --- |
| `slowSyncCount` | Completed syncs taking at least 1 second |
| `maxBacklogBytes` | Peak bytes in the application write queue, including batches in progress |
| `maxCatchUpUs` | Longest elapsed time from a slow sync returning with queued data until no complete batch remains ready to write |

The speed test measures timed 4 MiB blocks. The iDrive 7 test runs for 90 seconds. The iDrive 8 beta retains its short test. A stall is a complete block cycle taking 2 seconds or more, including preparation and checks. A long cycle can lower the rating even if average throughput is high. The estimate assumes video arrives at 3 MB/s and each block becomes durable after synchronization. Catch-up measures how long subsequent blocks take to clear a simulated deficit. A pending result means the test ended with an outstanding deficit. Actual clip throughput and the device’s internal cache may differ.

## Short USB delays

While saved frames stay current, Home and the widget continue to show **Recording** during ordinary buffering. Recording Health shows the live USB queue, and the recorder can slow transfers to protect capture. A growing queue alone cannot tell you whether the flash drive is too slow.

At 75% of the recording buffer, Home and the widget show **Recording buffer nearly full**. The app waits for two continuous seconds at or above that level before it chimes. The warning clears when the queue falls below 75%. This percentage refers to the recorder's memory buffer, separate from the free space on the drive.

If the recorder cannot confirm that it is saving video, the screen can show **Buffering video** during the first 30 seconds after the first write or the first 10 seconds of a later backlog. That grace period ends early at 75% buffer usage or after 10 seconds without a video write. Dropped video, write errors, missing cameras, a disconnected drive and an offline recorder have separate alerts.
