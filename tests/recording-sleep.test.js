"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");

function parked(now, since = 0) {
  return {
    vehicle: { validated: true, vehicleOff: true, offSinceUs: since },
    gear: { park: true, at: now, sinceUs: since },
    speed: { valid: true, value: 0, unit: "km/h", atUs: now, sinceUs: since },
  };
}

test("sleep is opt-in and requires five continuous minutes of verified Park and engine off", () => {
  const { RecordingSleep } = require("../recorder/files/recording-sleep");
  const policy = new RecordingSleep();
  const intent = { continuous: true };
  const evaluate = (now, input = parked(now)) => policy.evaluate(intent, input, now);
  for (let now = 0; now <= 301e6; now += 1e6) assert.equal(evaluate(now), false);
  intent.sleepRecording = true;
  for (let now = 302e6; now < 602e6; now += 1e6) assert.equal(evaluate(now), false);
  assert.equal(evaluate(602e6), true);
});

test("an interruption between samples or a stale signal restarts the five-minute timer", () => {
  const { RecordingSleep } = require("../recorder/files/recording-sleep");
  const policy = new RecordingSleep();
  const intent = { continuous: true, sleepRecording: true };
  const evaluate = (now, input = parked(now)) => policy.evaluate(intent, input, now);
  for (let now = 0; now < 300e6; now += 1e6) assert.equal(evaluate(now), false);
  assert.equal(evaluate(300e6, { ...parked(300e6), speed: { ...parked(300e6).speed, sinceUs: 299.9e6 } }), false);
  for (let now = 301e6; now < 599e6; now += 1e6) assert.equal(evaluate(now), false);
  assert.equal(evaluate(599e6, { ...parked(599e6), gear: { park: true, at: 596e6, sinceUs: 0 } }), false);
  for (let now = 600e6; now < 900e6; now += 1e6) assert.equal(evaluate(now), false);
  assert.equal(evaluate(900e6), true);
});

test("signal loss cannot wake a sleeping recorder, and explicit Pause still wins on verified wake", () => {
  const { RecordingSleep } = require("../recorder/files/recording-sleep");
  const intent = { continuous: true, sleepRecording: true };
  const wake = { vehicle: { driveReady: true } };
  for (const manuallyPaused of [false, true]) {
    const policy = new RecordingSleep();
    for (let now = 0; now < 300e6; now += 1e6) assert.equal(policy.evaluate(intent, parked(now), now), false);
    assert.equal(policy.evaluate(intent, parked(300e6), 300e6), true);
    assert.equal(policy.evaluate(intent, {}, 301e6), true);
    assert.equal(policy.evaluate(intent, { vehicle: { operatingMode: "KOM_WOHNEN" } }, 302e6), true);
    assert.equal(policy.evaluate({ ...intent, continuous: !manuallyPaused }, wake, 303e6), false);
    assert.equal(policy.evaluate(intent, parked(304e6), 304e6), false);
  }
});

test("vehicle state reports engine-off continuity and requires fresh positive drive readiness", () => {
  const { VehicleState } = require("../recorder/files/backup-vehicle-state");
  let now = 1e6;
  const state = new VehicleState({ nowUs: () => now });
  const condition = mode => state.receive("condition", { controlBasePartialNetworks: mode });
  const engine = status => state.receive("engine", {
    statusCombustionEngineDrive: status, statusMotorDrive: "KEIN_E_MINUS_MASCHINE_VERFUEGBAR",
  });
  const speed = () => ({ valid: true, value: 0, atUs: now });
  condition("KOM_PARKEN_BN_IO");
  engine("MOTOR_STEHT");
  assert.equal(state.snapshot(speed()).offSinceUs, 1e6);
  now = 1.1e6;
  engine("MOTOR_LAEUFT");
  now = 1.2e6;
  engine("MOTOR_STEHT");
  assert.equal(state.snapshot(speed()).offSinceUs, 1.2e6);
  now = 1.3e6;
  condition("KOM_FAHRBEREITSCHAFT_HERSTELLEN");
  assert.equal(state.snapshot(speed()).driveReady, true);
  now = 4e6;
  assert.notEqual(state.snapshot(speed()).driveReady, true);
});

test("sleep ignores stale movement and resumes on fresh movement or engine start", () => {
  const { RecordingSleep } = require("../recorder/files/recording-sleep");
  const intent = { continuous: true, sleepRecording: true };
  for (const wake of [
    { speed: { valid: true, value: 1, unit: "km/h", atUs: 301e6 } },
    { vehicle: { engineActive: true } },
  ]) {
    const policy = new RecordingSleep();
    for (let now = 0; now <= 300e6; now += 1e6) {
      policy.evaluate(intent, parked(now), now);
    }
    assert.equal(policy.evaluate(intent, {
      speed: { valid: true, value: 1, unit: "km/h", atUs: 298e6 },
    }, 301e6), true);
    assert.equal(policy.evaluate(intent, wake, 301e6), false);
  }
});

test("fresh sleep status suppresses interruption notices while stale status still warns", () => {
  const { RecordingHealth } = require("../idrive/src/recording-health");
  const health = new RecordingHealth();
  const intent = { continuous: true };
  health.update({
    state: "Recording", activeId: "clip", heartbeatMonotonicUs: 1e6,
    metrics: { lastVideoWriteMonotonicUs: 1e6 },
  }, intent, 1000);
  const asleep = heartbeatMonotonicUs => ({
    state: "Recording asleep", recordingPausedForSleep: true, heartbeatMonotonicUs,
  });
  assert.equal(health.update(asleep(10e6), intent, 10000), null);
  assert.equal(health.update(asleep(30e6), intent, 30000), null);
  assert.equal(health.update(asleep(30e6), intent, 38000), null);
  assert.equal(health.update(asleep(30e6), intent, 44000).kind, "interrupted");
});

test("speed samples record movement and unknown speed even between policy polls", () => {
  const { Telemetry } = require("../recorder/files/telemetry");
  const telemetry = new Telemetry();
  const source = { name: "vehicleSpeed", kind: "pace" };
  const sample = (speed, at) => telemetry.take(source, { speed, speedUnit: "km/h" }, at);
  sample(0, 1000000);
  sample(0, 1250000);
  assert.equal(telemetry.sleepSpeed.sinceUs, 1000000);
  sample(0.1, 1300000);
  sample(0, 1350000);
  assert.equal(telemetry.sleepSpeed.sinceUs, 1350000);
  telemetry.take(source, null, 1500000);
  sample(0, 1550000);
  assert.equal(telemetry.sleepSpeed.sinceUs, 1550000);
});

test("a brief start between polls wakes capture in Park even with no new speed sample", () => {
  const { VehicleState } = require("../recorder/files/backup-vehicle-state");
  const { RecordingSleep } = require("../recorder/files/recording-sleep");
  const intent = {continuous:true, sleepRecording:true};
  for (const [kind,signal] of [
    ["engine",{statusCombustionEngineDrive:"MOTOR_STARTET"}],
    ["engine",{statusCombustionEngineDrive:"MOTOR_LAEUFT"}],
    ["engine",{statusMotorDrive:"E_MINUS_MASCHINE_IST_ELEKTRISCH_FAHRBEREIT_ODER_BEREITS_AKTIV"}],
    ["condition",{statusConditionVehicle:"FAHRBEREITSCHAFT_HERSTELLEN"}]
  ]) {
    let now = 0;
    const state = new VehicleState({nowUs:()=>now}), policy = new RecordingSleep();
    for (;now<=300e6;now+=1e6) policy.evaluate(intent,parked(now),now);
    assert.equal(policy.asleep,true);
    assert.equal(policy.evaluate(intent,{vehicle:{lastStartUs:200e6}},now),true);
    state.receive(kind,signal);
    now+=100000;
    state.receive(kind,{});
    assert.equal(policy.evaluate(intent,{vehicle:state.snapshot(null)},now),false);
    assert.equal(policy.evaluate(intent,parked(now),now),false);
  }
});

test("a fresh Drive or Reverse selection wakes the recorder before motion",()=>{
  const {RecordingSleep}=require("../recorder/files/recording-sleep");
  const policy=new RecordingSleep(), intent={continuous:true,sleepRecording:true};
  for(let now=0;now<=300e6;now+=1e6) policy.evaluate(intent,parked(now),now);
  assert.equal(policy.evaluate(intent,{gear:{park:false,at:304e6}},304e6),true);
  assert.equal(policy.evaluate(intent,{gear:{driveSelected:true,at:300e6}},304e6),true);
  assert.equal(policy.evaluate(intent,{gear:{driveSelected:true,at:304e6}},304e6),false);
});

test("vehicle feeds recover after repeated startup failures and stale subscriptions",async()=>{
  const {VehicleState}=require("../recorder/files/backup-vehicle-state");
  let now=1e6, attempts=0, shutdowns=0;
  const callbacks=[];
  const state=new VehicleState({nowUs:()=>now,someip:{async buildProxy(){
    if(++attempts<=6) throw Error("unavailable");
    return {async init(){},async subscribe({onReceive}){callbacks.push(onReceive);},async shutdown(){shutdowns++;}};
  }}});
  state.profile=()=>({});
  for(let i=0;i<4;i++) await state.connect();
  assert.equal(callbacks.length,2);
  now+=12e6;
  state.snapshot(null);
  await state.connect();
  assert.equal(shutdowns,0);
  state.snapshot({valid:true,value:0,atUs:now});
  await state.connect();
  assert.equal(shutdowns,2);
  callbacks[1]({statusCombustionEngineDrive:"MOTOR_LAEUFT"});
  assert.equal(state.snapshot(null).engineActive,false);
  callbacks[3]({statusCombustionEngineDrive:"MOTOR_STARTET"});
  assert.equal(state.snapshot(null).engineActive,true);
  await state.close();
});
