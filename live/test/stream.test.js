import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { liveServer } from "../server.js";
import { WebSocket } from "ws";

const ffmpeg = process.env.FFMPEG || "ffmpeg";
let available = true;
try {
  execFileSync(ffmpeg, ["-version"], { stdio: "ignore", windowsHide: true });
} catch {
  available = false;
}

function encode(args) {
  return execFileSync(ffmpeg, ["-v", "error", ...args], {
    maxBuffer: 16_000_000,
    windowsHide: true,
  });
}

function videoFrames() {
  const bytes = encode([
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=1280x720:rate=30",
    "-filter_complex",
    "[0:v]split=2[l][r];[l][r]hstack=inputs=2",
    "-t",
    "3",
    "-an",
    "-pix_fmt",
    "yuv420p",
    "-c:v",
    "libx264",
    "-profile:v",
    "baseline",
    "-preset",
    "ultrafast",
    "-b:v",
    "7M",
    "-x264-params",
    "aud=1:keyint=30:min-keyint=30:scenecut=0",
    "-f",
    "h264",
    "pipe:1",
  ]);
  const starts = [];
  for (let i = 0; i + 4 < bytes.length; i++) {
    if (
      bytes[i] === 0 &&
      bytes[i + 1] === 0 &&
      bytes[i + 2] === 0 &&
      bytes[i + 3] === 1 &&
      (bytes[i + 4] & 31) === 9
    )
      starts.push(i);
  }
  assert.equal(starts.length, 90);
  return starts.map((start, index) =>
    bytes.subarray(start + 6, starts[index + 1] ?? bytes.length),
  );
}

function audioFrames() {
  const bytes = encode([
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=1000:sample_rate=48000",
    "-t",
    "3",
    "-ac",
    "2",
    "-c:a",
    "aac",
    "-b:a",
    "160k",
    "-f",
    "adts",
    "pipe:1",
  ]);
  const frames = [];
  for (let offset = 0; offset < bytes.length; ) {
    assert.equal(bytes[offset], 0xff);
    const size =
      ((bytes[offset + 3] & 3) << 11) |
      (bytes[offset + 4] << 3) |
      (bytes[offset + 5] >> 5);
    frames.push({
      time: Math.round((frames.length * 1024e6) / 48000),
      data: bytes.subarray(offset + 7, offset + size),
    });
    offset += size;
  }
  return frames;
}

function timed(time, bytes) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(time);
  header.writeUInt32BE(bytes.length, 4);
  return Buffer.concat([header, bytes]);
}

test(
  "one 2560×720 HLS program preserves video and game audio timestamps",
  { skip: !available, timeout: 30_000 },
  async () => {
    const key = randomBytes(32).toString("hex");
    const server = await liveServer(key);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    const headers = {
      Authorization: "Bearer " + key,
      "X-Live-Session": "0123456789abcdef",
      "X-Live-Audio": "1",
      "X-Live-Duration-Us": "1000000",
    };
    let viewer;
    try {
      assert.equal(
        (
          await fetch(origin + "/api/ingest/sync", {
            method: "POST",
            body: "unauthorized",
          })
        ).status,
        401,
      );
      assert.equal(
        (
          await fetch(origin + "/api/ingest/sync", {
            method: "POST",
            headers,
            body: Buffer.alloc(12),
          })
        ).status,
        422,
      );
      const video = videoFrames();
      const audio = audioFrames();
      const bodies = [];
      for (let second = 0; second < 3; second++) {
        const picture = Buffer.concat(
          video
            .slice(second * 30, (second + 1) * 30)
            .map((frame, index) =>
              timed(Math.round((index * 1e6) / 30), frame),
            ),
        );
        const size = Buffer.alloc(4);
        size.writeUInt32BE(picture.length);
        const sound = audio
          .filter(
            (frame) =>
              frame.time >= second * 1e6 && frame.time < (second + 1) * 1e6,
          )
          .map((frame) => timed(frame.time - second * 1e6, frame.data));
        const body = Buffer.concat([size, picture, ...sound]);
        bodies.push(body);
        const response = await fetch(origin + "/api/ingest/sync", {
          method: "POST",
          headers,
          body,
        });
        assert.equal(response.status, second === 0 ? 202 : 204);
      }
      const status = await (await fetch(origin + "/api/live")).json();
      assert.equal(status.audio, true);
      assert.match(status.sync, /^\/live\/sync\//);
      const playlist = await (await fetch(origin + status.sync)).text();
      const names = playlist.match(/^\d+\.ts$/gm);
      assert.equal(names.length, 3);
      const packets = [];
      for (const name of names) {
        packets.push(
          Buffer.from(
            await (
              await fetch(new URL(name, origin + status.sync))
            ).arrayBuffer(),
          ),
        );
      }
      const transport = Buffer.concat(packets);
      viewer = new WebSocket(origin.replace("http:", "ws:") + status.realtime);
      const firstPacket = once(viewer, "message");
      await once(viewer, "open");
      assert.deepEqual(
        (await firstPacket)[0],
        packets.at(-1),
        "a live viewer starts with the latest GOP",
      );
      const nextPacket = once(viewer, "message");
      assert.equal(
        (
          await fetch(origin + "/api/ingest/sync", {
            method: "POST",
            headers,
            body: bodies[0],
          })
        ).status,
        204,
      );
      const pushed = (await nextPacket)[0];
      assert.ok(
        pushed.length > 188 && pushed[0] === 0x47,
        "new GOPs are pushed without playlist polling",
      );
      const decoded = execFileSync(
        ffmpeg,
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-xerror",
          "-f",
          "mpegts",
          "-i",
          "pipe:0",
          "-map",
          "0:v",
          "-f",
          "framemd5",
          "pipe:1",
        ],
        { input: transport, encoding: "utf8", windowsHide: true },
      );
      assert.match(decoded, /#dimensions 0: 2560x720/);
      assert.equal(
        decoded.split("\n").filter((line) => /^0,/.test(line)).length,
        90,
      );
      const pcm = execFileSync(
        ffmpeg,
        [
          "-v",
          "error",
          "-xerror",
          "-f",
          "mpegts",
          "-i",
          "pipe:0",
          "-map",
          "0:a",
          "-ar",
          "48000",
          "-ac",
          "2",
          "-f",
          "s16le",
          "pipe:1",
        ],
        { input: transport, windowsHide: true },
      );
      assert.ok(
        pcm.length >= 3 * 48000 * 4,
        "all three seconds of audio decode",
      );
      assert.ok(
        pcm.some((byte) => byte !== 0),
        "audio is audible",
      );
      // Inspect demuxed packet timestamps as well as successful playback.
      const timing = spawnSync(
        ffmpeg,
        [
          "-hide_banner",
          "-loglevel",
          "info",
          "-debug_ts",
          "-f",
          "mpegts",
          "-i",
          "pipe:0",
          "-map",
          "0",
          "-c",
          "copy",
          "-f",
          "null",
          "-",
        ],
        { input: transport, windowsHide: true, encoding: "utf8" },
      );
      assert.equal(timing.status, 0);
      const clocks = { video: [], audio: [] };
      for (const match of timing.stderr.matchAll(
        /demuxer ->[^\n]*type:(video|audio)[^\n]*?pkt_pts_time:([\d.-]+)/g,
      )) {
        clocks[match[1]].push(Number(match[2]));
      }
      assert.equal(clocks.video.length, 90);
      assert.ok(clocks.audio.length >= 140);
      for (const values of Object.values(clocks)) {
        assert.ok(
          values.every(
            (value, index) => index === 0 || value > values[index - 1],
          ),
          "timestamps stay monotonic",
        );
      }
      assert.ok(
        Math.abs(clocks.video[0] - clocks.audio[0]) < 0.022,
        "audio starts within one AAC packet",
      );
      assert.ok(
        Math.abs(clocks.video.at(-1) - clocks.audio.at(-1)) < 0.05,
        "audio and video do not drift",
      );
      assert.equal(
        (
          await fetch(origin + "/api/ingest/sync", {
            method: "DELETE",
            headers,
          })
        ).status,
        204,
      );
      assert.deepEqual(await (await fetch(origin + "/api/live")).json(), {
        pov: null,
        avatar: null,
      });
    } finally {
      viewer?.terminate();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  },
);
