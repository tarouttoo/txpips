// Генерация иконок PWA (manifest, apple-touch-icon) без внешних зависимостей:
// рисуем свечи в RGBA-буфер и кодируем PNG вручную (zlib из node).
//
//   node scripts/generate-icons.mjs
//
// Запускать после изменения дизайна иконки; результат коммитится в public/icons/.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(repoRoot, 'public', 'icons');

// --- минимальный PNG-энкодер ---

const crcTable = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([length, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // цвет: RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // фильтр none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- рисунок: три свечи на тёмном фоне ---

const COLORS = {
  bg: [18, 21, 28, 255], // #12151c
  up: [74, 210, 149, 255], // #4ad295
  down: [255, 122, 122, 255], // #ff7a7a
};

// Координаты в базовом пространстве 512×512; конфигурация свечей —
// восходящая серия: зелёная, красная (откат), зелёная выше.
const BASE = 512;
const CANDLES = [
  { bodyX: 120, bodyY: 300, bodyH: 90, wickTop: 268, wickBottom: 412, color: 'up' },
  { bodyX: 224, bodyY: 220, bodyH: 110, wickTop: 188, wickBottom: 362, color: 'down' },
  { bodyX: 328, bodyY: 118, bodyH: 132, wickTop: 92, wickBottom: 282, color: 'up' },
];
const BODY_W = 64;
const WICK_W = 12;
const CORNER = 96; // радиус скругления фона

function createCanvas(size, rounded) {
  const pixels = new Uint8Array(size * size * 4);
  const scale = size / BASE;
  const radius = CORNER * scale;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let inside = true;
      if (rounded) {
        // Скруглённый квадрат: проверяем только углы.
        const dx = x < radius ? radius - x : x > size - 1 - radius ? x - (size - 1 - radius) : 0;
        const dy = y < radius ? radius - y : y > size - 1 - radius ? y - (size - 1 - radius) : 0;
        inside = dx * dx + dy * dy <= radius * radius;
      }
      const offset = (y * size + x) * 4;
      const color = inside ? COLORS.bg : [0, 0, 0, 0];
      pixels[offset] = color[0];
      pixels[offset + 1] = color[1];
      pixels[offset + 2] = color[2];
      pixels[offset + 3] = color[3];
    }
  }
  return {
    rect(x0, y0, w, h, colorName) {
      const color = COLORS[colorName];
      const sx = Math.round(x0 * scale);
      const sy = Math.round(y0 * scale);
      const sw = Math.max(1, Math.round(w * scale));
      const sh = Math.max(1, Math.round(h * scale));
      for (let y = sy; y < Math.min(size, sy + sh); y++) {
        for (let x = sx; x < Math.min(size, sx + sw); x++) {
          const offset = (y * size + x) * 4;
          pixels[offset] = color[0];
          pixels[offset + 1] = color[1];
          pixels[offset + 2] = color[2];
          pixels[offset + 3] = color[3];
        }
      }
    },
    toPng() {
      return encodePng(size, size, Buffer.from(pixels));
    },
  };
}

function drawIcon(size, { rounded }) {
  const canvas = createCanvas(size, rounded);
  const scale = size / BASE;
  for (const candle of CANDLES) {
    canvas.rect(candle.bodyX * scale, candle.wickTop * scale, WICK_W * scale, (candle.wickBottom - candle.wickTop) * scale, candle.color);
    canvas.rect(candle.bodyX * scale, candle.bodyY * scale, BODY_W * scale, candle.bodyH * scale, candle.color);
  }
  return canvas.toPng();
}

// Full-bleed фон (маскируемая иконка Android обрезает по своей маске),
// содержимое уже в центральной безопасной зоне.
function drawMaskable(size) {
  return drawIcon(size, { rounded: false });
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'icon-192.png'), drawIcon(192, { rounded: true }));
writeFileSync(join(outDir, 'icon-512.png'), drawIcon(512, { rounded: true }));
writeFileSync(join(outDir, 'icon-maskable-512.png'), drawMaskable(512));
writeFileSync(join(outDir, 'apple-touch-icon.png'), drawMaskable(180));
console.log(`иконки записаны в ${outDir}`);
