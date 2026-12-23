"use strict";
var https = require("https");
var fs = require("fs");
var crypto = require("crypto");
var browser = require("./browser");
var pack = require("./pack");
var fileIO = require("./io");
var RecordingReadBudget = require("./recording-read-budget").RecordingReadBudget;
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Only these user-owned HTTPS sites can connect directly to the car API.
var HOSTED_ORIGINS = ["https://hexphase.github.io", "https://bimmervision.app"];
function failure(status, text) {
  var e = new Error(text);
  e.statusCode = status;
  return e;
}
function equal(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  var x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function secret() {
  return crypto.randomBytes(32).toString("hex");
}
function code() {
  var n;
  do {
    n = crypto.randomBytes(4).readUInt32BE(0);
  } while (n >= 4200000000);
  return ("00000000" + String(n % 100000000)).slice(-8);
}
function fingerprint(cert) {
  var pem = String(cert);
  var match =
    /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(pem);
  if (!match) throw new Error("TLS PEM certificate required");
  return crypto
    .createHash("sha256")
    .update(Buffer.from(match[1].replace(/\s/g, ""), "base64"))
    .digest("hex");
}
var phones = require("./remembered-iphones");
var DIGEST = /^[a-f0-9]{64}$/;
function nativePhone(req) {
  return req.headers["x-bv-iphone"] === "1" && !req.headers.origin && !req.headers.cookie &&
    !req.headers.referer && !Object.keys(req.headers).some(function (name) { return name.indexOf("sec-fetch-") === 0; });
}
function Transfer(o) {
  this.disconnectedPhones = new Set();
  this.rememberedPhonesFile = o.rememberedPhonesFile;
  this.library = o.library;
  this.tailnet = o.tailnet || null;
  this.reads = o.reads || {active:0};
  this.carSettings = o.carSettings || null;
  this.backup = o.backup || null;
  this.lease = o.lease || null;
  this.mapTiles = new (require("./map-tiles").MapTiles)();
  this.network = o.network || null;
  this.status =
    o.status ||
    function () {
      return {};
    };
  this.onPair = o.onPair;
  this.tls = o.tls;
  this.host = o.host;
  this.bindHost = o.bindHost !== undefined ? o.bindHost : o.host;
  this.devMode = !!o.devMode;
  this.httpPort = o.httpPort === undefined ? (o.port === undefined ? 8765 : o.port) : o.httpPort;
  this.httpsPort = o.httpsPort === undefined ? 8766 : o.httpsPort;
  this.now =
    o.nowMs ||
    function () {
      var t = process.hrtime();
      return t[0] * 1000 + t[1] / 1e6;
    };
  this.explicitBandwidth = o.bytesPerSecond !== undefined;
  this.bandwidth = Math.max(
    32768,
    Math.min(1048576, o.bytesPerSecond || 1048576)
  );
  this.httpServer = null;
  this.httpsServer = null;
  this.sockets = new Set();
  this.localQueue = Promise.resolve();
  this.local = null;
  this.streams = new Set();
  this.phoneResponses = new Map();
  this.lastDownload = null;
  this.pairPhase = "waiting";
  this.pairStartedAt = 0;
  this.pairAttempt = 0;
  this.viewerUntil = 0;
  this.generation = 0;
  this.current = null;
  this.session = null;
  this.claimed = false;
  this.backupHandoff = null;
  this.attempts = [];
  this.addressAttempts = Object.create(null);
  this.serial = Promise.resolve();
  this.desiredVisit = null;
  this.stopping = null;
}
Object.defineProperty(Transfer.prototype, "active", {
  get:function(){return this.reads.active;},
  set:function(value){this.reads.active=value;}
});
// Read only as much as the current recording policy permits. All production
// download formats share the same pacing queue, including phone-backup ranges.
Transfer.prototype.fileReader = function (key, check, verify, sample) {
  var self = this;
  var budget = this.reads.budget || (this.reads.budget = new RecordingReadBudget());
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  function yieldToWriter(state) {
    if (!state) return false;
    if (state.finalizing) return true;
    var queued = Math.max(state.queuedBytes || 0, state.metrics && state.metrics.queuedBytes || 0);
    if (!queued) return false;
    var capacity = state.metrics && state.metrics.queueLimit || 16 * 1024 * 1024;
    return !state.activeId || queued >= Math.min(capacity / 4, 16 * 1024 * 1024);
  }
  async function chunk(fd, maximum, pos, checkSource) {
    var state;
    for (;;) {
      check();
      if (checkSource) await checkSource();
      if (!yieldToWriter(await self.status(true))) {
        var checking = self.now();
        if (verify) await verify();
        if (sample) sample.metadataCheckMs += Math.max(0,self.now()-checking);
        state = await self.status(true);
        if (!yieldToWriter(state)) break;
      }
      if (sample) sample.recordingWaitMs += 25;
      await wait(25);
    }
    check();
    var limit = self.devMode ? 0 : self.explicitBandwidth ? self.bandwidth : budget.limit(state, self.now());
    // Continue checking capture pressure at least every 256 KiB while recording.
    var active = state && (state.activeId || state.recordingTransferActive);
    var size = Math.min(maximum, limit ? Math.min(262144,Math.max(32768,limit/4)) : active ? 262144 : 1048576);
    var started = self.now(), bytes = await fileIO.readAt(fd,size,pos), ended = self.now();
    if (bytes.length !== size) throw failure(503,"Recording read interrupted");
    if (size >= 32768) budget.observe(size,ended-started,ended);
    if (sample) {
      sample.limitBytesPerSecond = limit || null;
      sample.readBytesPerSecond = Math.round(budget.readBytesPerSecond);
      if (limit) sample.paced = true;
    }
    if (limit) {
      var turn = (self.reads.pacing || Promise.resolve()).then(function () {
        // Count time already spent reading instead of adding a second full delay.
        var remaining = size*1000/limit - (ended-started);
        if (remaining > 0) return wait(Math.ceil(remaining));
      });
      self.reads.pacing = turn;
      await turn;
    }
    check();
    return bytes;
  }
  async function readAt(fd, size, pos, checkSource) {
    var parts = [], done = 0;
    while (done < size) {
      var bytes = await chunk(fd,size-done,pos+done,checkSource);
      if (bytes.length === size) return bytes;
      parts.push(bytes); done += bytes.length;
    }
    return Buffer.concat(parts,done);
  }
  return {chunk:chunk,readAt:readAt};
};
Transfer.prototype.refreshLease = function (id, fallback) {
  var at = fallback;
  if (this.lease) { var latest = this.lease(); if (!latest || latest.visit !== id) return null; at = latest.atMs; }
  var now = this.now();
  return typeof at === "number" && isFinite(at) && at <= now && now - at < 3000 ? at : null;
};
Transfer.prototype.alive = function () {
  if (this.tailnet) return this.tailnet.isCurrent(this);
  if (this.devMode) return true;
  if (this.current) { var fresh = this.refreshLease(this.current, this.lastBeat); if (fresh !== null) this.lastBeat = fresh; else { this.stop(); return false; } }
  if (this.current && this.now() - this.lastBeat >= 3000) {
    this.stop();
    return false;
  }
  return !!this.current;
};
Transfer.prototype.visit = function (id, observedAtMs) {
  var at = this.refreshLease(id, observedAtMs === undefined ? this.now() : observedAtMs);
  if (
    typeof at !== "number" ||
    !isFinite(at) ||
    at > this.now() ||
    this.now() - at >= 3000
  )
    return this.stop();
  var self = this;
  if (typeof id !== "string" || !id || id.length > 128)
    return Promise.reject(new Error("Invalid transfer visit"));
  this.desiredVisit = id;
  this.serial = this.serial
    .catch(function () {})
    .then(async function () {
      if (self.desiredVisit !== id) return;
      if (self.alive() && self.current === id) {
        self.heartbeat(id, at);
        return;
      }
      await self.stop(true);
      if (self.desiredVisit !== id) return;
      at = self.refreshLease(id, at);
      if (at === null) return self.stop();
      if (
        !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(self.host || "") ||
        self.host.split(".").some(function (x) {
          return Number(x) > 255;
        })
      )
        throw new Error("Car Wi-Fi IPv4 required");
      self.fp = fingerprint(self.tls.cert);
      self.code = code();
      self.current = id;
      self.lastBeat = at;
      self.claimed = false;
      self.backupHandoff = null;
      self.session = null;
      self.viewerUntil = 0;
      self.attempts = [];
      self.addressAttempts = Object.create(null);
      var generation = ++self.generation;
      var tlsOptions = Object.assign({}, self.tls, {
        minVersion: "TLSv1.2",
        secureOptions:
          require("constants").SSL_OP_NO_TLSv1 |
          require("constants").SSL_OP_NO_TLSv1_1,
      });
      function onRequest(req, res) {
        self.handle(req, res, generation).catch(function (e) {
          if (req.method === "POST" && (req.url || "").split("?")[0] === "/api/v1/pair") {
            if (self.generation === generation && !self.session && self.pairPhase === "connecting")
              self.pairPhase = "failed";
            if (self.onPair) self.onPair(e.statusCode || 500);
          }
          if (!res.headersSent)
            self.json(res, e.statusCode || 500, {
              error: e.statusCode ? e.message : "Transfer unavailable",
            });
          else res.destroy();
        });
      }
      function bind(httpMod, options, port, local) {
        return new Promise(function (resolve, reject) {
          var server = options ? httpMod.createServer(options, onRequest) : httpMod.createServer(onRequest);
          server.maxHeadersCount = 32;
          server.headersTimeout = 2000;
          server.timeout = 10000;
          server.keepAliveTimeout = 3000;
          server.on("connection", function (socket) {
            socket.setTimeout(10000, function () {
              socket.destroy();
            });
            if (!self.current || (local && self.local !== local) || self.sockets.size >= 16) {
              socket.destroy();
              return;
            }
            self.sockets.add(socket);
            if(local)local.sockets.add(socket);
            socket.on("close", function () {
              self.sockets.delete(socket);
              if(local)local.sockets.delete(socket);
            });
          });
          server.once("error", reject);
          server.listen(port, local ? local.host : self.bindHost || self.host, function () {
            server.removeListener("error", reject);
            if (self.generation !== generation || self.desiredVisit !== id || self.current !== id) {
              // This listener may have finished binding after stop captured
              // the old server refs. Close it before exposing or discarding it.
              try { server.close(function () { reject(failure(403, "Connection screen closed")); }); }
              catch (e) { reject(e); }
              return;
            }
            // Register ownership before resolving: stop may run in the very
            // next microtask, before an await/then continuation resumes.
            if(local)local.servers.push(server);
            else if (options) { self.httpsServer=server; self.boundHttpsPort=server.address().port; }
            else { self.httpServer=server; self.boundHttpPort=server.address().port; }
            resolve(server);
          });
        });
      }
      var http = require("http");
      await bind(http, undefined, self.httpPort)
        .catch(function (e) {
          self.stop();
          throw e;
        });
      await bind(https, tlsOptions, self.httpsPort)
        .catch(function (e) {
          self.stop();
          throw e;
        });
      if(self.network){try{await self.network.open(self.host,[self.boundHttpPort,self.boundHttpsPort]);}catch(e){await self.stop();throw e;}}
      if (
        self.desiredVisit !== id ||
        self.generation !== generation ||
        self.refreshLease(id, self.lastBeat) === null
      ) {
        await self.stop(true);
        if (self.generation === generation) await self.stop();
        return;
      }
      self.lastBeat = self.refreshLease(id, self.lastBeat);
      var onError = function () {
        self.stop();
      };
      self.bindLocal = async function(local){
        await bind(http, undefined, self.boundHttpPort, local);
        await bind(https, tlsOptions, self.boundHttpsPort, local);
        local.servers.forEach(function(server){server.on("error",onError);});
      };
      self.httpServer.on("error", onError);
      self.httpsServer.on("error", onError);
      self.timer = setInterval(function () {
        self.alive();
      }, 100);
      if (self.timer.unref) self.timer.unref();
    });
  return this.serial;
};
Transfer.prototype.heartbeat = function (id, observedAtMs) {
  var at = observedAtMs === undefined ? this.now() : observedAtMs;
  if (
    this.alive() &&
    this.current === id &&
    typeof at === "number" &&
    isFinite(at) &&
    at <= this.now() &&
    at >= this.lastBeat &&
    this.now() - at < 3000
  )
    this.lastBeat = at;
};
// Serialize address changes with teardown so a late bind cannot outlive its screen.
Transfer.prototype.setLocalHost = function(host,gate){
  var self=this,generation=this.generation;
  async function remove(local){
    self.local=null;
    local.sockets.forEach(function(socket){socket.destroy();});
    await Promise.all(local.servers.map(function(server){
      return new Promise(function(resolve){server.close(resolve);});
    }));
    await local.gate.close();
  }
  async function change(){
    if(self.local && self.local.host===host && self.current)return;
    if(self.local)await remove(self.local);
    if(!host || generation!==self.generation || !self.current)return;
    var local={host:host,gate:gate,servers:[],sockets:new Set()};
    try{
      await self.bindLocal(local);
      await gate.open(host,[self.boundHttpPort,self.boundHttpsPort]);
      if(generation===self.generation && self.current){self.local=local;return;}
    }catch(e){await remove(local);throw e;}
    await remove(local);
  }
  this.localQueue=this.localQueue.catch(function(){}).then(change);
  return this.localQueue;
};
Transfer.prototype.requestHost = function(req){
  if(this.local && req.socket && req.socket.localAddress===this.local.host)
    return this.local.host.indexOf(':')>=0?'['+this.local.host+']':this.local.host;
  return this.host;
};
Transfer.prototype.stop = function (preserveVisit) {
  if (this.backup && this.backup.phone) this.backup.phone.revoke();
  if (!preserveVisit) this.desiredVisit = null;
  if (this.stopping) return this.stopping;
  this.current = null;
  this.pairPhase = "waiting";
  this.pairStartedAt = 0;
  this.code = "";
  this.viewerUntil = 0;
  this.fp = "";
  this.session = null;
  this.claimed = false;
  this.backupHandoff = null;
  this.boundHttpPort = null;
  this.boundHttpsPort = null;
  ++this.generation;
  if (this.timer) clearInterval(this.timer);
  this.timer = null;
  this.streams.forEach(function (s) {
    s.destroy();
  });
  this.sockets.forEach(function (s) {
    s.destroy();
  });
  this.sockets.clear();
  var localClosed=this.setLocalHost(null);
  var httpServer = this.httpServer;
  var httpsServer = this.httpsServer;
  this.httpServer = null;
  this.httpsServer = null;
  function close(server, done) {
    if (!server) return done();
    try {
      server.close(done);
    } catch (e) {
      done();
    }
  }
  this.stopping = new Promise(function (resolve) {
  var left = 0;
    function step() {
      left--;
      if (left <= 0) resolve();
    }
    if (httpServer) {
      left++;
      close(httpServer, step);
    }
    if (httpsServer) {
      left++;
      close(httpsServer, step);
    }
    if (!left) resolve();
  }).then(function(){if(this.network)return this.network.close();}.bind(this));
  var self=this;this.stopping=Promise.all([this.stopping,localClosed]).then(function(){self.stopping=null;},function(e){self.stopping=null;throw e;});
  return this.stopping;
};
Transfer.prototype.acceptHost = function (req) {
  if (this.tailnet) return req.headers.host === this.tailnet.authority();
  var host = req.headers.host || "";
  if (this.devMode || /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) return true;
  var address=this.requestHost(req);
  return (
    host === address + ":" + this.boundHttpPort ||
    host === address + ":" + this.boundHttpsPort ||
    host === address
  );
};
// Count response payloads for this authenticated session across ranged reads,
 // ZIP/TAR exports and phone backup chunks. The recorder never scans a file for UI metrics.
Transfer.prototype.trackViewerResponse = function (session, response) {
  const now = this.now;
  const sample = session.traffic || (session.traffic = {buckets:[], open:0, last:0});
  sample.open++;
  const originalWrite = response.write, originalEnd = response.end;
  function count(chunk) {
    if (!chunk || response.statusCode >= 400) return;
    const bytes = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
    const time = now(), second = Math.floor(time / 1000);
    sample.last = time;
    sample.buckets = sample.buckets.filter(b => second - b.second < 4);
    const last = sample.buckets[sample.buckets.length-1];
    if (last && last.second === second) last.bytes += bytes;
    else sample.buckets.push({second:second, bytes:bytes, first:time});
  }
  response.write = function(chunk) { count(chunk); return originalWrite.apply(this,arguments); };
  response.end = function(chunk) { count(chunk); return originalEnd.apply(this,arguments); };
  function done() {
    response.removeListener("close",done); response.removeListener("finish",done);
    sample.open--;
  }
  response.once("finish",done); response.once("close",done);
};
Transfer.prototype.viewerTraffic = function () {
  const sample = this.session && this.session.traffic, now = this.now();
  if (!sample || (!sample.open && (!sample.last || now-sample.last>1500))) return null;
  const buckets = sample.buckets.filter(b => Math.floor(now/1000)-b.second<4);
  const bytes = buckets.reduce((sum,b) => sum+b.bytes,0);
  return {bytesPerSecond:bytes / Math.max(1,buckets.length ? (now-buckets[0].first)/1000 : 1)};
};
Transfer.prototype.forceDisconnect = function (handle) {
  if (!handle || !this.session || this.session.handle !== handle) return false;
  if (this.session.rememberedId) this.disconnectedPhones.add(this.session.rememberedId);
  this.session = null;
  this.viewerUntil = 0;
  this.lastDownload = null;
  this.backupHandoff = null;
  this.claimed = false;
  this.pairPhase = "disconnected";
  this.code = code();
  if (this.backup && this.backup.phone) this.backup.phone.revoke();
  this.streams.forEach(s => s.destroy());
  this.sockets.forEach(s => s.destroy());
  return true;
};
Transfer.prototype.viewerConnected = function (on) {
  return !!this.session && (this.viewerUntil > this.now() || !!(this.session.traffic && this.session.traffic.open)) && (on === undefined ? this.alive() : on);
};
Transfer.prototype.connectionPhase = function (on) {
  if (!on) return "waiting";
  if (this.pairPhase === "connecting" && this.now() - this.pairStartedAt >= 90000) return "failed";
  // A catalog scan may legitimately outlive a foreground heartbeat interval.
  if (this.session && !this.session.catalogRequests && !this.viewerConnected(on) &&
      this.pairPhase !== "failed") return "disconnected";
  return this.pairPhase;
};
Transfer.prototype.beginPairing = function () {
  if (this.connectionPhase(true) !== "connecting") {
    this.pairStartedAt = this.now();
    this.pairAttempt++;
  }
  this.pairPhase = "connecting";
};
Transfer.prototype.savedSessionValid = function (registered) {
  var s=this.session;
  if (!s || !s.rememberedId || !s.rememberedDigest || !this.rememberedPhonesFile) return false;
  if (!this.active && !this.streams.size && this.now()-this.viewerUntil>75000) return false;
  return equal((registered || phones.read(this.rememberedPhonesFile))[s.rememberedId],s.rememberedDigest);
};
Transfer.prototype.canContinueSession = function () {
  const session = this.session;
  if (!session) return false;
  if (session.rememberedId) return this.savedSessionValid();
  return !session.backupViewer && (session.nativeClient || session.browserViewer) &&
    (this.viewerConnected(true) || session.catalogRequests > 0);
};
Transfer.prototype.backgroundOnly = function () {
  var access=this.lease && this.lease();
  return !!(access && access.background);
};
Transfer.prototype.info = function () {
  var on = this.alive(), access=this.lease && this.lease(), showCode=on && !(access && access.background) && !this.claimed;
  var viewerConnected = this.viewerConnected(on);
  return {
    on: on,
    visit: access && access.screenVisit || this.current,
    connectionPhase: this.connectionPhase(on),
    pairAttempt: this.pairAttempt,
    catalogStarted: !!(this.session && (this.session.catalogRequests || this.session.catalogLoaded)),
    endpoint: on ? "https://" + this.host + ":" + this.boundHttpsPort : "",
    url:
      showCode
        ? "http://" + this.host + ":" + this.boundHttpPort + "/?code=" + this.code
        : "",
    localAddress: on && (this.local||this.primaryLocal) ? "http://"+(this.local?this.local.host:this.host)+":"+this.boundHttpPort : "",
    localUrl: showCode && (this.local||this.primaryLocal) ? "http://"+(this.local?this.local.host:this.host)+":"+this.boundHttpPort+"/?code="+this.code : "",
    code: showCode ? this.code : "",
    download: this.lastDownload ? Object.assign({}, this.lastDownload, {
      elapsedMs: Math.max(0,(this.lastDownload.endedAtMs || this.now())-this.lastDownload.startedAtMs),
      bytesPerSecond: this.lastDownload.sentBytes / Math.max(0.001,((this.lastDownload.endedAtMs || this.now())-this.lastDownload.startedAtMs)/1000)
    }) : null,
    fingerprint: on ? this.fp : "",
    iphoneVerification: on && this.session && this.session.iphoneCommitment && !this.session.rememberedId ?
      crypto.createHash("sha256").update(this.fp + this.session.iphoneCommitment).digest("hex").slice(0, 10).toUpperCase() : "",
    paired: !!this.session,
    phoneNoticeKey: on && this.session && this.session.phoneNoticeKey || null,
    sessionHandle: on && this.session ? this.session.handle : null,
    clientKind: on && this.session ? (this.session.browserViewer ? "browser" : (this.session.nativeClient || this.session.rememberedId || this.session.iphoneCommitment) ? "phone" : "device") : null,
    phoneGoogleBackup: !!(on && this.session && this.session.googleBackupUntil > this.now()),
    viewerTraffic: this.viewerTraffic(),
    viewerConnected: viewerConnected,
    browserConnected: !!(viewerConnected && this.session.browserViewer),
    phoneConnected: !!(on && this.session && !this.session.browserViewer &&
      (viewerConnected || this.session.catalogRequests > 0) &&
      (this.session.nativeClient || this.session.iphoneCommitment || this.session.rememberedId)),
    error: "",
  };
};
Transfer.prototype.json = function (res, status, value) {
  if (res.destroyed || res.writableEnded) return;
  var b = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": b.length,
  });
  res.end(b);
};
Transfer.prototype.headers = function (res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self' blob: data:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://tile.openstreetmap.org; media-src 'self' blob: data:; connect-src 'self' blob: https://api.github.com https://overpass-api.de https://tile.openstreetmap.org https://tiles.openfreemap.org https://services.arcgis.com https://tigerweb.geo.census.gov https://titiler.terrascope.be https://imagery.nationalmap.gov https://basemap.nationalmap.gov; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
};
Transfer.prototype.body = function (req, limit) {
  limit = limit || 2048;
  return new Promise(function (resolve, reject) {
    var chunks = [],
      n = 0;
    req.on("data", function (b) {
      n += b.length;
      if (n > limit) {
        reject(failure(413, "Request too large"));
        req.destroy();
      } else chunks.push(b);
    });
    req.on("end", function () {
      try {
        var x = JSON.parse(Buffer.concat(chunks).toString());
        if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error();
        resolve(x);
      } catch (e) {
        reject(failure(400, "Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
};
Transfer.prototype.origin = function (req) {
  var scheme = req.socket && req.socket.encrypted ? "https" : "http";
  var port =
    req.socket && req.socket.encrypted
      ? this.boundHttpsPort
      : this.boundHttpPort;
  return scheme + "://" + this.requestHost(req) + ":" + port;
};
Transfer.prototype.sameOrigin = function (req) {
  if (this.devMode) return true;
  return req.headers.origin === this.origin(req);
};
Transfer.prototype.hostedOrigin = function (req) {
  return HOSTED_ORIGINS.indexOf(req.headers.origin) !== -1;
};
Transfer.prototype.cors = function (req, res) {
  var origin = req.headers.origin;
  var hosted = this.hostedOrigin(req);
  res.setHeader("Vary", "Origin");
  if (origin && !hosted && !this.sameOrigin(req))
    throw failure(403, "Origin not allowed");
  if (!hosted) return false;
  if (req.method === "OPTIONS") {
    var method = req.headers["access-control-request-method"];
    var requested = req.headers["access-control-request-headers"] || "";
    if (["GET", "POST", "DELETE", "OPTIONS"].indexOf(method) === -1 ||
        requested.split(",").some(function (header) {
          return header.trim() && ["authorization", "content-type", "range"].indexOf(header.trim().toLowerCase()) === -1;
        })) throw failure(403, "Preflight not allowed");
  }
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range");
  if (req.method !== "OPTIONS") return false;
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Range");
  if (req.headers["access-control-request-private-network"] === "true")
    res.setHeader("Access-Control-Allow-Private-Network", "true");
  res.writeHead(204);
  res.end();
  return true;
};
Transfer.prototype.auth = function (req, mutation) {
  if (this.tailnet) { this.tailnet.authorize(req); return this.session; }
  if (this.devMode && !mutation) {
    if (!this.session) {
      this.session = { token: secret(), csrf: secret(), clientId: "00000000-0000-4000-8000-000000000000" };
    }
    return this.session;
  }
  var session = this.session;
  if (!session) {
    if (this.devMode) {
      this.session = { token: secret(), csrf: secret(), clientId: "00000000-0000-4000-8000-000000000000" };
      return this.session;
    }
    throw failure(401, "Pair on the car connection screen");
  }
  if (session.origin && req.headers.origin !== session.origin)
    throw failure(403, "Session origin does not match");
  var bearer = req.headers.authorization;
  if (bearer && equal(bearer, "Bearer " + session.token)) {
    return session;
  }
  if (session.origin) throw failure(401, "Bearer credentials required");
  var cookie = /(?:^|;\s*)bv_session=([a-f0-9]{64})(?:;|$)/.exec(
    req.headers.cookie || ""
  );
  if (cookie && equal(cookie[1], session.token)) {
    if (
      mutation &&
      (!this.sameOrigin(req) || !equal(req.headers["x-bv-csrf"], session.csrf))
    )
      throw failure(403, "Same-origin CSRF token required");
    return session;
  }
  if (this.devMode) {
    return session;
  }
  throw failure(401, "Invalid credentials");
};
Transfer.prototype.connectedSavedPhone = function(){
  var s=this.session;
  return s&&this.current&&(this.active||this.viewerConnected(true))?(s.sourcePhoneId||s.rememberedId||null):null;
};
Transfer.prototype.revokeSavedPhones = function(ids){
  function removed(s){return s&&ids.includes((s.sourcePhoneId||s.rememberedId||s.clientId||"").toLowerCase());}
  this.phoneResponses.forEach(function(s,response){if(removed(s))response.destroy();});
  if(removed(this.session)){
    this.session=null;this.viewerUntil=0;this.pairPhase="disconnected";this.claimed=false;
    this.backupHandoff=null;this.code=code();
    if(this.backup&&this.backup.phone)this.backup.phone.revoke();
  }else if(removed(this.backupHandoff)){
    this.backupHandoff=null;this.code=code();
  }
};
Transfer.prototype.issueSession = function (clientId, confirmViewerReady, backupViewer) {
  if (!this.devMode) {
    this.claimed = true;
    this.code = "";
  }
  this.beginPairing();
  this.session = { handle:crypto.randomBytes(16).toString("hex"), token: secret(), csrf: secret(), clientId: clientId,
    confirmViewerReady: confirmViewerReady, backupViewer: backupViewer,
    catalogLoaded: false, catalogRequests: 0 };
  this.pairPhase = "paired";
  this.viewerUntil = this.now() + 15000;
};
Transfer.prototype.handle = async function (req, res, generation) {
  this.headers(res);
  if (req.socket && req.socket.setTimeout) req.socket.setTimeout(10000);
  var self = this;
  function live() {
    if (!self.alive() || self.generation !== generation)
      throw failure(403, "Connection screen closed");
  }
  live();
  if (!this.acceptHost(req)) throw failure(403, "Invalid host");
  var route = (req.url || "").split("?")[0];
  if (this.tailnet && await this.tailnet.route(req,res,route) !== false) return;
  if (this.backgroundOnly() && route!=="/api/v1/iphone/reconnect" && route!=="/api/v1/iphone/forget") {
    if (!this.canContinueSession() || route.indexOf("/api/v1/")!==0 ||
        route==="/api/v1/pair" || route==="/api/v1/iphone/remember" || route==="/api/v1/phone-backup/link")
      throw failure(403,"Open Connect Phone on iDrive to pair a new device");
    this.auth(req,req.method!=="GET");
  }
  if (!this.tailnet && route.indexOf("/api/v1/") === 0 && this.cors(req, res)) return;
  if (route.indexOf("/api/v1/") !== 0 && (req.method === "GET" || req.method === "HEAD")) {
    var asset = browser.assetInfo(route);
    if (asset) {
      if (req.method === "GET" && !this.claimed && route === "/" && req.url === "/?code=" + this.code)
        this.beginPairing();
      return browser.serve(req, res, asset);
    }
  }
  if (route === "/api/v1/version" && req.method === "GET") {
    var installedVersion = require('./version.json');
    // The recorder and the iDrive app have independent version numbers.
    var app = null;
    try { app = require('./setup').findApp(); } catch (_) {}
    this.json(res, 200, {version:installedVersion.version,appVersion:app ? app.version : null,repository:'Hexphase/BimmerVision'});
    return;
  }
  var tileMatch = /^\/api\/v1\/tiles\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(route);
  if (tileMatch && req.method === "GET") {
    try {
      var tileBytes = await this.mapTiles.read(tileMatch[1], tileMatch[2], tileMatch[3], this.tailnet ? null : req.headers.referer);
      res.writeHead(200, {"Content-Type":"image/png","Content-Length":tileBytes.length,"Cache-Control":"public, max-age=604800"});
      res.end(tileBytes);
    } catch (error) {
      res.writeHead(503, {"Cache-Control":"no-store"});
      res.end();
    }
    return;
  }
  if (route === "/api/v1/iphone/remember" || route === "/api/v1/iphone/reconnect" || route === "/api/v1/iphone/forget") {
    if (req.method !== "POST" || !req.socket.encrypted || !nativePhone(req) || this.devMode || !this.rememberedPhonesFile)
      throw failure(403, "Use the iPhone app on the car connection screen");
    var phone = await this.body(req);
    live();
    if (typeof phone.clientId !== "string" || !UUID.test(phone.clientId) ||
        typeof phone.secret !== "string" || !DIGEST.test(phone.secret)) throw failure(401, "Invalid iPhone pairing");
    var id = phone.clientId.toLowerCase(), digest = crypto.createHash("sha256").update(phone.secret).digest("hex");
    if (route === "/api/v1/iphone/remember") {
      if(this.backgroundOnly())throw failure(403,"Open Connect Phone to remember an iPhone");
      var activePhone = this.auth(req, true);
      if (activePhone.clientId.toLowerCase() !== id || !equal(activePhone.iphoneCommitment, digest))
        throw failure(401, "Pair this iPhone with the code first");
      phones.change(this.rememberedPhonesFile, id, digest,phone.deviceName);
      this.disconnectedPhones.delete(id);
      activePhone.rememberedId = id;
      activePhone.rememberedDigest = digest;
    } else {
      if (!equal(phones.read(this.rememberedPhonesFile)[id], digest)) throw failure(401, "Scan the code to pair this iPhone again");
      if (route === "/api/v1/iphone/reconnect") {
        if (this.backupHandoff || (this.claimed && (!this.session || this.session.rememberedId !== id)))
          throw failure(409, "Another device is using this connection");
        if (this.disconnectedPhones.has(id) && req.headers["x-bv-reconnect"] !== "manual")
          throw failure(409, "Disconnected in iDrive. Tap Connect or scan the pairing code.");
        this.disconnectedPhones.delete(id);
        this.issueSession(id, true, false);
        this.session.rememberedId = id;
        this.session.rememberedDigest = digest;
        if (this.onPair) this.onPair(200);
        this.json(res, 200, {token: this.session.token, csrf: this.session.csrf, apiVersion: 1, capabilities:this.carSettings?{carSettingsVersion:1}:{}});
        return;
      }
      this.disconnectedPhones.delete(id);
      phones.change(this.rememberedPhonesFile, id, null);
      this.revokeSavedPhones([id]);
    }
    this.json(res, 200, {ok:true});
    return;
  }
  if (route === "/api/v1/pair" && req.method === "POST") {
    if (
      (req.headers.cookie && !req.headers.origin) ||
      (req.headers.origin && !this.sameOrigin(req) && !this.hostedOrigin(req))
    )
      throw failure(403, "Pair from this origin only");
    var now = this.now(),
      address = req.socket.remoteAddress || "unknown";
    this.attempts = this.attempts.filter(function (t) {
      return now - t < 60000;
    });
    var local = (this.addressAttempts[address] || []).filter(function (t) {
      return now - t < 60000;
    });
    this.addressAttempts[address] = local;
    if (this.attempts.length >= 20 || local.length >= 5) {
      res.setHeader("Retry-After", "60");
      throw failure(429, "Too many pairing attempts");
    }
    if (!this.session) this.beginPairing();
    var body = await this.body(req);
    live();
    if(this.backgroundOnly())throw failure(403,"Open Connect Phone to pair");
    local = this.addressAttempts[address] || [];
    if (this.attempts.length >= 20 || local.length >= 5)
      throw failure(429, "Too many pairing attempts");
    if (this.claimed && !this.devMode)
      throw failure(
        409,
        "Pairing code already claimed; reopen connection screen"
      );
    if (!UUID.test(body.clientId || "") || (!this.devMode && !equal(body.code, this.code))) {
      this.attempts.push(now);
      local.push(now);
      throw failure(401, "Invalid pairing code");
    }
    var handoff = this.backupHandoff;
    if (handoff && (handoff.visit !== this.current || handoff.generation !== this.generation ||
        !equal(handoff.code, body.code) || req.headers.origin !== handoff.origin))
      throw failure(403, "Phone backup handoff expired or origin changed");
    this.backupHandoff = null;
    this.issueSession(body.clientId, body.confirmViewerReady === true, !!handoff);
    this.session.browserViewer = !!(req.headers.origin || handoff);
    this.session.nativeClient = !handoff && nativePhone(req);
    // Only a successful code pairing reaches this point. A saved phone
    // resuming its credentials does not need another first-use message.
    if (!this.session.browserViewer)
      this.session.phoneNoticeKey = crypto.createHash("sha256").update("cpu-advice:"+String(body.clientId).toLowerCase()).digest("hex").slice(0,32);
    if(handoff)this.session.sourcePhoneId=handoff.sourcePhoneId;
    if (this.hostedOrigin(req)) this.session.origin = req.headers.origin;
    if (req.headers.origin && !this.session.origin)
      res.setHeader(
        "Set-Cookie",
        "bv_session=" +
          this.session.token +
          "; Path=/; HttpOnly; SameSite=Strict" +
          (req.socket && req.socket.encrypted ? "; Secure" : "")
      );
    var pairResult = { token: this.session.token, csrf: this.session.csrf, apiVersion: 1 };
    if (this.session.nativeClient) pairResult.nativeApp = true;
    if (!handoff && !this.devMode && this.rememberedPhonesFile && nativePhone(req) &&
        typeof body.iphoneCommitment === "string" && DIGEST.test(body.iphoneCommitment)) {
      this.session.iphoneCommitment = body.iphoneCommitment;
      if(this.carSettings)pairResult.capabilities={carSettingsVersion:1};
      pairResult.rememberPhone = { fingerprint: this.fp, port: this.boundHttpsPort };
    }
    if (handoff && handoff.clipIds) pairResult.backupClipIds = handoff.clipIds.slice();
    if (this.onPair) this.onPair(200);
    this.json(res, 200, pairResult);
    return;
  }
  var mutation = req.method !== "GET";
  var session = this.auth(req, mutation);
  if ((req.method === "GET" && /^\/api\/v1\/recordings\/[^/]+\/(capture\.bvr|raw\.zip|download)$/.test(route)) ||
      (req.method === "POST" && /^\/api\/v1\/phone-backup\/[a-f0-9]{32}\/read$/.test(route)))
    this.trackViewerResponse(session,res);
  if(this.rememberedPhonesFile){
    this.phoneResponses.set(res,session);
    function done(){self.phoneResponses.delete(res);res.removeListener("finish",done);res.removeListener("close",done);}
    res.once("finish",done);res.once("close",done);
  }
  function requireCurrentSession(){
    live();
    if(session!==self.session || res.destroyed || (req.socket && req.socket.destroyed))throw failure(401,"Session revoked");
  }
  this.viewerUntil = this.now() + 15000;
  if (route === "/api/v1/viewer-heartbeat" && req.method === "GET") {
    session.googleBackupUntil = (session.nativeClient || session.rememberedId) &&
      req.headers["x-bv-activity"] === "google-drive-backup" ? this.now() + 15000 : 0;
    if (session.catalogLoaded || (session.backupViewer && !session.catalogRequests))
      this.pairPhase = "connected";
    this.json(res, 200, {connected:true});
    return;
  }
  if (route === "/api/v1/phone-backup/link") {
    if (req.method !== "POST") throw failure(405, "Method not allowed");
    var linkBody = await this.body(req, 60 * 1024);
    live();
    if (session !== this.session) throw failure(401, "Session revoked");
    var linkIds = linkBody.clipIds;
    if (linkIds !== undefined) {
      if (!Array.isArray(linkIds) || !linkIds.length || linkIds.length > 1000 ||
          linkIds.some(function (id) { return typeof id !== "string" || !UUID.test(id); }))
        throw failure(400, "Select 1 to 1000 distinct complete recordings");
      linkIds = linkIds.map(function (id) { return id.toLowerCase(); });
      if (new Set(linkIds).size !== linkIds.length)
        throw failure(400, "Select distinct complete recordings");
    }
    this.code = code();
    this.claimed = false;
    this.backupHandoff = {code:this.code,visit:this.current,generation:this.generation,
      sourcePhoneId:session.sourcePhoneId||session.rememberedId||session.clientId,origin:"https://bimmervision.app",clipIds:linkIds};
    this.json(res, 200, {code:this.code});
    return;
  }
  if (route === "/api/v1/settings") {
    if (!this.carSettings) throw failure(404,"Settings unavailable");
    if (req.method !== "GET" && req.method !== "PATCH") throw failure(405,"Method not allowed");
    function authorizeSettings() {
      live();
      if (self.devMode || !req.socket.encrypted || !nativePhone(req) || session.origin || session.backupViewer)
        throw failure(403,"Connect securely from the BimmerVision iPhone app.");
      var proof=req.headers["x-bv-iphone-proof"];
      if (req.socket.destroyed || res.destroyed || session !== self.session ||
          !equal(req.headers.authorization,"Bearer "+session.token) || typeof proof!=="string" || !DIGEST.test(proof))
        throw failure(401,"The paired iPhone session is no longer valid.");
      var digest=crypto.createHash("sha256").update(proof).digest("hex");
      if (session.rememberedId ? !equal(session.rememberedDigest,digest) || !self.savedSessionValid() :
          !equal(session.iphoneCommitment,digest) || self.backgroundOnly())
        throw failure(401,"Verify the iPhone pairing in iDrive.");
    }
    authorizeSettings();
    var settingsBody=req.method==="PATCH" ? await this.body(req,1024) : null;
    authorizeSettings();
    var settingsResult=req.method==="PATCH" ? await this.carSettings.update(settingsBody,authorizeSettings) : await this.carSettings.read();
    authorizeSettings();
    this.json(res,200,settingsResult);
    return;
  }
  if (route === "/api/v1/capabilities" && req.method === "GET") {
    this.json(res, 200, this.tailnet ? {apiVersion:1,readOnly:true} :
      {apiVersion:1,hostedViewer:true,nativeApp:!!(session.nativeClient||session.rememberedId),phoneBackup:!!this.backup,carSettingsVersion:this.carSettings?1:0});
    return;
  }
  if (route === "/api/v1/logout" && req.method === "POST") {
    this.session = null;
    this.pairPhase = req.url === "/api/v1/logout?setup=failed" ? "failed" : "disconnected";
    this.viewerUntil = 0;
    this.backupHandoff = null;
    this.claimed = false;
    this.code = code();
    if (this.backup && this.backup.phone) this.backup.phone.revoke();
    if (!session.origin) res.setHeader(
      "Set-Cookie",
      "bv_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0" +
        (req.socket && req.socket.encrypted ? "; Secure" : "")
    );
    this.json(res, 200, { loggedOut: true });
    this.streams.forEach(function (s) {
      s.destroy();
    });
    return;
  }
  if (route === "/api/v1/remote-backup" || route === "/api/v1/remote-backup/queue") {
    if (!this.backup || !this.backup.queueRequest) throw failure(503, "Update the car app to use Remote Backup controls");
    var queueRead = route === "/api/v1/remote-backup";
    if (req.method !== (queueRead ? "GET" : "POST")) throw failure(405, "Method not allowed");
    var queueBody = queueRead ? null : await this.body(req, 60 * 1024);
    if (req.socket && req.socket.setTimeout) req.socket.setTimeout(120000);
    live();
    if (session !== this.session) throw failure(401, "Session revoked");
    var queueValue;
    try { queueValue = await this.backup.queueRequest(queueBody, !queueRead); }
    catch (e) { throw failure(409, String(e.message || "Remote Backup unavailable")); }
    live();
    if (session !== this.session) throw failure(401, "Session revoked");
    this.json(res, 200, queueValue);
    return;
  }
  var phoneRoute = /^\/api\/v1\/phone-backup(?:\/([a-f0-9]{32})\/(heartbeat|release|register|read)|\/(claim|enqueue))?$/.exec(route);
  if (phoneRoute) {
    if (!this.backup || !this.backup.phoneRequest) throw failure(503, "Phone backup unavailable");
    var phoneAction = phoneRoute[3] || phoneRoute[2] || "status";
    if (req.method !== (phoneAction === "status" ? "GET" : "POST")) throw failure(405, "Method not allowed");
    var phoneBody = phoneAction === "status" ? null : await this.body(req, phoneAction === "register" ? 300 * 1024 : phoneAction === "enqueue" ? 60 * 1024 : 2048);
    live();
    if (session !== this.session) throw failure(401, "Session revoked");
    if (req.socket && req.socket.setTimeout && /^(claim|enqueue|register)$/.test(phoneAction)) req.socket.setTimeout(phoneAction === "claim" ? 600000 : 120000);
    var phoneValue;
    try {
      var phoneReader = phoneAction === "read" ?
        this.fileReader("backup-"+phoneRoute[1]+"-"+phoneBody.index,requireCurrentSession) : null;
      phoneValue = await this.backup.phoneRequest(phoneAction, phoneRoute[1], phoneBody, phoneReader && phoneReader.readAt);
    }
    catch (e) { throw failure(409, String(e.message || "Phone backup paused")); }
    live();
    if (session !== this.session) { if (this.backup.phone) this.backup.phone.revoke(); throw failure(401, "Session revoked"); }
    if (phoneAction === "read") { res.writeHead(200, {"Content-Type":"application/octet-stream","Content-Length":phoneValue.length});res.end(phoneValue); }
    else this.json(res, 200, phoneValue);
    return;
  }
  if (route === "/api/v1/status" && req.method === "GET") {
    var status = await this.status();
    live();
    if (session !== this.session) throw failure(401, "Session revoked");
    var publicStatus=this.tailnet ? {apiVersion:1,state:status.activeId ? "Recording" : "",
      recordingTransferActive:status.recordingTransferActive===true,
      recordingWriteFaultLatched:status.recordingWriteFaultLatched===true,
      transfer:{download:this.lastDownload ? this.info().download : null}}
      : Object.assign({},status,{apiVersion:1});
    delete publicStatus.savedPhones;delete publicStatus.forgetPhoneResult;delete publicStatus.tailscale;
    this.json(res,200,publicStatus);
    return;
  }
  if (route === "/api/v1/speed-limit" && req.method === "GET") {
    var query = require('querystring').parse(req.url.split('?').slice(1).join('?'));
    var limit = query.lat != null && query.lon != null ? await require('./speed-limit').lookup(query.lat, query.lon) : null;
    live();
    if (session !== this.session) throw failure(401, "Session revoked");
    this.json(res, 200, limit || {limit:null, source:'unavailable'});
    return;
  }
  if (route === "/api/v1/recordings" && req.method === "GET") {
    if (req.socket && req.socket.setTimeout) req.socket.setTimeout(90000);
    var tracking = !session.catalogLoaded;
    if (tracking) {
      session.catalogRequests++;
      this.pairPhase = "loading";
    }
    function settleCatalog(outcome) {
      if (!tracking) return;
      tracking = false;
      session.catalogRequests--;
      if (generation !== self.generation || session !== self.session || session.catalogLoaded) return;
      if (outcome === "finished") {
        session.catalogLoaded = true;
        self.viewerUntil = self.now() + 15000;
        if (!session.confirmViewerReady) self.pairPhase = "connected";
      } else if (!session.catalogRequests) self.pairPhase = outcome;
    }
    res.once("close", function () { settleCatalog("disconnected"); });
    try {
      var overviewReader = this.tailnet && this.fileReader("recording-overviews",live);
      const query = require("querystring").parse(req.url.split("?").slice(1).join("?"));
      const reader = overviewReader ? overviewReader.readAt : undefined;
      var list = query.view === "browser" && this.library.listBrowser ?
        await this.library.listBrowser(reader,query.overview) : await this.library.list(reader);
      live();
      if (session !== this.session) throw failure(401, "Session revoked");
      res.once("finish", function () { settleCatalog("finished"); });
      this.json(res, 200, { apiVersion: 1, recordings: list });
    } catch (e) {
      settleCatalog("failed");
      throw e;
    }
    return;
  }
  var match =
    /^\/api\/v1\/recordings\/([0-9a-f-]+)(?:\/(capture\.bvr|manifest\.json|mapping\.json|raw\.zip|download|lock))?$/.exec(
      route
    );
  if (!match || !UUID.test(match[1])) throw failure(404, "Unknown endpoint");
  if (match[2] === "mapping.json" && req.method === "POST") {
    var mappingBody = await this.body(req, 4096);
    requireCurrentSession();
    var savedMapping = await this.library.setMapping(match[1], mappingBody,requireCurrentSession);
    live();
    this.json(res, 200, savedMapping);
    return;
  }
  if (match[2] === "lock" && req.method === "POST") {
    var rawBody = await this.body(req);
    var isLocked = Boolean(rawBody && rawBody.locked);
    requireCurrentSession();
    var lockResult = await this.library.setLocked(match[1], isLocked,undefined,requireCurrentSession);
    live();
    this.json(res, 200, lockResult);
    return;
  }
  if (req.method === "DELETE" && !match[2]) {
    var removed = await this.library.remove(match[1],undefined,requireCurrentSession);
    live();
    this.json(res, 200, removed);
    return;
  }
  if (req.method !== "GET" || !match[2]) throw failure(404, "Unknown endpoint");
  // Small identity reads must not compete with the long-lived capture stream.
  if (match[2] === "mapping.json") {
    var metadataRelease = await this.library.acquire(match[1]), metadataFd = null;
    var metadataIO = require("./io");
    try {
      var metadataFile = await this.library.resolve(match[1], "mapping.json");
      await metadataIO.safePath(metadataFile, "file");
      metadataFd = await metadataIO.open(metadataFile, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      var metadataStat = await metadataIO.fstat(metadataFd);
      if (!metadataStat.isFile() || metadataStat.size > 4096) throw failure(400, "Invalid camera metadata");
      var metadataBytes = await metadataIO.readAt(metadataFd, metadataStat.size, 0);
      live();
      if (session !== this.session) throw failure(401, "Session revoked");
      res.writeHead(200, {"Content-Type":"application/json","Content-Length":metadataBytes.length});
      res.end(metadataBytes);
    } catch (error) {
      if (error.code === "ENOENT") throw failure(404, "Camera identity not saved");
      throw error;
    } finally {
      if (metadataFd !== null) await metadataIO.close(metadataFd);
      metadataRelease();
    }
    return;
  }
  if (match[2] === "raw.zip") {
    if(this.active>=(this.devMode?16:1))throw failure(429,'A download is already active');
    this.active++;
    var rawRelease=null,rawPackage=null,closed=false;
    function rawClosed(){closed=true;}
    res.once('close',rawClosed);
    try {
      rawRelease=await this.library.acquire(match[1]);
      var rawFiles=await this.library.bundle(match[1]),capturePath=rawFiles.filter(function(f){return f.name==='capture.bvr';})[0].path;
      async function checkRaw(){
        live();if(closed||res.destroyed||session!==self.session)throw failure(401,'Download session closed');
        if(await self.library.resolve(match[1],'capture.bvr')!==capturePath)throw failure(503,'USB recording path changed');
      }
      var rawReader=this.fileReader(capturePath,requireCurrentSession,checkRaw);
      async function writeRaw(b){
        requireCurrentSession();
        if(!res.write(b))await new Promise(function(resolve,reject){
          function clean(){res.removeListener('drain',drained);res.removeListener('close',ended);res.removeListener('error',failed);}
          function drained(){clean();resolve();}function ended(){clean();reject(Error('Download cancelled'));}function failed(e){clean();reject(e);}
          res.once('drain',drained);res.once('close',ended);res.once('error',failed);
          if(closed||res.destroyed)ended();
        });

      }
      rawPackage=new (require('./raw-zip').RawZip)(rawFiles,'BimmerVision-'+match[1]);
      await rawPackage.prepare();await checkRaw();
      res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="BimmerVision-'+match[1]+'.zip"','Cache-Control':'no-store'});
      await rawPackage.write(writeRaw,checkRaw,null,rawReader.readAt);
      res.end();
    } finally {
      res.removeListener('close',rawClosed);
      try{if(rawPackage)await rawPackage.close();}finally{if(rawRelease)rawRelease();this.active--;}
    }
    return;
  }
  if (match[2] === "download") {
    var maxDl = this.devMode ? 16 : 1;
    if (this.active >= maxDl) throw failure(429, "A download is already active");
    this.active++;
    var tarRelease = null;
    try {
      tarRelease = await this.library.acquire(match[1]);
      live();
      if (session !== this.session) throw failure(401, "Session revoked");
      var bundle = await this.library.bundle(match[1]);
      res.writeHead(200, {
        "Content-Type": "application/x-tar",
        "Content-Disposition":
          'attachment; filename="' + match[1] + '.tar"',
        "Cache-Control": "no-store",
      });
      var tarPath = await this.library.resolve(match[1],"capture.bvr");
      var tarReader = this.fileReader(tarPath,requireCurrentSession,async function () {
        if (await self.library.resolve(match[1],"capture.bvr") !== tarPath)
          throw failure(503,"USB recording path changed");
      });
      await pack.bundle(res,bundle,tarReader.readAt);
      res.end();
    } finally {
      if (tarRelease) tarRelease();
      this.active--;
    }
    return;
  }
  var maxActive = this.devMode ? 16 : 1;
  if (this.active >= maxActive) throw failure(429, "A download is already active");
  this.active++;
  var release = null, fd = null, downloadSample = null;
  this.streams.add(res);
  var downloadClosed = false;
  function onDownloadClose() { downloadClosed = true; }
  res.once("close", onDownloadClose);
  function checkDownload() {
    live();
    if (downloadClosed || res.destroyed || session !== self.session) throw failure(401, "Download session closed");
  }
  function writeChunk(bytes) {
    if (res.write(bytes)) return;
    return new Promise(function (resolve, reject) {
      function cleanup() {
        res.removeListener("drain", drained);
        res.removeListener("close", closed);
        res.removeListener("error", failed);
      }
      function drained() { cleanup(); resolve(); }
      function closed() { failed(failure(401, "Download session closed")); }
      function failed(error) { cleanup(); reject(error); }
      res.once("drain", drained);
      res.once("close", closed);
      res.once("error", failed);
      if (downloadClosed || res.destroyed) closed();
    });
  }
  try {
    release = await this.library.acquire(match[1]);
    var file = await this.library.resolve(match[1], match[2]);
    live();
    if (session !== this.session) throw failure(401, "Session revoked");
    fd = await fileIO.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    var stat = await fileIO.fstat(fd);
    if (!stat.isFile()) throw failure(404, "Recording unavailable");
    var start = 0,
      end = stat.size - 1,
      range = req.headers.range;
    if (range) {
      var r = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!r || (!r[1] && !r[2])) throw failure(416, "Invalid byte range");
      if (!r[1]) {
        var suffix = Number(r[2]);
        if (!suffix) throw failure(416, "Invalid byte range");
        start = Math.max(0, stat.size - suffix);
      } else {
        start = Number(r[1]);
        if (r[2]) end = Math.min(Number(r[2]), end);
      }
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start > end ||
        start >= stat.size
      ) {
        res.setHeader("Content-Range", "bytes */" + stat.size);
        throw failure(416, "Invalid byte range");
      }
    }
    live();
    res.writeHead(
      range ? 206 : 200,
      Object.assign(
        {
          "Content-Type":
            match[2] === "manifest.json"
              ? "application/json"
              : "application/octet-stream",
          "Accept-Ranges": "bytes",
          "Content-Length": Math.max(0, end - start + 1),
        },
        range
          ? { "Content-Range": "bytes " + start + "-" + end + "/" + stat.size }
          : {}
      )
    );
    downloadSample = match[2] === "capture.bvr" ? {
      clipId:match[1], startedAtMs:self.now(), endedAtMs:null,
      totalBytes:Math.max(0,end-start+1), sentBytes:0, recordingWaitMs:0, metadataCheckMs:0,
      limitBytesPerSecond:null, readBytesPerSecond:0, paced:false, complete:false
    } : null;
    if (downloadSample) this.lastDownload = downloadSample;
    var reader = this.fileReader(file,checkDownload,async function () {
      // The lease pins this finalized clip. Verify the mount and descriptor
      // every chunk without reopening and parsing its manifest each time.
      if (downloadSample && self.library.guard) return self.library.guard.check(fd);
      if (await self.library.resolve(match[1],match[2]) !== file)
        throw failure(503,"USB recording path changed");
    }, downloadSample);
    for (var pos = start; pos <= end;) {
      var bytes = await reader.chunk(fd,end-pos+1,pos);
      await writeChunk(bytes);
      pos += bytes.length;
      if (downloadSample) downloadSample.sentBytes += bytes.length;
    }
    checkDownload();
    if (downloadSample) downloadSample.complete = true;
    res.end();
  } finally {
    if (downloadSample) downloadSample.endedAtMs = this.now();
    res.removeListener("close", onDownloadClose);
    this.streams.delete(res);
    try {
      if (fd !== null) await fileIO.close(fd);
    } finally {
      if (release) release();
      this.active--;
    }
  }
};
module.exports = { Transfer: Transfer, failure: failure, code: code, equal: equal };
