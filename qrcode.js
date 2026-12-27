/* Zero-dependency offline QR Code encoder (ISO/IEC 18004, Byte mode, EC Level L, Versions 1..20) */
(function (global) {
  "use strict";

  const RS_BLOCKS_L = {
    1:  [[1, 26, 19]],
    2:  [[1, 44, 34]],
    3:  [[1, 70, 55]],
    4:  [[1, 100, 80]],
    5:  [[1, 134, 108]],
    6:  [[2, 86, 68]],
    7:  [[2, 98, 78]],
    8:  [[2, 121, 97]],
    9:  [[2, 146, 116]],
    10: [[2, 86, 68], [2, 87, 69]],
    11: [[4, 101, 81]],
    12: [[2, 116, 92], [2, 117, 93]],
    13: [[4, 133, 107]],
    14: [[3, 145, 115], [1, 146, 116]],
    15: [[5, 109, 87], [1, 110, 88]],
    16: [[5, 122, 98], [1, 123, 99]],
    17: [[1, 135, 107], [5, 136, 108]],
    18: [[5, 150, 120], [1, 151, 121]],
    19: [[3, 141, 113], [4, 142, 114]],
    20: [[3, 135, 107], [5, 136, 108]],
  };

  const ALIGN_POS = {
    1: [],
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
    7: [6, 22, 38],
    8: [6, 24, 42],
    9: [6, 26, 46],
    10: [6, 28, 50],
    11: [6, 30, 54],
    12: [6, 32, 58],
    13: [6, 34, 62],
    14: [6, 26, 46, 66],
    15: [6, 26, 48, 70],
    16: [6, 26, 50, 74],
    17: [6, 30, 54, 78],
    18: [6, 30, 56, 82],
    19: [6, 30, 58, 86],
    20: [6, 34, 62, 90],
  };

  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      GF_EXP[i] = GF_EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(deg) {
    let poly = [1];
    for (let i = 0; i < deg; i++) {
      const nxt = new Array(poly.length + 1).fill(0);
      const alpha = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        nxt[j] ^= poly[j];
        nxt[j + 1] ^= gfMul(poly[j], alpha);
      }
      poly = nxt;
    }
    return poly;
  }

  function rsComputeEC(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const rem = data.concat(new Array(ecLen).fill(0));
    for (let i = 0; i < data.length; i++) {
      const factor = rem[i];
      if (factor !== 0) {
        for (let j = 1; j < gen.length; j++) {
          rem[i + j] ^= gfMul(gen[j], factor);
        }
      }
    }
    return rem.slice(data.length);
  }

  function bchDigit(val) {
    let d = 0;
    while (val !== 0) {
      d++;
      val >>>= 1;
    }
    return d;
  }

  function getBchFormatInfo(data) {
    const G15 = (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | 1;
    const G15_MASK = (1 << 14) | (1 << 12) | (1 << 10) | (1 << 4) | (1 << 1);
    let d = data << 10;
    while (bchDigit(d) - bchDigit(G15) >= 0) {
      d ^= G15 << (bchDigit(d) - bchDigit(G15));
    }
    return ((data << 10) | d) ^ G15_MASK;
  }

  function getBchVersionInfo(version) {
    const G18 = (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | 1;
    let d = version << 12;
    while (bchDigit(d) - bchDigit(G18) >= 0) {
      d ^= G18 << (bchDigit(d) - bchDigit(G18));
    }
    return (version << 12) | d;
  }

  function maskFn(pattern, r, c) {
    switch (pattern) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
      case 6: return ((r * c) % 2 + (r * c) % 3) % 2 === 0;
      case 7: return ((r + c) % 2 + (r * c) % 3) % 2 === 0;
      default: return false;
    }
  }

  function encodeQR(text) {
    const dataBytes = new TextEncoder().encode(text);
    let version = null;
    for (let v = 1; v <= 20; v++) {
      const countBits = v <= 9 ? 8 : 16;
      const totalDataCW = RS_BLOCKS_L[v].reduce((acc, b) => acc + b[0] * b[2], 0);
      if (4 + countBits + dataBytes.length * 8 <= totalDataCW * 8) {
        version = v;
        break;
      }
    }
    if (version === null) {
      throw new Error("Túl hosszú a megosztási link a QR-kódhoz (használd a Link másolása gombot).");
    }

    const blocksSpec = RS_BLOCKS_L[version];
    const totalDataCW = blocksSpec.reduce((acc, b) => acc + b[0] * b[2], 0);
    const countBits = version <= 9 ? 8 : 16;

    const bits = [];
    function pushBits(val, len) {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    }

    pushBits(0b0100, 4); // Byte mode
    pushBits(dataBytes.length, countBits);
    for (let i = 0; i < dataBytes.length; i++) pushBits(dataBytes[i], 8);

    const term = Math.min(4, totalDataCW * 8 - bits.length);
    pushBits(0, term);
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      codewords.push(b);
    }

    const padBytes = [0xec, 0x11];
    let pIdx = 0;
    while (codewords.length < totalDataCW) {
      codewords.push(padBytes[pIdx % 2]);
      pIdx++;
    }

    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    let maxDc = 0;
    let maxEc = 0;

    for (const [n, tot, d] of blocksSpec) {
      const ecLen = tot - d;
      for (let k = 0; k < n; k++) {
        const blk = codewords.slice(offset, offset + d);
        offset += d;
        const ec = rsComputeEC(blk, ecLen);
        dataBlocks.push(blk);
        ecBlocks.push(ec);
        if (d > maxDc) maxDc = d;
        if (ecLen > maxEc) maxEc = ecLen;
      }
    }

    const interleaved = [];
    for (let i = 0; i < maxDc; i++) {
      for (const blk of dataBlocks) if (i < blk.length) interleaved.push(blk[i]);
    }
    for (let i = 0; i < maxEc; i++) {
      for (const blk of ecBlocks) if (i < blk.length) interleaved.push(blk[i]);
    }

    const size = version * 4 + 17;

    function buildMatrix(maskPattern) {
      const mat = Array.from({ length: size }, () => new Array(size).fill(null));

      function placeFinder(row, col) {
        for (let dr = -1; dr <= 7; dr++) {
          for (let dc = -1; dc <= 7; dc++) {
            const r = row + dr;
            const c = col + dc;
            if (r >= 0 && r < size && c >= 0 && c < size) {
              mat[r][c] =
                (dr >= 0 && dr <= 6 && (dc === 0 || dc === 6)) ||
                (dc >= 0 && dc <= 6 && (dr === 0 || dr === 6)) ||
                (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
            }
          }
        }
      }

      placeFinder(0, 0);
      placeFinder(size - 7, 0);
      placeFinder(0, size - 7);

      // Alignment patterns BEFORE timing patterns
      const pos = ALIGN_POS[version];
      for (const r of pos) {
        for (const c of pos) {
          if (mat[r][c] !== null) continue;
          for (let dr = -2; dr <= 2; dr++) {
            for (let dc = -2; dc <= 2; dc++) {
              mat[r + dr][c + dc] =
                Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            }
          }
        }
      }

      // Timing patterns
      for (let i = 8; i < size - 8; i++) {
        const dark = i % 2 === 0;
        if (mat[i][6] === null) mat[i][6] = dark;
        if (mat[6][i] === null) mat[6][i] = dark;
      }

      // Version info (v >= 7)
      if (version >= 7) {
        const vbits = getBchVersionInfo(version);
        for (let i = 0; i < 18; i++) {
          const bit = ((vbits >>> i) & 1) === 1;
          mat[Math.floor(i / 3)][(i % 3) + size - 11] = bit;
          mat[(i % 3) + size - 11][Math.floor(i / 3)] = bit;
        }
      }

      // Format info (EC Level L = 01)
      const fbits = getBchFormatInfo((1 << 3) | maskPattern);
      for (let i = 0; i < 15; i++) {
        const bit = ((fbits >>> i) & 1) === 1;
        if (i < 6) mat[i][8] = bit;
        else if (i < 8) mat[i + 1][8] = bit;
        else mat[size - 15 + i][8] = bit;

        if (i < 8) mat[8][size - i - 1] = bit;
        else if (i < 9) mat[8][15 - i] = bit;
        else mat[8][14 - i] = bit;
      }
      mat[size - 8][8] = true; // Dark module

      // Data bits placement
      let inc = -1;
      let row = size - 1;
      let byteIdx = 0;
      let bitIdx = 7;
      let col = size - 1;

      while (col > 0) {
        if (col === 6) col -= 1;
        while (row >= 0 && row < size) {
          for (let cOff = 0; cOff < 2; cOff++) {
            const cc = col - cOff;
            if (mat[row][cc] === null) {
              let dark = false;
              if (byteIdx < interleaved.length) {
                dark = ((interleaved[byteIdx] >>> bitIdx) & 1) === 1;
                bitIdx--;
                if (bitIdx < 0) {
                  byteIdx++;
                  bitIdx = 7;
                }
              }
              if (maskFn(maskPattern, row, cc)) dark = !dark;
              mat[row][cc] = dark;
            }
          }
          row += inc;
        }
        row -= inc;
        inc = -inc;
        col -= 2;
      }

      return mat;
    }

    function penalty(mat) {
      let score = 0;
      for (let r = 0; r < size; r++) {
        let run = 1;
        for (let c = 1; c < size; c++) {
          if (mat[r][c] === mat[r][c - 1]) run++;
          else {
            if (run >= 5) score += 3 + (run - 5);
            run = 1;
          }
        }
        if (run >= 5) score += 3 + (run - 5);
      }
      for (let c = 0; c < size; c++) {
        let run = 1;
        for (let r = 1; r < size; r++) {
          if (mat[r][c] === mat[r - 1][c]) run++;
          else {
            if (run >= 5) score += 3 + (run - 5);
            run = 1;
          }
        }
        if (run >= 5) score += 3 + (run - 5);
      }
      for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
          const v = mat[r][c];
          if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
            score += 3;
          }
        }
      }
      let darkCount = 0;
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) if (mat[r][c]) darkCount++;
      }
      score += Math.floor(Math.abs((100 * darkCount) / (size * size) - 50) / 5) * 10;
      return score;
    }

    let bestMat = null;
    let bestScore = Infinity;
    for (let mp = 0; mp < 8; mp++) {
      const m = buildMatrix(mp);
      const s = penalty(m);
      if (s < bestScore) {
        bestScore = s;
        bestMat = m;
      }
    }

    return { version, size, matrix: bestMat };
  }

  function drawToCanvas(text, canvas, opts) {
    const options = opts || {};
    const quietZone = options.quietZone != null ? options.quietZone : 4;
    const { version, size, matrix } = encodeQR(text);
    const totalModules = size + quietZone * 2;
    const scale = options.scale || Math.max(4, Math.floor(320 / totalModules));
    const pxSize = totalModules * scale;

    canvas.width = pxSize;
    canvas.height = pxSize;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, pxSize, pxSize);
    ctx.fillStyle = "#000000";

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (matrix[r][c]) {
          ctx.fillRect((c + quietZone) * scale, (r + quietZone) * scale, scale, scale);
        }
      }
    }
    return { version, size, totalModules, byteLength: new TextEncoder().encode(text).length };
  }

  global.DominionQR = { encodeQR, drawToCanvas };
})(window);