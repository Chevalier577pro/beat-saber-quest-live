// H.264 access units arrive prefixed with their length, one GOP per upload.
// Wrap them in MPEG-TS for HLS without decoding or re-encoding on Render.
const packetSize = 188;
const videoPid = 0x100;
const pmtPid = 0x1000;
const aud = Buffer.from([0, 0, 0, 1, 9, 0xf0]);

function withCrc(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte << 24;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
    }
  }
  const table = Buffer.alloc(1 + bytes.length + 4);
  table.set(bytes, 1);
  table.writeUInt32BE(crc >>> 0, table.length - 4);
  return table;
}

const pat = withCrc([0x00, 0xb0, 0x0d, 0, 1, 0xc1, 0, 0, 0, 1, 0xf0, 0x00]);
const pmt = withCrc([0x02, 0xb0, 0x12, 0, 1, 0xc1, 0, 0, 0xe1, 0, 0xf0, 0,
  0x1b, 0xe1, 0, 0xf0, 0]);

function packetize(packets, continuity, pid, bytes, pcr, keyframe) {
  let offset = 0;
  while (offset < bytes.length) {
    const first = offset === 0;
    const hasClock = first && pcr !== undefined;
    const payload = Math.min(bytes.length - offset, hasClock ? 176 : 184);
    const packet = Buffer.alloc(packetSize, 0xff);
    packet[0] = 0x47;
    packet[1] = (first ? 0x40 : 0) | (pid >> 8);
    packet[2] = pid & 0xff;
    const adaptation = 184 - payload;
    const counter = continuity.get(pid) ?? 0;
    packet[3] = (adaptation ? 0x30 : 0x10) | counter;
    continuity.set(pid, (counter + 1) & 15);
    if (adaptation) packet[4] = adaptation - 1;
    if (adaptation > 1) packet[5] = 0;
    if (hasClock) {
      const clock = pcr % (2 ** 33);
      packet[5] = keyframe ? 0x50 : 0x10;
      packet.writeUInt32BE(Math.floor(clock / 2), 6);
      packet[10] = ((clock % 2) << 7) | 0x7e;
      packet[11] = 0;
    }
    bytes.copy(packet, 4 + adaptation, offset, offset + payload);
    packets.push(packet);
    offset += payload;
  }
}

function videoPes(unit, timestamp) {
  const pts = timestamp % (2 ** 33);
  const header = Buffer.from([
    0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5,
    0x21 | ((Math.floor(pts / 2 ** 30) & 7) << 1),
    (pts >>> 22) & 0xff, 1 | ((pts >>> 14) & 0xfe),
    (pts >>> 7) & 0xff, 1 | ((pts & 0x7f) << 1),
  ]);
  return Buffer.concat([header, aud, unit]);
}

export function readGop(body, fps) {
  const units = [];
  for (let offset = 0; offset < body.length;) {
    if (offset + 4 > body.length) return null;
    const size = body.readUInt32BE(offset);
    offset += 4;
    if (size < 5 || offset + size > body.length || units.length >= fps * 5) return null;
    const unit = body.subarray(offset, offset + size);
    if (unit[0] !== 0 || unit[1] !== 0 ||
        (unit[2] !== 1 && (unit[2] !== 0 || unit[3] !== 1))) return null;
    units.push(unit);
    offset += size;
  }
  return units.length ? units : null;
}

export function makeSegment(units, ticks, firstTick, continuity) {
  const packets = [];
  packetize(packets, continuity, 0, pat);
  packetize(packets, continuity, pmtPid, pmt);
  for (const [index, unit] of units.entries()) {
    const pcr = firstTick + Math.round(index * ticks / units.length);
    packetize(packets, continuity, videoPid, videoPes(unit, pcr + 63000), pcr, index === 0);
  }
  return Buffer.concat(packets);
}
