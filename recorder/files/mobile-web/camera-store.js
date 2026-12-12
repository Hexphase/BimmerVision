/* Confirmed recording identity, independent of browser-specific view defaults. */
class CameraStore {
  static maxChanges = 32;

  constructor(fetcher, storage) {
    this.fetcher = fetcher;
    this.storage = storage;
  }

  static otherPair(pair) {
    return pair === 'frontRear' ? 'leftRight' : 'frontRear';
  }

  static valid(mapping) {
    if (!mapping || mapping.schemaVersion !== 1 || mapping.confirmed !== true ||
        !['frontRear', 'leftRight'].includes(mapping.phase0) || mapping.phase1 !== this.otherPair(mapping.phase0) ||
        typeof mapping.flipHalves !== 'boolean') return false;
    if (mapping.changes === undefined) return true;
    if (!Array.isArray(mapping.changes) || mapping.changes.length > this.maxChanges) return false;
    let previous = -1;
    for (const change of mapping.changes) {
      if (!Number.isSafeInteger(change?.atUs) || change.atUs <= previous ||
          !['frontRear', 'leftRight'].includes(change.phase0) || typeof change.flipHalves !== 'boolean') return false;
      previous = change.atUs;
    }
    return true;
  }

  static confirmed(mapping) {
    const result = {schemaVersion: 1, confirmed: true, phase0: mapping.phase0, phase1: mapping.phase1, flipHalves: mapping.flipHalves};
    if (mapping.changes !== undefined) result.changes = mapping.changes;
    if (!this.valid(result)) return null;
    if (result.changes?.length) result.changes = result.changes.map(({atUs, phase0, flipHalves}) => ({atUs, phase0, flipHalves}));
    else delete result.changes;
    return result;
  }

  static at(mapping = {}, time = 0) {
    const changes = mapping.changes;
    const atUs = Math.round(time * 1e6);
    for (let i = (changes?.length ?? 0) - 1; i >= 0; i--) {
      const change = changes[i];
      if (change.atUs <= atUs) return {...change, phase1: this.otherPair(change.phase0)};
    }
    return mapping;
  }

  static withChange(mapping, atUs, assignment) {
    const changes = (mapping.changes || []).filter(change => change.atUs !== atUs);
    const previous = this.at({...mapping, changes}, atUs / 1e6);
    if (assignment && (assignment.phase0 !== previous.phase0 || assignment.flipHalves !== previous.flipHalves)) {
      if (changes.length >= this.maxChanges) throw new Error(`A recording can have up to ${this.maxChanges} calibration changes.`);
      changes.push({atUs, phase0: assignment.phase0, flipHalves: assignment.flipHalves});
      changes.sort((a, b) => a.atUs - b.atUs);
    }
    return {...mapping, changes};
  }

  static checkpoints(duration, events = [], startUs = 0) {
    const points = new Map();
    for (let i = 0; i <= 10; i++) points.set(duration * i / 10, false);
    const transitions = new Set();
    let previousMode;
    for (const {atUs, hex, label} of events) {
      const time = (atUs - startUs) / 1e6;
      const mode = hex || label || null;
      if (mode !== previousMode && time > 0 && time < duration) transitions.add(time);
      previousMode = mode;
    }
    const times = [...transitions];
    const available = Math.min(4, times.length);
    for (let i = 0; i < available; i++) {
      points.set(times[Math.round(i * (times.length - 1) / Math.max(1, available - 1))], true);
    }
    // Fill the largest remaining gaps so checkpoints still cover the whole clip.
    while (points.size < 15 && duration > 0) {
      const ordered = [...points.keys()].sort((a, b) => a - b);
      let gap = 0, middle;
      for (let i = 1; i < ordered.length; i++) {
        if (ordered[i] - ordered[i - 1] > gap) {
          gap = ordered[i] - ordered[i - 1];
          middle = (ordered[i] + ordered[i - 1]) / 2;
        }
      }
      if (points.has(middle)) break;
      points.set(middle, false);
    }
    return [...points].sort(([a], [b]) => a - b).map(([time, modeChange]) => ({time, modeChange}));
  }

  key(id) { return 'bimmervision_confirmed_mapping_' + id; }

  async load(id) {
    let local = null;
    try { local = JSON.parse(this.storage.getItem(this.key(id))); } catch (_) {}
    if (local?.pending && CameraStore.valid(local.mapping)) return local.mapping;
    try {
      const response = await this.fetcher(`/api/v1/recordings/${encodeURIComponent(id)}/mapping.json`);
      if (response.ok) {
        const mapping = await response.json();
        if (CameraStore.valid(mapping)) return mapping;
      }
    } catch (_) {}
    const fallback = local?.mapping || local;
    return CameraStore.valid(fallback) ? fallback : null;
  }

  async save(id, mapping, {requireEcho = !!mapping.changes?.length, browserOnly = false} = {}) {
    const confirmed = CameraStore.confirmed(mapping);
    if (!confirmed) throw new Error('Check the camera assignments before saving.');
    const body = JSON.stringify(confirmed);
    let savedLocally = false;
    try {
      this.storage.setItem(this.key(id), JSON.stringify({mapping: confirmed, pending: true}));
      savedLocally = true;
    } catch (_) {}
    if (browserOnly) {
      if (!savedLocally) throw new Error('Camera assignments could not be saved in this browser.');
      return confirmed;
    }
    try {
      const response = await this.fetcher(`/api/v1/recordings/${encodeURIComponent(id)}/mapping.json`, {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      if (requireEcho) {
        const received = await response.json();
        const echoed = CameraStore.valid(received) && CameraStore.confirmed(received);
        if (JSON.stringify(echoed) !== body) throw new Error('The recording source did not confirm the calibration.');
      }
    } catch (_) {
      const error = new Error(savedLocally ? 'Camera assignments saved in this browser only.' : 'Camera assignments could not be saved. Check the connection and retry.');
      error.savedLocally = savedLocally;
      throw error;
    }
    try { this.storage.setItem(this.key(id), JSON.stringify({mapping: confirmed, pending: false})); } catch (_) {}
    return confirmed;
  }
}
if (typeof module !== 'undefined') module.exports = {CameraStore};
