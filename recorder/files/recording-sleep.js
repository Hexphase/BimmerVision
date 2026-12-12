"use strict";

const SIGNAL_FRESH_US = 2000000;
const SLEEP_DELAY_US = 5 * 60 * 1000000;

function fresh(atUs, nowUs) {
  return Number.isSafeInteger(atUs) && atUs >= 0 && nowUs >= atUs &&
    nowUs - atUs <= SIGNAL_FRESH_US;
}

// A positive sample can only extend the preceding positive sample's window.
function continuousSince(previous, atUs) {
  return previous && Number.isSafeInteger(previous.sinceUs) && fresh(previous.atUs, atUs)
    ? previous.sinceUs : atUs;
}

function validSpeed(speed, nowUs) {
  return speed && speed.valid === true && fresh(speed.atUs, nowUs) &&
    Number.isFinite(speed.value) && speed.value >= 0 &&
    (speed.unit === "km/h" || speed.unit === "mph");
}

class RecordingSleep {
  constructor() {
    this.asleep = false;
    this.parkedSince = null;
    this.lastVerifiedAt = null;
  }

  evaluate(intent, signals, nowUs) {
    const { vehicle, gear, speed } = signals;
    if (intent.sleepRecording !== true || intent.continuous !== true) {
      this.asleep = false;
      this.parkedSince = this.lastVerifiedAt = null;
      return false;
    }
    const speedValid = validSpeed(speed, nowUs);
    // A start event can arrive and disappear between recorder polls. Only
    // consume events that occurred after this particular sleep began.
    const started = this.asleep && vehicle && vehicle.lastStartUs > this.sleptAt &&
      vehicle.lastStartUs <= nowUs;
    const inGear = gear && gear.driveSelected === true && fresh(gear.at, nowUs);
    if (started || inGear || (vehicle && (vehicle.driveReady === true || vehicle.engineActive === true)) ||
        (speedValid && speed.value > 0)) {
      this.asleep = false;
      this.parkedSince = this.lastVerifiedAt = null;
      return false;
    }
    if (this.asleep) return true;

    if (!vehicle || vehicle.validated !== true || vehicle.vehicleOff !== true ||
        !gear || gear.park !== true || !fresh(gear.at, nowUs) ||
        !speedValid || speed.value !== 0 ||
        ![vehicle.offSinceUs, gear.sinceUs, speed.sinceUs].every(
          atUs => Number.isSafeInteger(atUs) && atUs >= 0 && atUs <= nowUs
        )) {
      this.parkedSince = this.lastVerifiedAt = null;
      return false;
    }

    if (!fresh(this.lastVerifiedAt, nowUs)) this.parkedSince = nowUs;
    this.parkedSince = Math.max(this.parkedSince, vehicle.offSinceUs, gear.sinceUs, speed.sinceUs);
    this.lastVerifiedAt = nowUs;
    this.asleep = nowUs - this.parkedSince >= SLEEP_DELAY_US;
    if (this.asleep) this.sleptAt = nowUs;
    return this.asleep;
  }
}

module.exports = { RecordingSleep, continuousSince, fresh, validSpeed };
