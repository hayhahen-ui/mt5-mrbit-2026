// RFC 1321. Uint32 addition wraps modulo 2^32; words and length are little-endian.
const sine = Int32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));
const shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

export class Md5 {
  private state = new Int32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
  private tail = new Uint8Array(64);
  private length = 0;

  private block(data: Uint8Array, offset: number) {
    const words = new DataView(data.buffer, data.byteOffset + offset, 64);
    let [a, b, c, d] = this.state;
    for (let i = 0; i < 64; i++) {
      const round = i >> 4;
      let f: number, g: number;
      if (round === 0) { f = (b & c) | (~b & d); g = i; }
      else if (round === 1) { f = (b & d) | (c & ~d); g = 5 * i + 1; }
      else if (round === 2) { f = b ^ c ^ d; g = 3 * i + 5; }
      else { f = c ^ (b | ~d); g = 7 * i; }
      const sum = (a + f + sine[i] + words.getInt32((g & 15) * 4, true)) | 0;
      const shift = shifts[round * 4 + (i & 3)];
      a = d; d = c; c = b;
      b = (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0;
    }
    this.state[0] += a; this.state[1] += b; this.state[2] += c; this.state[3] += d;
  }

  update(data: Uint8Array): this {
    const used = this.length % 64;
    this.length += data.length;
    let pos = 0;
    if (used) {
      pos = Math.min(64 - used, data.length);
      this.tail.set(data.subarray(0, pos), used);
      if (used + pos < 64) return this;
      this.block(this.tail, 0);
    }
    for (; pos + 64 <= data.length; pos += 64) this.block(data, pos);
    this.tail.set(data.subarray(pos));
    return this;
  }

  hex(): string {
    const pad = new Uint8Array(1 + ((119 - this.length % 64) % 64) + 8);
    pad[0] = 128;
    const view = new DataView(pad.buffer);
    view.setUint32(pad.length - 8, this.length * 8, true);
    view.setUint32(pad.length - 4, Math.floor(this.length / 2 ** 29), true);
    this.update(pad);
    const bytes = new DataView(new ArrayBuffer(16));
    this.state.forEach((word, i) => bytes.setInt32(i * 4, word, true));
    return Array.from(new Uint8Array(bytes.buffer), b => b.toString(16).padStart(2, '0')).join('');
  }
}

export async function blobMd5(blob: Blob): Promise<string> {
  const hash = new Md5();
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return hash.hex();
    hash.update(value);
  }
}
