"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const main = require("../recorder/files/main");
const recording = require("../recorder/files/recorder");
const { VehicleState } = require("../recorder/files/backup-vehicle-state");
const { Telemetry } = require("../recorder/files/telemetry");
const { ParkedPlayback } = require("../recorder/files/parked-playback");

function child() {
  const c = new EventEmitter();
  c.stdin = new EventEmitter();
  c.stdin.write = () => true;
  c.stdin.end = () => {};
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.kill = signal => {
    c.signalCode = signal;
    c.emit("exit", 0, signal);
  };
  return c;
}

test("recording sleep finalizes an active clip and respects backup pause after vehicle wake", async t => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bv-main-sleep-")));
  const media = path.join(temp, "media");
  const drive = path.join(media, "USB");
  const hardware = path.join(temp, "hardware.json");
  fs.mkdirSync(drive, { recursive: true });
  fs.writeFileSync(hardware, JSON.stringify({ uid: process.getuid(), hardwareTest: true, adapterVerified: true }));

  const tick = setTimeout;
  t.mock.method(global, "setTimeout", (fn, ms, ...args) =>
    tick(fn, ms === 250 || ms === 500 ? 1 : ms, ...args));
  const base = recording.nowUs();
  let now = base;
  t.mock.method(recording, "nowUs", () => now);
  let telemetry, playback, vehicle, receiver, service;
  t.mock.method(Telemetry.prototype, "connect", async function () { telemetry = this; });
  t.mock.method(ParkedPlayback.prototype, "listen", async function () { playback = this; });

  let parked = false;
  let captureAllowed = true;
  let backupPaused = false;
  let sequence = 0;
  const intent = { continuous: true, sleepRecording: true, transfer: { visible: false } };
  const backup = {
    status: () => ({
      configured: true, pending: backupPaused, autoUpload: true, pauseRecording: true,
      stationaryPermitted: true, wifi: { eligible: true }, state: "Preparing",
    }),
    cancel() {}, start() {}, async close() {},
  };
  function receiveCameraPacket() {
    const p = Buffer.alloc(22);
    p.write("CAMP");
    p.writeUInt32LE(14, 4);
    p[8] = 128;
    p[9] = 224;
    p.writeUInt16BE(++sequence, 10);
    p.writeUInt32BE(sequence, 12);
    p.writeUInt32BE(1, 16);
    p[20] = 101;
    p[21] = 136;
    receiver.stdout.emit("data", p);
  }
  function receiveVehicleSamples() {
    if (!vehicle || !telemetry || !playback) return;
    now += 1000000;
    vehicle.receive("condition", { controlBasePartialNetworks: parked ? "KOM_PARKEN_BN_IO" : "KOM_FAHREN" });
    vehicle.receive("engine", {
      statusCombustionEngineDrive: parked ? "MOTOR_STEHT" : "MOTOR_LAEUFT",
      statusMotorDrive: "KEIN_E_MINUS_MASCHINE_VERFUEGBAR",
    });
    telemetry.take({ kind: "speed", name: "vehicleSpeed" }, { speed: 0, speedUnit: "km/h" }, now);
    playback.gear = { park: parked, at: now, sinceUs: base };
    if (receiver && !receiver.signalCode && captureAllowed) receiveCameraPacket();
  }
  async function until(predicate) {
    const deadline = Date.now() + 10000;
    while (!predicate()) {
      assert.ok(Date.now() < deadline, "recorder transition timed out");
      await new Promise(resolve => tick(resolve, 5));
    }
  }
  t.after(async () => {
    try { if (service) await service.stop(); }
    finally { fs.rmSync(temp, { recursive: true, force: true }); }
  });
  service = await main.start({
    root: path.resolve(__dirname, "../recorder/files"), configFile: hardware,
    ramRoot: path.join(temp, "ram"), preferencesRoot: path.join(temp, "preferences"),
    cacheDir: path.join(temp, "cache"), backup,
    controls: { async read() { receiveVehicleSamples(); return { ...intent }; }, async write() {} },
    usbAdapters: {
      mediaRoot: media, readMounts: () => "/dev/fake " + drive + " vfat rw 0 0",
      deviceIdentity: () => "usb", linkSpeed: () => 480, remount: false,
      space: async () => ({ total: 1e9, free: 1e9, used: 0 }),
    },
    createDriveState() {
      vehicle = new VehicleState({ nowUs: () => now });
      vehicle.start = () => {};
      return vehicle;
    },
    spawnReceiver: () => receiver = child(), spawnCamera: child, spawnPerception: child, spawnMirror: child,
  });
  await until(() => service.status().activeId);
  parked = true;
  await until(() => service.status().state === "Recording asleep" && !service.status().finalizing);
  assert.equal(service.status().recordingEnabled, true);
  assert.equal(service.status(true).recordingTransferActive, false);
  const bundle = path.join(drive, "BimmerVision");
  const saved = fs.readdirSync(bundle, { withFileTypes: true })
    .filter(file => file.isDirectory() && fs.existsSync(path.join(bundle, file.name, "manifest.json")))
    .map(file => JSON.parse(fs.readFileSync(path.join(bundle, file.name, "manifest.json"), "utf8")));
  assert.ok(saved.some(clip => clip.complete && clip.stopReason === "parked-sleep"));

  captureAllowed = false;
  backupPaused = true;
  parked = false;
  await until(() => !service.status().recordingPausedForSleep && service.status().recordingPausedForBackup);
  assert.equal(service.status(true).recordingTransferActive, false);
  backupPaused = false;
  captureAllowed = true;
  await until(() => service.status().activeId);
  assert.equal(service.status(true).recordingTransferActive, true);
});
