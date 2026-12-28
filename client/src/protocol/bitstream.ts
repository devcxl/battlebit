/** LSB-first bit packing mirroring Go's bitWriter/bitReader. */

export class BitWriter {
  private readonly bytes: number[] = [];
  private bitPos = 0;

  writeBits(value: number, bitCount: number): void {
    const unsigned = this.toUnsigned(value, bitCount);
    for (let i = 0; i < bitCount; i++) {
      if (this.bitPos % 8 === 0) {
        this.bytes.push(0);
      }
      const bit = Math.floor(unsigned / 2 ** i) % 2;
      if (bit === 1) {
        this.bytes[this.bytes.length - 1] |= 1 << (this.bitPos % 8);
      }
      this.bitPos++;
    }
  }

  writeSigned(value: number, bitCount: number): void {
    this.writeBits(this.toUnsigned(value, bitCount), bitCount);
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }

  private toUnsigned(value: number, bitCount: number): number {
    const modulus = 2 ** bitCount;
    return ((Math.trunc(value) % modulus) + modulus) % modulus;
  }
}

export class BitReader {
  private bitPos = 0;

  constructor(private readonly data: Uint8Array) {}

  readBits(bitCount: number): number {
    if (bitCount < 0 || bitCount > 53) {
      throw new Error(`invalid bit width ${bitCount}`);
    }
    if (this.bitPos + bitCount > this.data.length * 8) {
      throw new Error(
        `unexpected end of bitstream: need ${bitCount} bits at ${this.bitPos}, have ${this.data.length * 8}`,
      );
    }
    let value = 0;
    for (let i = 0; i < bitCount; i++) {
      const byteIndex = Math.floor(this.bitPos / 8);
      const bitIndex = this.bitPos % 8;
      if ((this.data[byteIndex] >> bitIndex) & 1) {
        value += 2 ** i;
      }
      this.bitPos++;
    }
    return value;
  }

  readSigned(bitCount: number): number {
    const value = this.readBits(bitCount);
    const signBit = 2 ** (bitCount - 1);
    return value >= signBit ? value - 2 ** bitCount : value;
  }

  get position(): number {
    return this.bitPos;
  }

  get totalBits(): number {
    return this.data.length * 8;
  }
}
