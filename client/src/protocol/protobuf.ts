/**
 * Minimal deterministic protobuf wire helpers matching Go.
 * Fields are emitted in ascending field-number order with proto3-style
 * default omission. Varints are unsigned LEB128 (safe integers up to 2^53-1).
 */

export const WIRE_VARINT = 0;
export const WIRE_FIXED64 = 1;
export const WIRE_BYTES = 2;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class ProtoWriter {
  private readonly bytes: number[] = [];

  private appendByte(b: number): void {
    this.bytes.push(b & 0xff);
  }

  private appendVarint(value: number): void {
    let v = value;
    while (v >= 0x80) {
      this.appendByte((v % 128) | 0x80);
      v = Math.floor(v / 128);
    }
    this.appendByte(v);
  }

  private appendTag(field: number, wire: number): void {
    this.appendVarint(field * 8 + wire);
  }

  uint32(field: number, value: number): void {
    if (value === 0) return;
    this.appendTag(field, WIRE_VARINT);
    this.appendVarint(value >>> 0);
  }

  uint64(field: number, value: number): void {
    if (value === 0) return;
    this.appendTag(field, WIRE_VARINT);
    this.appendVarint(value);
  }

  bool(field: number, value: boolean): void {
    if (!value) return;
    this.appendTag(field, WIRE_VARINT);
    this.appendVarint(1);
  }

  string(field: number, value: string): void {
    if (value.length === 0) return;
    const encoded = encoder.encode(value);
    this.appendTag(field, WIRE_BYTES);
    this.appendVarint(encoded.length);
    for (const b of encoded) this.appendByte(b);
  }

  double(field: number, value: number): void {
    if (value === 0) return;
    this.appendTag(field, WIRE_FIXED64);
    const buf = new ArrayBuffer(8);
    new DataView(buf).setFloat64(0, value, true);
    const view = new Uint8Array(buf);
    for (const b of view) this.appendByte(b);
  }

  message(field: number, value: Uint8Array): void {
    if (value.length === 0) return;
    this.appendTag(field, WIRE_BYTES);
    this.appendVarint(value.length);
    for (const b of value) this.appendByte(b);
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

export class ProtoReader {
  private pos = 0;

  constructor(private readonly data: Uint8Array) {}

  get done(): boolean {
    return this.pos >= this.data.length;
  }

  readVarint(): number {
    let value = 0;
    let factor = 1;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.data.length) {
        throw new Error('truncated protobuf varint');
      }
      const b = this.data[this.pos++];
      value += (b & 0x7f) * factor;
      if ((b & 0x80) === 0) {
        return value;
      }
      factor *= 128;
    }
    throw new Error('protobuf varint too long');
  }

  readTag(): { field: number; wire: number } {
    const tag = this.readVarint();
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    if (field <= 0) {
      throw new Error(`invalid protobuf field number ${field}`);
    }
    return { field, wire };
  }

  readBytes(): Uint8Array {
    const length = this.readVarint();
    if (length > this.data.length - this.pos) {
      throw new Error('truncated protobuf length-delimited field');
    }
    const out = this.data.subarray(this.pos, this.pos + length);
    this.pos += length;
    return out;
  }

  readString(): string {
    return decoder.decode(this.readBytes());
  }

  readDouble(): number {
    if (this.data.length - this.pos < 8) {
      throw new Error('truncated protobuf fixed64');
    }
    const view = new DataView(this.data.buffer, this.data.byteOffset + this.pos, 8);
    this.pos += 8;
    return view.getFloat64(0, true);
  }

  skip(wire: number): void {
    switch (wire) {
      case WIRE_VARINT:
        this.readVarint();
        return;
      case WIRE_FIXED64:
        if (this.data.length - this.pos < 8) {
          throw new Error('truncated protobuf fixed64');
        }
        this.pos += 8;
        return;
      case WIRE_BYTES:
        this.readBytes();
        return;
      default:
        throw new Error(`unsupported protobuf wire type ${wire}`);
    }
  }
}

export function expectWire(field: number, wire: number, want: number): void {
  if (wire !== want) {
    throw new Error(`field ${field} has wire type ${wire}, want ${want}`);
  }
}

export function frame(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(payload.length + 1);
  out[0] = type;
  out.set(payload, 1);
  return out;
}

export function unframe(data: Uint8Array, wantType: number): Uint8Array {
  if (data.length === 0) {
    throw new Error('empty protocol frame');
  }
  if (data[0] !== wantType) {
    throw new Error(`unexpected message type ${data[0]}, want ${wantType}`);
  }
  return data.subarray(1);
}
