"use strict";
var fs = require("fs");
var path = require("path");

var installedWeb = path.join(__dirname, "mobile-web");
var WEB_DIR = fs.existsSync(path.join(installedWeb, "index.html")) ? installedWeb : path.resolve(__dirname, "../mobile-web");

var MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4"
};

exports.assetInfo = function (route) {
  if (route.indexOf("/api/v1/") === 0) return null;
  var rel = route === "/" || route === "" || route === "/player.html" ? "index.html" : route.replace(/^\/+/, "");
  var filePath = path.resolve(WEB_DIR, rel);
  if (filePath.indexOf(WEB_DIR + path.sep) !== 0) return null;
  try {
    var realRoot = fs.realpathSync(WEB_DIR), realFile = fs.realpathSync(filePath);
    if (realFile.indexOf(realRoot + path.sep) !== 0) return null;
    var st = fs.statSync(realFile);
    if (!st.isFile()) return null;
    return {file: realFile, size: st.size, type: MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream"};
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  }
};

// The small synchronous interface remains available for offline consumers.
exports.asset = function (route) {
  var info = exports.assetInfo(route);
  return info && {body: fs.readFileSync(info.file), type: info.type};
};

exports.serve = function (req, res, info) {
  res.writeHead(200, {"Content-Type": info.type, "Content-Length": info.size});
  if (req.method === "HEAD" || !info.size) return res.end();
  // Keep reads bounded by the socket's backpressure, including large demo assets.
  var stream = fs.createReadStream(info.file, {
    flags: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
    highWaterMark: 64 * 1024, start: 0, end: info.size - 1
  });
  function cancel() { stream.destroy(); }
  res.once("close", cancel);
  stream.once("close", function () { res.removeListener("close", cancel); });
  stream.once("error", function () { res.destroy(); });
  stream.pipe(res);
};
