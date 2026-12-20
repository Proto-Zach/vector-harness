// Draws Vector's app icon (the paper plane from src/tray.ts on a dark rounded
// square) and writes build/icon.ico (16-256 px, PNG entries) and build/icon.png
// for the installer. Run with `node scripts/make-icon.mjs` after changing it.

import { mkdirSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

// Coverage of the plane at (u, v) on the 32-unit grid used by the tray icon.
function plane(u, v) {
  const outside = v < 2 + ((30 - u) * 6.5) / 28 || u > 30 - ((v - 2) * 12) / 28
  if (outside) return 0
  const top = v <= 8.5 + ((u - 2) * 9.5) / 12 && u + v < 31
  const bottom = u >= 14 + (v - 18) / 3 && u + v > 33
  return top || bottom ? 1 : 0
}

function draw(size) {
  const px = Buffer.alloc(size * size * 4)
  const s = 4 // samples per axis
  const radius = 0.22 * size
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let bg = 0
      let fg = 0
      for (let j = 0; j < s; j++)
        for (let i = 0; i < s; i++) {
          const px_ = x + (i + 0.5) / s
          const py = y + (j + 0.5) / s
          // Rounded square.
          const dx = Math.max(radius - px_, px_ - (size - radius), 0)
          const dy = Math.max(radius - py, py - (size - radius), 0)
          if (dx * dx + dy * dy > radius * radius) continue
          bg++
          // Plane in the middle 72% of the square.
          const inset = size * 0.14
          const u = ((px_ - inset) / (size - 2 * inset)) * 32
          const v = ((py - inset) / (size - 2 * inset)) * 32 + 0.6
          fg += plane(u, v)
        }
      const a = bg / (s * s)
      const f = bg ? fg / bg : 0
      const o = 4 * (y * size + x)
      // Background #1f1f24, plane #b5a7ff.
      px[o] = Math.round(0x1f + (0xb5 - 0x1f) * f)
      px[o + 1] = Math.round(0x1f + (0xa7 - 0x1f) * f)
      px[o + 2] = Math.round(0x24 + (0xff - 0x24) * f)
      px[o + 3] = Math.round(255 * a)
    }
  return px
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc(buf) {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type), data])
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crc(body))
  return Buffer.concat([len, body, sum])
}
function png(size) {
  const rgba = draw(size)
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const sizes = [16, 24, 32, 48, 64, 128, 256]
const images = sizes.map(png)
const header = Buffer.alloc(6 + 16 * sizes.length)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)
let offset = header.length
sizes.forEach((size, i) => {
  const e = 6 + 16 * i
  header[e] = size === 256 ? 0 : size
  header[e + 1] = size === 256 ? 0 : size
  header.writeUInt16LE(1, e + 4)
  header.writeUInt16LE(32, e + 6)
  header.writeUInt32LE(images[i].length, e + 8)
  header.writeUInt32LE(offset, e + 12)
  offset += images[i].length
})
mkdirSync('build', { recursive: true })
writeFileSync('build/icon.ico', Buffer.concat([header, ...images]))
writeFileSync('build/icon.png', png(512))
console.log('Wrote build/icon.ico and build/icon.png')
