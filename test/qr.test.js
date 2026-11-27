'use strict';
const test = require('node:test');
const assert = require('node:assert');
const NSQR = require('../public/qr.js');
const I = NSQR._internals;

// alpha^e over GF(256) with polynomial 0x11D
function alphaPow(e) {
  let x = 1;
  for (let i = 0; i < e; i++) { x <<= 1; if (x & 0x100) x ^= 0x11D; }
  return x;
}
const bin = (n, len) => n.toString(2).padStart(len, '0');

test('Reed-Solomon generator polynomials (published alpha exponents)', () => {
  const e10 = [0, 251, 67, 46, 61, 118, 70, 64, 94, 32, 45];
  const e16 = [0, 120, 104, 107, 109, 102, 161, 76, 3, 91, 191, 147, 169, 182, 194, 225, 120];
  assert.deepStrictEqual(I.rsGenerator(10), e10.map(alphaPow));
  assert.deepStrictEqual(I.rsGenerator(16), e16.map(alphaPow));
});

test('format information, level M, masks 0-7', () => {
  const expected = [
    '101010000010010', '101000100100101', '101111001111100', '101101101001011',
    '100010111111001', '100000011001110', '100111110010111', '100101010100000'
  ];
  expected.forEach((bits, mask) => assert.strictEqual(bin(I.formatBits(mask), 15), bits));
});

test('version information for version 7', () => {
  assert.strictEqual(bin(I.versionBits(7), 18), '000111110010010100');
});

test('alignment pattern centers', () => {
  assert.deepStrictEqual(I.alignmentCenters(2), [6, 18]);
  assert.deepStrictEqual(I.alignmentCenters(7), [6, 22, 38]);
  assert.deepStrictEqual(I.alignmentCenters(14), [6, 26, 46, 66]);
});

test('level M data codeword capacities', () => {
  assert.strictEqual(I.dataCapacity(1), 16);
  assert.strictEqual(I.dataCapacity(5), 86);
  assert.strictEqual(I.dataCapacity(10), 216);
  assert.strictEqual(I.dataCapacity(20), 669);
});

test('140-char URL encodes to the smallest fitting version', () => {
  const url = 'https://example.com/' + 'a'.repeat(140 - 20);
  assert.strictEqual(url.length, 140);
  const q = NSQR.matrix(url);
  // Byte mode level M: v7 holds 122 bytes of text, v8 holds 152 -> version 8
  assert.strictEqual(q.version, 8);
  assert.strictEqual(q.size, 17 + 4 * q.version);
  const n = q.size;
  // finder patterns at three corners
  [[0, 0], [n - 7, 0], [0, n - 7]].forEach(([ox, oy]) => {
    for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
      const d = Math.max(Math.abs(x - 3), Math.abs(y - 3));
      assert.strictEqual(q.get(ox + x, oy + y), d !== 2, `finder ${ox},${oy} at ${x},${y}`);
    }
  });
  for (let i = 8; i < n - 8; i++) {
    assert.strictEqual(q.get(i, 6), i % 2 === 0);
    assert.strictEqual(q.get(6, i), i % 2 === 0);
  }
  assert.strictEqual(q.get(8, n - 8), true); // dark module
});

test('boundaries, errors and svg', () => {
  assert.strictEqual(NSQR.matrix('a'.repeat(14)).version, 1);
  assert.strictEqual(NSQR.matrix('a'.repeat(15)).version, 2); // v1 M: 14 bytes
  assert.throws(() => NSQR.matrix('a'.repeat(700)), Error);
  const s = NSQR.svg('hello', { margin: 2 });
  const n = NSQR.matrix('hello').size + 4;
  assert.ok(s.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + n + ' ' + n + '"'));
  assert.ok(s.includes('<path fill="currentColor" d="M'));
});

// Optional cross-check against segno/qrcode: neither was installed, so skipped.
