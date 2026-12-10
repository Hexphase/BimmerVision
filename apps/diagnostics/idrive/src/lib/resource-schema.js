'use strict';

var ISSUE = 9;
var DURATION = 15 * 60 * 1000;
var MAX_BYTES = 3 * 1024 * 1024;
var RECORDING_METRICS = [
  'packets', 'videoPackets', 'writtenVideoPackets', 'videoBytes', 'queuedBytes',
  'applicationDroppedPackets', 'nativeReceiverDrops', 'sequenceGaps',
  'observedSequenceGaps', 'writeErrors', 'writeCalls', 'writeUs', 'maxWriteUs',
  'syncCalls', 'syncUs', 'maxSyncUs'
];
var CAMERA_STATES = ['observed', 'requested', 'released', 'yielding', 'unavailable', 'snapshot'];
var CAMERA_DETAILS = ['observed', 'requested-mosaic', 'restored', 'other-owner',
  'malformed', 'unknown-mode', 'stale', 'snapshot-fresh', 'snapshot-missing'];
var EVENTS = ['receiver-start', 'receiver-stop', 'receiver-exit', 'malformed-camp', 'camp-overflow', 'wrong-view-mark'];
var MOTION = ['stationary', 'moving', 'unavailable'];
var MEMORY = ['totalBytes', 'availableBytes', 'usedBytes', 'swapTotalBytes', 'swapUsedBytes'];
var ROLES = ['recorder', 'icam-readout', 'rtp-receiver', 'oap-controller', 'init', 'system-bus', 'journal', 'wifi'];

function uint(value, max) {
  return Number.isSafeInteger(value) && value >= 0 && value <= max;
}
function object(value, fields, optional) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(function (key) { return fields.indexOf(key) !== -1; }) &&
    (optional || fields.every(function (key) {
      return Object.prototype.hasOwnProperty.call(value, key);
    }));
}
function list(value, max, valid) {
  return Array.isArray(value) && value.length <= max && value.every(valid);
}
function count(value) { return uint(value, Number.MAX_SAFE_INTEGER); }
function nullableCount(value) { return value === null || count(value); }
function pct(value) {
  return value === null || (Number.isFinite(value) && value >= 0 && value <= 100);
}
function triplet(value) {
  return value === null || (list(value, 3, function (byte) { return uint(byte, 255); }) && value.length === 3);
}
function resource(value) {
  if (value === null) return true;
  return object(value, ['cpuPct', 'memory', 'visiblePids', 'readPids', 'unreadPids', 'oapRegistryAvailable', 'oapApps', 'processes']) &&
    pct(value.cpuPct) && object(value.memory, MEMORY, true) &&
    Object.keys(value.memory).every(function (key) { return count(value.memory[key]); }) &&
    nullableCount(value.visiblePids) && count(value.readPids) && count(value.unreadPids) &&
    typeof value.oapRegistryAvailable === 'boolean' &&
    list(value.oapApps, 64, function (app) {
      return object(app, ['slot', 'processes', 'cpuPct', 'rssBytes', 'cpuMeasured', 'rssMeasured']) &&
        uint(app.slot, 65535) && count(app.processes) && pct(app.cpuPct) && nullableCount(app.rssBytes) &&
        count(app.cpuMeasured) && count(app.rssMeasured);
    }) &&
    list(value.processes, 128, function (proc) {
      return object(proc, ['slot', 'oap', 'role', 'cpuPct', 'rssBytes']) &&
        uint(proc.slot, 131072) && (proc.oap === null || uint(proc.oap, 65535)) &&
        (proc.role === null || ROLES.indexOf(proc.role) >= 0) && pct(proc.cpuPct) && nullableCount(proc.rssBytes);
    });
}
module.exports = { resource: resource, count: count };
