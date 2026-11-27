/* NSQR: dependency-free QR Code encoder (ISO/IEC 18004), byte mode, EC level M, versions 1-20. */
(function () {
  'use strict';

  // Level M block structure per version 1..20: [ecc per block, g1 blocks, g1 data cw, g2 blocks, g2 data cw]
  var EC_M = [
    [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0],
    [24, 2, 43, 0, 0], [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39],
    [22, 3, 36, 2, 37], [26, 4, 43, 1, 44], [30, 1, 50, 4, 51], [22, 6, 36, 2, 37],
    [22, 8, 37, 1, 38], [24, 4, 40, 5, 41], [24, 5, 41, 5, 42], [28, 7, 45, 3, 46],
    [28, 10, 46, 1, 47], [26, 9, 43, 4, 44], [26, 3, 44, 11, 45], [26, 3, 41, 13, 42]
  ];

  function dataCapacity(v) {
    var e = EC_M[v - 1];
    return e[1] * e[2] + e[3] * e[4];
  }

  // GF(256) tables, primitive polynomial 0x11D
  var EXP = [], LOG = [];
  (function () {
    var x = 1, i;
    for (i = 0; i < 255; i++) {
      EXP[i] = x; LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11D;
    }
    for (i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  function gfMul(a, b) {
    return a && b ? EXP[LOG[a] + LOG[b]] : 0;
  }

  // Generator polynomial of given degree, highest-degree first (leading 1 included)
  function rsGenerator(n) {
    var g = [1], i, j;
    for (i = 0; i < n; i++) {
      var next = g.concat([0]);
      for (j = 0; j < g.length; j++) next[j + 1] ^= gfMul(g[j], EXP[i]);
      g = next;
    }
    return g;
  }

  // Reed-Solomon remainder of data divided by the generator
  function rsRemainder(data, n) {
    var gen = rsGenerator(n), rem = [], i, j;
    for (i = 0; i < n; i++) rem.push(0);
    for (i = 0; i < data.length; i++) {
      var f = data[i] ^ rem.shift();
      rem.push(0);
      for (j = 0; j < n; j++) rem[j] ^= gfMul(gen[j + 1], f);
    }
    return rem;
  }

  function alignmentCenters(v) {
    if (v === 1) return [];
    var n = Math.floor(v / 7) + 2, size = 17 + 4 * v;
    var step = v === 32 ? 26 : Math.ceil((size - 13) / (2 * n - 2)) * 2;
    var res = [6], p = size - 7, tail = [], i;
    for (i = 0; i < n - 1; i++) { tail.unshift(p); p -= step; }
    return res.concat(tail);
  }

  // 15-bit format info for level M (bits 00) and mask, as an integer
  function formatBits(mask) {
    var data = mask, rem = data, i;
    for (i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    return ((data << 10) | rem) ^ 0x5412;
  }

  // 18-bit version info (BCH 18,6)
  function versionBits(v) {
    var rem = v, i;
    for (i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
    return (v << 12) | rem;
  }

  function utf8(text) {
    var s = unescape(encodeURIComponent(text)), out = [], i;
    for (i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }

  // Build the codeword sequence (data + EC, interleaved) for the chosen version
  function buildCodewords(bytes, v) {
    var bits = [], cap = dataCapacity(v) * 8;
    function put(val, len) { for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); }
    put(4, 4);
    put(bytes.length, v < 10 ? 8 : 16);
    bytes.forEach(function (b) { put(b, 8); });
    put(0, Math.min(4, cap - bits.length));
    while (bits.length % 8) bits.push(0);
    var data = [], i;
    for (i = 0; i < bits.length; i += 8) {
      var b = 0;
      for (var j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      data.push(b);
    }
    for (i = 0; data.length < cap / 8; i++) data.push(i % 2 ? 0x11 : 0xEC);

    var e = EC_M[v - 1], ecLen = e[0], blocks = [], ecs = [], pos = 0;
    for (i = 0; i < e[1] + e[3]; i++) {
      var len = i < e[1] ? e[2] : e[4], blk = data.slice(pos, pos + len);
      pos += len;
      blocks.push(blk);
      ecs.push(rsRemainder(blk, ecLen));
    }
    var out = [], maxLen = e[3] ? e[4] : e[2];
    for (i = 0; i < maxLen; i++) blocks.forEach(function (b) { if (i < b.length) out.push(b[i]); });
    for (i = 0; i < ecLen; i++) ecs.forEach(function (b) { out.push(b[i]); });
    return out;
  }

  var MASKS = [
    function (x, y) { return (x + y) % 2 === 0; },
    function (x, y) { return y % 2 === 0; },
    function (x, y) { return x % 3 === 0; },
    function (x, y) { return (x + y) % 3 === 0; },
    function (x, y) { return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; },
    function (x, y) { return (x * y) % 2 + (x * y) % 3 === 0; },
    function (x, y) { return ((x * y) % 2 + (x * y) % 3) % 2 === 0; },
    function (x, y) { return ((x + y) % 2 + (x * y) % 3) % 2 === 0; }
  ];

  function makeGrid(size) {
    var g = [], i;
    for (i = 0; i < size; i++) g.push(new Array(size).fill(false));
    return g;
  }

  // Lay out function patterns; returns { mods, fn } where fn marks reserved modules
  function drawFunctionPatterns(v) {
    var size = 17 + 4 * v, mods = makeGrid(size), fn = makeGrid(size);
    function set(x, y, dark) {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      mods[y][x] = dark; fn[y][x] = true;
    }
    var i, j;
    for (i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); } // timing
    [[0, 0], [size - 7, 0], [0, size - 7]].forEach(function (o) { // finders + separators
      for (var dy = -1; dy <= 7; dy++) for (var dx = -1; dx <= 7; dx++) {
        var d = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
        set(o[0] + dx, o[1] + dy, d === 3 || d <= 1); // ring, light ring, 3x3 core; d=4 is separator
      }
    });
    var al = alignmentCenters(v);
    al.forEach(function (cy, a) {
      al.forEach(function (cx, b) {
        if ((a === 0 && b === 0) || (a === 0 && b === al.length - 1) || (a === al.length - 1 && b === 0)) return;
        for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++)
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      });
    });
    drawFormat(mods, fn, size, 0); // reserve format areas (overwritten per mask)
    if (v >= 7) {
      var vb = versionBits(v);
      for (i = 0; i < 18; i++) {
        var bit = ((vb >>> i) & 1) === 1, a = size - 11 + i % 3, b = Math.floor(i / 3);
        set(a, b, bit); set(b, a, bit);
      }
    }
    return { mods: mods, fn: fn, size: size };
  }

  function drawFormat(mods, fn, size, mask) {
    var bits = formatBits(mask), i;
    function set(x, y, dark) { mods[y][x] = dark; fn[y][x] = true; }
    function bit(k) { return ((bits >>> k) & 1) === 1; }
    for (i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true); // dark module
  }

  // Place codewords in the zigzag order into non-function modules
  function placeData(mods, fn, size, cw) {
    var i = 0, right, vert, j;
    for (right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (vert = 0; vert < size; vert++) {
        for (j = 0; j < 2; j++) {
          var x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - vert : vert;
          if (!fn[y][x]) {
            mods[y][x] = i < cw.length * 8 ? ((cw[i >>> 3] >>> (7 - (i & 7))) & 1) === 1 : false;
            i++;
          }
        }
      }
    }
  }

  // Penalty score by the four standard rules
  function penalty(m, size) {
    var score = 0, x, y, k, dark = 0;
    function runs(get) {
      for (var a = 0; a < size; a++) {
        var run = 1, hist = '';
        for (var b = 0; b < size; b++) {
          hist += get(a, b) ? '1' : '0';
          if (b > 0 && get(a, b) === get(a, b - 1)) {
            run++;
            if (run === 5) score += 3; else if (run > 5) score++;
          } else run = 1;
        }
        // rule 3: finder-like 1:1:3:1:1 with 4 light modules on a side
        for (k = 0; k + 11 <= size; k++) {
          var s = hist.substr(k, 11);
          if (s === '10111010000' || s === '00001011101') score += 40;
        }
      }
    }
    runs(function (r, c) { return m[r][c]; });
    runs(function (c, r) { return m[r][c]; });
    for (y = 0; y < size; y++) for (x = 0; x < size; x++) {
      if (m[y][x]) dark++;
      if (x < size - 1 && y < size - 1 && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) score += 3;
    }
    var total = size * size;
    score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10; // rule 4
    return score;
  }

  function matrix(text, opts) {
    var bytes = utf8(String(text)), v, forced = opts && typeof opts.mask === 'number' ? opts.mask : -1;
    for (v = 1; v <= 20; v++) {
      var lenBits = v < 10 ? 8 : 16;
      if (bytes.length < (1 << lenBits) && 4 + lenBits + bytes.length * 8 <= dataCapacity(v) * 8) break;
    }
    if (v > 20) throw new Error('Text too long for QR version 20 (level M)');
    var base = drawFunctionPatterns(v), size = base.size, cw = buildCodewords(bytes, v);
    placeData(base.mods, base.fn, size, cw);
    var best = null, bestScore = Infinity, mask;
    for (mask = 0; mask < 8; mask++) {
      if (forced >= 0 && mask !== forced) continue;
      var m = base.mods.map(function (r) { return r.slice(); }), y, x;
      for (y = 0; y < size; y++) for (x = 0; x < size; x++)
        if (!base.fn[y][x] && MASKS[mask](x, y)) m[y][x] = !m[y][x];
      drawFormat(m, makeGrid(size), size, mask);
      var sc = penalty(m, size);
      if (sc < bestScore) { bestScore = sc; best = { m: m, mask: mask }; }
    }
    return {
      size: size, version: v, mask: best.mask,
      get: function (x, y) { return x >= 0 && y >= 0 && x < size && y < size && best.m[y][x]; }
    };
  }

  function svg(text, opts) {
    var margin = opts && typeof opts.margin === 'number' ? opts.margin : 4;
    var q = matrix(text), n = q.size + 2 * margin, d = [], x, y;
    for (y = 0; y < q.size; y++) {
      for (x = 0; x < q.size; x++) {
        if (!q.get(x, y)) continue;
        var start = x;
        while (x + 1 < q.size && q.get(x + 1, y)) x++;
        d.push('M' + (start + margin) + ' ' + (y + margin) + 'h' + (x - start + 1) + 'v1h-' + (x - start + 1) + 'z');
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + n + ' ' + n +
      '" shape-rendering="crispEdges"><path fill="currentColor" d="' + d.join('') + '"/></svg>';
  }

  var api = {
    matrix: matrix, svg: svg,
    _internals: {
      rsGenerator: rsGenerator, formatBits: formatBits, versionBits: versionBits,
      alignmentCenters: alignmentCenters, dataCapacity: dataCapacity, EC_M: EC_M
    }
  };
  if (typeof window !== 'undefined') window.NSQR = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
