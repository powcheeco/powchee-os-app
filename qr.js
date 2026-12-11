// POWCHEE OS — QR code generator for bin labels.
//
// Makes real, scannable QR codes for short label codes such as "CH-ROXY" or
// "KIT-SAMPLER-3". The Mac app and the web app add this file to the page; the
// dashboard then draws its labels with PowcheeQR.path(). (On the design canvas
// this file is absent and the page falls back to a placeholder pattern.)
//
// Every code is a "version 2" QR code: 25 x 25 squares, which matches the
// 0 0 25 25 viewBox the label drawings already use. That size holds up to
// 20 characters at the "Q" error-correction level (about a quarter of the code
// can be damaged or dirty and it still reads); longer text drops to a lower
// level, up to 32 characters.
//
//   PowcheeQR.matrix(text)  -> 25 rows of 25 true/false values (true = dark)
//   PowcheeQR.path(text)    -> SVG path data for the dark squares
//   PowcheeQR.MAX_LENGTH    -> 32

(function (root) {
  'use strict';

  var SIZE = 25;
  // Error-correction levels for version 2, strongest first:
  // format bits, data bytes, error-correction bytes (one block each).
  var LEVELS = [
    { bits: 3, data: 22, ec: 22 },  // Q
    { bits: 0, data: 28, ec: 16 },  // M
    { bits: 1, data: 34, ec: 10 },  // L
  ];

  // ---- Reed-Solomon error correction over GF(256) -------------------------

  var EXP = new Array(512), LOG = new Array(256);
  (function () {
    var x = 1, i;
    for (i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11D; }
    for (i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();
  function mul(a, b) { return a && b ? EXP[LOG[a] + LOG[b]] : 0; }

  function errorCorrection(data, count) {
    var gen = [1], i, j;
    for (i = 0; i < count; i++) {
      var next = new Array(gen.length + 1).fill(0);
      for (j = 0; j < gen.length; j++) { next[j] ^= gen[j]; next[j + 1] ^= mul(gen[j], EXP[i]); }
      gen = next;
    }
    var rem = data.concat(new Array(count).fill(0));
    for (i = 0; i < data.length; i++) {
      var coef = rem[i];
      if (coef) for (j = 1; j < gen.length; j++) rem[i + j] ^= mul(gen[j], coef);
    }
    return rem.slice(data.length);
  }

  // ---- text -> bytes -> codewords ---------------------------------------------

  function utf8(text) {
    var out = [], s = unescape(encodeURIComponent(String(text)));
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }

  function codewords(bytes, level) {
    var bits = [];
    function push(value, length) { for (var i = length - 1; i >= 0; i--) bits.push((value >> i) & 1); }
    push(4, 4);               // "byte" mode
    push(bytes.length, 8);
    bytes.forEach(function (b) { push(b, 8); });
    var capacity = level.data * 8;
    push(0, Math.min(4, capacity - bits.length));
    while (bits.length % 8) bits.push(0);
    var data = [];
    for (var i = 0; i < bits.length; i += 8) {
      var byte = 0;
      for (var j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      data.push(byte);
    }
    for (var pad = 0; data.length < level.data; pad ^= 1) data.push(pad ? 0x11 : 0xEC);
    return data.concat(errorCorrection(data, level.ec));
  }

  // ---- drawing the grid ---------------------------------------------------------

  function grid(fill) {
    var rows = [];
    for (var y = 0; y < SIZE; y++) rows.push(new Array(SIZE).fill(fill));
    return rows;
  }

  var MASKS = [
    function (x, y) { return (x + y) % 2 === 0; },
    function (x, y) { return y % 2 === 0; },
    function (x, y) { return x % 3 === 0; },
    function (x, y) { return (x + y) % 3 === 0; },
    function (x, y) { return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0; },
    function (x, y) { return (x * y) % 2 + (x * y) % 3 === 0; },
    function (x, y) { return ((x * y) % 2 + (x * y) % 3) % 2 === 0; },
    function (x, y) { return ((x + y) % 2 + (x * y) % 3) % 2 === 0; },
  ];

  function build(all, level, maskIndex) {
    var m = grid(false), reserved = grid(false);
    function set(x, y, dark) { m[y][x] = !!dark; reserved[y][x] = true; }

    function finder(x0, y0) {
      for (var dy = -1; dy <= 7; dy++) for (var dx = -1; dx <= 7; dx++) {
        var x = x0 + dx, y = y0 + dy;
        if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) continue;
        var inside = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
        set(x, y, inside && (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4)));
      }
    }
    finder(0, 0); finder(SIZE - 7, 0); finder(0, SIZE - 7);

    for (var i = 8; i < SIZE - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }   // timing lines
    for (var ay = -2; ay <= 2; ay++) for (var ax = -2; ax <= 2; ax++) {                       // alignment square
      set(18 + ax, 18 + ay, Math.max(Math.abs(ax), Math.abs(ay)) !== 1);
    }

    // Format information: which error-correction level and mask this code uses.
    var data = (level.bits << 3) | maskIndex, rem = data;
    for (i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    var format = ((data << 10) | rem) ^ 0x5412;
    function bit(n) { return (format >> n) & 1; }
    for (i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (i = 0; i < 8; i++) set(SIZE - 1 - i, 8, bit(i));
    for (i = 8; i < 15; i++) set(8, SIZE - 15 + i, bit(i));
    set(8, SIZE - 8, true);

    // Data, written in two-column strips from the bottom-right corner, snaking up and down.
    var index = 0, upward = true;
    for (var right = SIZE - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var v = 0; v < SIZE; v++) {
        var y = upward ? SIZE - 1 - v : v;
        for (var j = 0; j < 2; j++) {
          var x = right - j;
          if (reserved[y][x]) continue;
          var value = index < all.length * 8 ? (all[index >> 3] >> (7 - (index & 7))) & 1 : 0;
          index++;
          m[y][x] = !!value !== MASKS[maskIndex](x, y);
        }
      }
      upward = !upward;
    }
    return m;
  }

  // Scores how hard a grid is for a camera to read (lower is better): long runs,
  // solid blocks, shapes that look like the corner squares, and uneven dark/light balance.
  function penalty(m) {
    var score = 0, x, y, dark = 0;
    function lines(get) {
      for (var a = 0; a < SIZE; a++) {
        var run = 1, history = '';
        for (var b = 0; b < SIZE; b++) {
          history += get(a, b) ? '1' : '0';
          if (b > 0 && get(a, b) === get(a, b - 1)) { run++; } else { if (run >= 5) score += run - 2; run = 1; }
        }
        if (run >= 5) score += run - 2;
        for (var k = 0; k + 11 <= SIZE; k++) {
          var part = history.substr(k, 11);
          if (part === '10111010000' || part === '00001011101') score += 40;
        }
      }
    }
    lines(function (a, b) { return m[a][b]; });
    lines(function (a, b) { return m[b][a]; });
    for (y = 0; y < SIZE - 1; y++) for (x = 0; x < SIZE - 1; x++) {
      if (m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) score += 3;
    }
    for (y = 0; y < SIZE; y++) for (x = 0; x < SIZE; x++) if (m[y][x]) dark++;
    var total = SIZE * SIZE;
    score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
    return score;
  }

  function matrix(text) {
    var bytes = utf8(text), level = null;
    for (var i = 0; i < LEVELS.length && !level; i++) {
      if (bytes.length * 8 + 12 <= LEVELS[i].data * 8) level = LEVELS[i];
    }
    if (!level) throw new Error('"' + text + '" is too long for a bin label code (32 characters at most).');
    var all = codewords(bytes, level), best = null, bestScore = Infinity;
    for (var k = 0; k < 8; k++) {
      var candidate = build(all, level, k), score = penalty(candidate);
      if (score < bestScore) { best = candidate; bestScore = score; }
    }
    return best;
  }

  function path(text) {
    var m = matrix(text), d = '';
    for (var y = 0; y < SIZE; y++) {
      for (var x = 0; x < SIZE; x++) {
        if (!m[y][x]) continue;
        var start = x;
        while (x + 1 < SIZE && m[y][x + 1]) x++;
        var length = x - start + 1;
        d += 'M' + start + ' ' + y + 'h' + length + 'v1h-' + length + 'z';
      }
    }
    return d;
  }

  var api = { matrix: matrix, path: path, SIZE: SIZE, MAX_LENGTH: 32 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PowcheeQR = api;
})(typeof window !== 'undefined' ? window : this);
