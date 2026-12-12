# Mobile backup and recording controls

The iDrive 7 and iDrive 8 recorder changes are ready. The mobile sync work below is pending. The existing iPhone app has a Continuous recording switch in BMWSettings.swift. Keep that control and make Pause and Enable easy to find on the vehicle screen.

## Connection and sync

1. After authenticated pairing or reconnect, fetch `GET /api/v1/settings` over the existing native TLS session. Use the bearer token and pairing proof from the settings client. Also refresh on foreground and after changes in iDrive. Browser sessions cannot manage car preferences.
2. Check for the new fields individually. Older recorders may also advertise `carSettingsVersion: 1`. If fields are missing or the top-level `backupMethodSelected` is false, preserve the current phone preference. New cars suggest Mobile App by default. Existing car Google accounts default to iDrive Wi-Fi.
3. When `backupMethodSelected` is true, use `values.backupMethod` and `values.autoBackupLockedBMW` for this vehicle. Selecting `mobile` explicitly turns on **Automatically back up locked BMW recordings**. An explicit off stays off on reconnect. Selecting `idriveWifi` disables automatic mobile backup for this car. Never write these choices into another vehicle's settings. The current phone key is global, so add a vehicle-specific override keyed to the verified pairing identity before applying sync.
4. In NativeRecordings.swift, connect the existing toggle to a single-setting PATCH. In PlayerApp.swift, use the same vehicle preference for automatic work, including shortcuts and background starts. Reuse the existing scheduling path after sync if Google Drive is authorized. Keep Google sign-in and cellular consent separate. Never exchange Google credentials with the car.
5. Treat the returned snapshot as authoritative. On HTTP 409 refresh and show the conflict. On 401 or 403 restore the authenticated session. Do not replay stale phone defaults on reconnect. Changing methods in iDrive preserves the car account and queue, pauses the car worker in mobile mode, and turns off Wi-Fi auto upload. Returning to Wi-Fi can resume manual work. Automatic Wi-Fi uploads need explicit re-enabling.

## Settings contract

Send one change per `PATCH /api/v1/settings`. For example, pause recording with the following body and use true to enable it again.

```json
{"schemaVersion":1,"changes":{"recordingEnabled":false}}
```

| Field in values | Meaning |
| --- | --- |
| backupMethod | One of `mobile` and `idriveWifi`. Selecting mobile also enables the locked-recording preference. |
| autoBackupLockedBMW | Boolean in mobile mode. No Google account on the head unit is required. |
| recordingEnabled | Persistent recording intent. Use live status for asleep, temporary backup pause, waiting for stream and finalizing. |
| sleepRecording | Sleep after five minutes parked with engine off and resume on drive readiness, engine start, Drive or Reverse selection, or motion. Door unlock alone is unverified. |
| selectedDriveId | Opaque ID from drives. Honor canSelectDrive. |
| continuousPhone, localWifi, tailscaleEnabled | Continuous phone access, shared Wi-Fi and Tailscale access. Local Wi-Fi requires an open visit or continuous access. |
| widgetLockOnTap | Tap the widget to lock a recording. |
| autoUpload, pauseRecording, doNotBackupWhileDriving, onlyLockedDrives | Car Wi-Fi settings. Require iDrive Wi-Fi and backupConfigured. Changing pauseRecording also requires autoUpload. |

Vehicle settings are distinct from individual clip locks, account sign-in, phone enrollment and destructive operations. Use the existing recording lock API for clip changes.

## Acceptance checks for the mobile release

- Reconnect to two cars with different methods. Confirm neither overwrites the other.
- Enable mobile backup in iDrive and confirm locked recordings queue on the phone only once after sign-in. Turn the toggle off on the phone and verify iDrive and the next reconnect stay off.
- Switch to iDrive Wi-Fi and verify the phone stops scheduling automatic copies. Verify switching back preserves the car queue.
- Pause and enable from the phone. Verify the iDrive switch updates, the active clip finalizes and a fresh clip starts. Check the missing-drive and temporary-sleep cases.
