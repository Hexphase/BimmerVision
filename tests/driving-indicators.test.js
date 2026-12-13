'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');

for (const base of ['../recorder/files/mobile-web', '../apps/idrive8/recorder/files/mobile-web']) {
  const {BvrParser, StreamingBvrParser} = require(base + '/bvr-parser');
  const {BimmerVisionPlayer} = require(base + '/player');
  for (const Parser of [BvrParser, StreamingBvrParser]) {
    test(base + ' ' + Parser.name + ' renders independent pedals, Hold and lighting across seeks', () => {
      const element = () => ({
        flags: {}, ownerSVGElement: {setAttribute() {}}, setAttribute() {},
        get classList() { return {toggle: (name, value) => { this.flags[name] = value; }}; },
        get style() { return {setProperty: (name, value) => { this[name] = value; }}; }
      });
      const brakePedal = element(), gasPedal = element(), status = element();
      const gear = {}, mode = {};
      status.querySelector = selector => selector === '.gear' ? gear : mode;
      const player = Object.assign(Object.create(BimmerVisionPlayer.prototype), {
        hud: {brakePedal, gasPedal},
        drivingView: {stage: {querySelector: () => status}}
      });
      const parser = new Parser(new ArrayBuffer(0));
      const record = (atUs, values) => ({atUs, fields: Object.fromEntries(
        Object.entries(values).map(([key,value]) => [key, {value}]))});
      parser.telemetryRecords = [
        record(1000000, {brake:true, brakeStage:2, acceleratorPositionPct:37, selector:'D',
          gear:5, driveMode:'Eco Pro', highBeams:true, lowBeams:true}),
        record(2000000, {brake:false, brakeHoldActive:true, highBeams:true}),
        record(3000000, {brake:true, accelerator:true})
      ];
      const seek = t => player._updateInstruments(parser.getTelemetryAtTime(t, 0));
      seek(1);
      assert.equal(brakePedal['--level'], 2/3);
      assert.equal(gasPedal['--level'], .37);
      assert.equal(gear.textContent, 'D5');
      assert.equal(mode.textContent, 'Eco Pro');
      assert.ok(status.flags['low-on'] && status.flags['high-on']);
      seek(2);
      assert.ok(brakePedal.flags.holding);
      assert.equal(brakePedal['--level'], 0);
      assert.equal(gear.textContent, '');
      assert.ok(!status.flags['low-on'] && status.flags['high-on']);
      seek(3);
      assert.ok(status.hidden && !brakePedal.flags.holding);
      assert.equal(brakePedal['--level'], 1);
      assert.equal(gasPedal['--level'], 0);
      assert.ok(gasPedal.flags['pedal-active-gas']);
      seek(1);
      assert.equal(gear.textContent, 'D5');
      seek(0);
      assert.ok(status.hidden);
      seek(6);
      assert.equal(brakePedal['--level'], 0);
      assert.ok(!gasPedal.flags['pedal-active-gas']);
    });
  }
}
