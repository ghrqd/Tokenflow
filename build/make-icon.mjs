import { Resvg } from '@resvg/resvg-js'
import { readFileSync, writeFileSync } from 'node:fs'

const svg = readFileSync('public/mark.svg', 'utf8')
const sizes = [16, 24, 32, 48, 64, 128, 256]
const directory = Buffer.alloc(6 + 16 * sizes.length)
directory.writeUInt16LE(1, 2)
directory.writeUInt16LE(sizes.length, 4)
const parts = [directory]
let offset = directory.length
sizes.forEach((width, i) => {
  const png = new Resvg(svg, {fitTo: {mode: 'width', value: width}}).render().asPng()
  if (width === 256) writeFileSync('public/icon.png', png)
  const base = 6 + 16 * i
  directory[base] = directory[base + 1] = width % 256
  directory.writeUInt16LE(1, base + 4)
  directory.writeUInt16LE(32, base + 6)
  directory.writeUInt32LE(png.length, base + 8)
  directory.writeUInt32LE(offset, base + 12)
  parts.push(png)
  offset += png.length
})
writeFileSync('build/icon.ico', Buffer.concat(parts))
