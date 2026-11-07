// H.264 access units arrive prefixed with their length, one GOP per upload.
// Wrap them in MPEG-TS for HLS without decoding or re-encoding on Render.
const packetSize = 188;
const videoPid = 0x100;
const audioPid = 0x101;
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
const audioPmt = withCrc([0x02, 0xb0, 0x17, 0, 1, 0xc1, 0, 0, 0xe1, 0, 0xf0, 0,
  0x1b, 0xe1, 0, 0xf0, 0, 0x0f, 0xe1, 1, 0xf0, 0]);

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

function pes(unit, timestamp, audio = false) {
  const pts = timestamp % (2 ** 33);
  const length = audio ? unit.length + 8 : 0;
  const header = Buffer.from([
    0, 0, 1, audio ? 0xc0 : 0xe0, length >> 8, length & 0xff, 0x84, 0x80, 5,
    0x21 | ((Math.floor(pts / 2 ** 30) & 7) << 1),
    (pts >>> 22) & 0xff, 1 | ((pts >>> 14) & 0xfe),
    (pts >>> 7) & 0xff, 1 | ((pts & 0x7f) << 1),
  ]);
  return Buffer.concat(audio ? [header, unit] : [header, aud, unit]);
}

function annexB(unit) {
  return unit.length >= 5 && unit[0] === 0 && unit[1] === 0 &&
    (unit[2] === 1 || (unit[2] === 0 && unit[3] === 1));
}

export function readGop(body, fps) {
  const units = [];
  for (let offset = 0; offset < body.length;) {
    if (offset + 4 > body.length) return null;
    const size = body.readUInt32BE(offset);
    offset += 4;
    if (size < 5 || offset + size > body.length || units.length >= fps * 5) return null;
    const unit = body.subarray(offset, offset + size);
    if (!annexB(unit)) return null;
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
    packetize(packets, continuity, videoPid, pes(unit, pcr + 63000), pcr, index === 0);
  }
  return Buffer.concat(packets);
}

// A program starts with the video block size. Each block contains a timestamp
// relative to the GOP, the access unit size, and the encoded bytes.
export function readProgram(body, durationUs, hasAudio) {
  if (body.length < 12) return null;
  const videoEnd = body.readUInt32BE(0) + 4;
  if (videoEnd < 12 || videoEnd > body.length || (!hasAudio && videoEnd !== body.length)) return null;
  const video = readTimedUnits(body, 4, videoEnd, durationUs, false);
  const audio = readTimedUnits(body, videoEnd, body.length, durationUs, true);
  if (!video?.length || video[0].time !== 0 || !audio) return null;
  return {video, audio, hasAudio};
}

function readTimedUnits(body, offset, end, durationUs, audio) {
  const units = [];
  let previous = -1;
  while (offset < end) {
    if (end - offset < 8 || units.length >= 250) return null;
    const time = body.readUInt32BE(offset);
    const size = body.readUInt32BE(offset + 4);
    offset += 8;
    if (time <= previous || time >= durationUs || !size || offset + size > end) return null;
    const data = body.subarray(offset, offset + size);
    if (audio ? size > 8191 - 7 : !annexB(data)) return null;
    units.push({time, data, audio});
    previous = time;
    offset += size;
  }
  return units;
}

function addAdts(aac) {
  const size = aac.length + 7;
  // AAC-LC, 48 kHz, stereo. The Android encoder uses this same format.
  return Buffer.concat([Buffer.from([
    0xff, 0xf1, 0x4c, 0x80 | (size >> 11), (size >> 3) & 0xff,
    ((size & 7) << 5) | 0x1f, 0xfc,
  ]), aac]);
}

export function makeProgramSegment(program, firstTick, continuity) {
  const packets = [];
  packetize(packets, continuity, 0, pat);
  packetize(packets, continuity, pmtPid, program.hasAudio ? audioPmt : pmt);
  const timeline = [...program.video, ...program.audio].sort((a, b) => a.time - b.time);
  for (const unit of timeline) {
    const clock = firstTick + Math.round(unit.time * 0.09);
    if (unit.audio) {
      packetize(packets, continuity, audioPid, pes(addAdts(unit.data), clock + 63_000, true));
    } else {
      packetize(packets, continuity, videoPid, pes(unit.data, clock + 63_000), clock, unit.time === 0);
    }
  }
  return Buffer.concat(packets);
}
