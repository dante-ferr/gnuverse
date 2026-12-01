import { deflateSync, inflateSync } from 'node:zlib'

/**
 * One mural canvas in RAM: a palette index and an author index per pixel.
 * Author index 0 means the pixel was never painted (blank); `n` points at
 * `room.authors[n - 1]`.
 */
export class MuralCanvas {
  readonly size: number
  readonly pixels: Uint8Array
  readonly authors: Uint16Array

  constructor(size: number, pixels: Uint8Array, authors: Uint16Array) {
    this.size = size
    this.pixels = pixels
    this.authors = authors
  }

  static blank(size: number) {
    return new MuralCanvas(size, new Uint8Array(size * size), new Uint16Array(size * size))
  }

  clone() {
    return new MuralCanvas(this.size, this.pixels.slice(), this.authors.slice())
  }

  /** Deflated `pixels` followed by `authors` as little-endian uint16. */
  encode(): Uint8Array {
    const count = this.size * this.size
    const raw = Buffer.alloc(count * 3)
    raw.set(this.pixels, 0)
    for (let index = 0; index < count; index++)
      raw.writeUInt16LE(this.authors[index]!, count + index * 2)
    return deflateSync(raw, { level: 6 })
  }

  /** Decodes `encode()` output. A blob for another canvas size gives a blank canvas. */
  static decode(size: number, data: Uint8Array) {
    const raw = inflateSync(data)
    const count = size * size
    if (raw.length !== count * 3) return MuralCanvas.blank(size)
    const pixels = new Uint8Array(raw.subarray(0, count))
    const authors = new Uint16Array(count)
    for (let index = 0; index < count; index++) authors[index] = raw.readUInt16LE(count + index * 2)
    return new MuralCanvas(size, pixels, authors)
  }

  painted() {
    let count = 0
    for (const author of this.authors) if (author !== 0) count++
    return count
  }

  /**
   * Downscaled palette indices for lobby cards. Each output pixel shows the
   * most common painted color of its block, or blank when the block is empty.
   */
  thumbnail(target: number): Uint8Array {
    const block = this.size / target
    const out = new Uint8Array(target * target)
    const counts = new Uint32Array(256)
    for (let ty = 0; ty < target; ty++)
      for (let tx = 0; tx < target; tx++) {
        counts.fill(0)
        let best = 0
        let bestCount = 0
        for (let y = ty * block; y < (ty + 1) * block; y++)
          for (let x = tx * block; x < (tx + 1) * block; x++) {
            const index = y * this.size + x
            if (this.authors[index] === 0) continue
            const color = this.pixels[index]!
            const count = ++counts[color]!
            if (count > bestCount) {
              bestCount = count
              best = color
            }
          }
        out[ty * target + tx] = best
      }
    return out
  }
}
