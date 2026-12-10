"use strict";
var zlib = require("zlib"), encodePng = require("./png").encode;
var art = require("./widget-art/tile.json");
var stride = art.width * 3 + 1, background, fonts = {};
var left = 56, width = art.width - 2 * left;
var red = [249, 65, 73], blue = [150, 212, 255], white = [247, 249, 252];

function glyph(font, c) {
  // The embedded font lacks a plus. Its drawn stem uses the hyphen as a crossbar.
  return font.glyphs[c] || font.glyphs[c === "+" ? "-" : " "];
}
function textWidth(font, value) {
  var advance = 0;
  for (var i = 0; i < value.length; i++) advance += glyph(font, value[i])[2];
  return advance;
}
function text(raw, fontName, value, x, y, color, available, maxScale) {
  if (!value) return;
  var font = art.fonts[fontName];
  var alpha = fonts[fontName] || (fonts[fontName] = zlib.inflateSync(Buffer.from(font.alpha, "base64")));
  var scale = Math.min(maxScale || 1, available / Math.max(1, textWidth(font, value)));
  value.split("").forEach(function(c) {
    var g = glyph(font, c), start = Math.round(x);
    function coverage(gx, gy) {
      if (c === "+" && gx >= 5 && gx <= 6 && gy >= 11 && gy <= 20) return 255;
      return alpha[gy * font.width + g[0] + gx];
    }
    for (var row = 0; row < Math.floor(font.height * scale); row++) {
      var y0 = Math.floor((row + 0.25) / scale), y1 = Math.floor((row + 0.75) / scale);
      var at = (y + row) * stride + 1 + start * 3;
      for (var col = 0; col < Math.floor(g[1] * scale); col++, at += 3) {
        var x0 = Math.floor((col + 0.25) / scale), x1 = Math.floor((col + 0.75) / scale);
        var opacity = (coverage(x0, y0) + coverage(x1, y0) + coverage(x0, y1) + coverage(x1, y1)) / 1020;
        if (opacity) for (var k = 0; k < 3; k++) raw[at+k] += Math.round((color[k]-raw[at+k])*opacity);
      }
    }
    x += g[2] * scale;
  });
}

function tileBackground() {
  var rgb = zlib.inflateSync(Buffer.from(art.background, "base64"));
  var raw = Buffer.alloc(stride * art.height), rowBytes = stride - 1;
  // Reuse the original gradient and branded wordmark inside the ID7 image crop.
  for (var y = 0; y < art.height; y++) {
    var source = y * rowBytes, target = y * stride + 1;
    raw.fill(rgb.slice(source, source + 3), target, target + rowBytes);
  }
  for (var r = 33; r < 58; r++) {
    rgb.copy(raw, (r + 6) * stride + 1 + left * 3, r * rowBytes + 32 * 3, r * rowBytes + 206 * 3);
  }
  return raw;
}

// Rounded handset, inset screen, sensor island and home indicator.
function roundedRect(raw, x, y, w, h, radius, color) {
  for (var dy = 0; dy < h; dy++) for (var dx = 0; dx < w; dx++) {
    var cornerX = Math.max(radius - dx - 0.5, dx + 0.5 - (w - radius), 0);
    var cornerY = Math.max(radius - dy - 0.5, dy + 0.5 - (h - radius), 0);
    if (cornerX * cornerX + cornerY * cornerY <= radius * radius)
      raw.set(color, (y + dy) * stride + 1 + (x + dx) * 3);
  }
}
function phone(raw) {
  roundedRect(raw, 305, 37, 22, 34, 5, [218, 239, 255]);
  roundedRect(raw, 308, 40, 16, 28, 3, [48, 116, 162]);
  roundedRect(raw, 312, 41, 8, 3, 1.5, [13, 28, 41]);
  roundedRect(raw, 312, 65, 8, 2, 1, [218, 239, 255]);
}

function detail(raw, value, y) {
  var color = [255, 197, 126], font = art.fonts.space, scale = 0.74;
  if (textWidth(font, value) * scale <= width) {
    text(raw, "space", value, left, y, color, width, scale);
    return;
  }
  // The model caps explanations at 46 characters. Prefer two readable rows.
  var end = Math.ceil(value.length / 2);
  var before = value.lastIndexOf(" ", end), after = value.indexOf(" ", end);
  if (before > 0 && (after < 0 || end - before <= after - end)) end = before;
  else if (after >= 0) end = after;
  text(raw, "space", value.slice(0, end).trim(), left, y, color, width, 0.7);
  text(raw, "space", value.slice(end).trim(), left, y + 17, color, width, 0.7);
}

function frames(model) {
  if (!background) background = tileBackground();
  var raw = Buffer.from(background), active = model.status === "Recording";
  if (model.phoneConnected) phone(raw);
  var statusLeft = active ? left + 35 : left;
  text(raw, "status", model.status, statusLeft, 66, white, left + width - statusLeft);
  text(raw, "status", model.action, left, 99, blue, width, 0.94);
  text(raw, "space", model.window, left, 128, white, width, 0.86);
  if (model.detail) detail(raw, model.detail, model.window ? 150 : 132);
  else text(raw, "status", "USB STORAGE", left, 161, [164, 184, 205], width, 0.48);
  text(raw, "space", model.space, left, 181, [225, 236, 246], width);
  if (model.percent != null) {
    var freeWidth = Math.round(width * model.percent / 100);
    for (var row = 210; row < 215; row++) for (var col = 0; col < width; col++)
      raw.set(col < freeWidth ? [78,164,242] : [55,67,82], row * stride + 1 + (left + col) * 3);
  }
  var still = encodePng(art.width, art.height, 2, raw);
  if (!active) return {primary:still};
  for (var y = -11; y <= 11; y++) for (var x = -11; x <= 11; x++)
    if (x*x + y*y <= 121) raw.set(red, (85 + y) * stride + 1 + (67 + x) * 3);
  return {primary:encodePng(art.width, art.height, 2, raw), alternate:still};
}
module.exports = {frames:frames};
