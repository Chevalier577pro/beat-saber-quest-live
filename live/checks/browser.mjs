import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chromium } from "playwright";
import { liveServer } from "../server.js";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const artifacts =
  process.env.BROWSER_ARTIFACTS ||
  (await mkdtemp(join(tmpdir(), "beat-saber-live-")));
await mkdir(artifacts, { recursive: true });
process.env.DRP_TEST_SCRATCH = artifacts;
process.env.FFMPEG ||= "ffmpeg";
const key = randomBytes(32).toString("hex");
const server = await liveServer(key);
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const encode = (args) =>
  execFileSync(process.env.FFMPEG, ["-v", "error", ...args], {
    maxBuffer: 16e6,
    windowsHide: true,
  });
const video = encode([
  "-f",
  "lavfi",
  "-i",
  "testsrc2=size=1280x720:rate=30",
  "-f",
  "lavfi",
  "-i",
  "smptebars=size=1280x720:rate=30",
  "-filter_complex",
  "[0:v][1:v]hstack=inputs=2",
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
for (let i = 0; i + 4 < video.length; i++)
  if (
    video[i] === 0 &&
    video[i + 1] === 0 &&
    video[i + 2] === 0 &&
    video[i + 3] === 1 &&
    (video[i + 4] & 31) === 9
  )
    starts.push(i);
assert.equal(starts.length, 90);
const audio = encode([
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
const aac = [];
for (let i = 0; i < audio.length; ) {
  const size =
    ((audio[i + 3] & 3) << 11) | (audio[i + 4] << 3) | (audio[i + 5] >> 5);
  aac.push({
    time: Math.round((aac.length * 1024e6) / 48000),
    data: audio.subarray(i + 7, i + size),
  });
  i += size;
}
const timed = (time, data) => {
  const h = Buffer.alloc(8);
  h.writeUInt32BE(time);
  h.writeUInt32BE(data.length, 4);
  return Buffer.concat([h, data]);
};
const bodies = [];
for (let s = 0; s < 3; s++) {
  const frames = [];
  for (let f = 0; f < 30; f++) {
    const i = s * 30 + f;
    frames.push(
      timed(
        Math.round((f * 1e6) / 30),
        video.subarray(starts[i] + 6, starts[i + 1] ?? video.length),
      ),
    );
  }
  const block = Buffer.concat(frames),
    size = Buffer.alloc(4);
  size.writeUInt32BE(block.length);
  bodies.push(
    Buffer.concat([
      size,
      block,
      ...aac
        .filter((a) => a.time >= s * 1e6 && a.time < (s + 1) * 1e6)
        .map((a) => timed(a.time - s * 1e6, a.data)),
    ]),
  );
}
const headers = {
  Authorization: "Bearer " + key,
  "X-Live-Session": "0123456789abcdef",
  "X-Live-Audio": "1",
  "X-Live-Duration-Us": "1000000",
};
let index = 0;
async function upload() {
  const r = await fetch(origin + "/api/ingest/sync", {
    method: "POST",
    headers,
    body: bodies[index++ % 3],
  });
  assert.ok([202, 204].includes(r.status));
}
await upload();
await upload();
await upload();
const timer = setInterval(() => upload().catch(console.error), 1000);

let browser;
let metadataHeartbeat;
let metadataSequence = 0;
let currentActivity;
const metadataFailures = [];
try {
  const activity = {
    schema: 1,
    sequence: 0,
    phase: "Playing",
    activity: {
      name: "Beat Saber",
      details: "The Living Tombstone - I Got No Time | Mapped by SwervyMan",
      state: "Expert+ | 🎯 248764 | 🔥 Combo: 92 | ❌ 3 | 💥 1 | 💣 0",
      assets: {
        large_image: "https://example.test/cover.svg",
        small_text: "Meta Quest",
      },
      timestamps: {
        start: Math.floor(Date.now() / 1000) - 90,
        end: Math.floor(Date.now() / 1000) + 150,
      },
    },
    song: {
      title: "I Got No Time",
      author: "The Living Tombstone",
      mappers: ["SwervyMan"],
      difficulty: "Expert+",
    },
    metrics: {
      score: 248764,
      combo: 92,
      notesMissed: 3,
      notesBadCut: 1,
      bombsHit: 0,
    },
  };
  const metaHeaders = {
    Authorization: "Bearer " + key,
    "X-Live-Session": "abcdef0123456789",
  };
  const metadata = async (value) => {
    currentActivity = value;
    const r = await fetch(origin + "/api/ingest/activity", {
      method: "POST",
      headers: metaHeaders,
      body: JSON.stringify({ ...value, sequence: metadataSequence++ }),
    });
    assert.equal(r.status, 204);
  };
  await metadata(activity);
  metadataHeartbeat = setInterval(
    () =>
      metadata(currentActivity).catch((error) =>
        metadataFailures.push(error.message),
      ),
    8000,
  );
  browser = await chromium.launch({
    headless: true,
    ...(process.env.BROWSER_PATH
      ? { executablePath: process.env.BROWSER_PATH }
      : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1536, height: 1150 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("https://example.test/cover.svg", (r) =>
    r.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#1b2639"/><path d="M40 300 240 0M290 300 90 0" stroke="#e4718a" stroke-width="20"/><text x="24" y="265" font-family="sans-serif" font-size="24" fill="white">TEST SCENE</text></svg>',
    }),
  );
  await page.addInitScript(() => {
    window.drawn = [];
    const original = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      if (args[0] instanceof HTMLVideoElement) {
        window.drawn.push({ time: args[0].currentTime, x: args[1] });
        if (window.drawn.length > 120) window.drawn.splice(0, 2);
      }
      return original.apply(this, args);
    };
  });
  await page.goto(origin);
  await page.waitForFunction(
    () => document.querySelector("#song-title").textContent === "I Got No Time",
  );
  await page.waitForFunction(
    () => document.querySelectorAll("canvas:not([hidden])").length === 2,
  );
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1000);
  await page.locator("#fullscreen-all").click();
  await page.waitForFunction(
    () => document.fullscreenElement === document.querySelector("main"),
  );
  assert.equal(await page.locator(".pov").isVisible(), true);
  assert.equal(await page.locator(".avatar").isVisible(), true);
  await page.keyboard.press("f");
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.locator("#volume").fill("35");
  assert.equal(await page.locator("#program").evaluate((v) => v.volume), 0.35);
  await page.locator('button[data-layout="avatar"]').click();
  assert.equal(await page.locator(".pov").isVisible(), false);
  await page.locator(".avatar .fullscreen").click();
  await page.waitForFunction(
    () => document.fullscreenElement === document.querySelector("main"),
  );
  await page.locator("#exit-fullscreen").click();
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.reload();
  await page.waitForFunction(
    () => document.querySelectorAll("canvas:not([hidden])").length === 2,
  );
  assert.equal(await page.locator("#volume").inputValue(), "35");
  assert.equal(await page.locator(".pov").isVisible(), false);
  await page.locator('button[data-layout="both"]').click();
  await page.locator("#live-edge").click();
  await page.waitForTimeout(600);
  const pairs = await page.evaluate(() => window.drawn);
  assert.ok(pairs.length >= 10);
  for (let i = 0; i < pairs.length; i += 2) {
    assert.equal(pairs[i].time, pairs[i + 1].time);
    assert.equal(pairs[i].x, 0);
    assert.equal(pairs[i + 1].x, 1280);
  }
  assert.equal(
    await page.locator("#discord-details").innerText(),
    activity.activity.details,
  );
  assert.equal(
    await page.locator("#discord-state").innerText(),
    activity.activity.state,
  );
  assert.equal(
    await page.locator('[data-metric="combo"] strong').innerText(),
    "92",
  );
  assert.equal(await page.locator("#song-timer").isVisible(), true);
  await page.screenshot({
    path: process.env.DRP_TEST_SCRATCH + "/redesign-live-desktop.png",
    fullPage: true,
  });
  for (const width of [320, 390, 680, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
      "no overflow at " + width,
    );
  }
  await page.setViewportSize({ width: 390, height: 950 });
  await page.screenshot({
    path: process.env.DRP_TEST_SCRATCH + "/redesign-live-mobile.png",
    fullPage: true,
  });
  await page.locator("#cinema").click();
  assert.equal(await page.locator(".hero").isVisible(), false);
  assert.equal(await page.locator(".session-section").isVisible(), false);
  await page.keyboard.press("t");
  assert.equal(await page.locator(".hero").isVisible(), true);
  await page.addInitScript(() => {
    const Original = window.WebSocket;
    window.failSockets = true;
    window.WebSocket = class extends Original {
      constructor(url, ...rest) {
        const address = new URL(url);
        if (window.failSockets) address.port = "1";
        super(address.href, ...rest);
      }
    };
  });
  await page.reload();
  await page.waitForFunction(() => failedRealtime.size > 0);
  await page.waitForFunction(
    () => document.querySelectorAll("canvas:not([hidden])").length === 2,
  );
  await page.locator("#audio-toggle").click();
  await page.waitForFunction(() => !document.querySelector("#program").muted);
  await page.evaluate(() => {
    window.failSockets = false;
    probeAfter = 0;
  });
  await page.waitForFunction(
    () => programPlayer instanceof window.mpegts.MSEPlayer,
  );
  await page.waitForFunction(() => !document.querySelector("#program").muted);
  const menu = {
    schema: 1,
    sequence: 1,
    phase: "LevelSelect",
    activity: { state: "Status: Level Selection Menu" },
    song: {},
    metrics: {},
  };
  await metadata(menu);
  await page.waitForFunction(() => document.querySelector("#metrics").hidden);
  assert.equal(await page.locator("#song-timer").isVisible(), false);
  assert.equal(await page.locator("#song-cover").isVisible(), false);
  assert.equal(
    await page.locator("#discord-state").innerText(),
    menu.activity.state,
  );

  const unusual = {
    ...activity,
    song: {
      ...activity.song,
      title:
        "<img src=x onerror=alert(1)> " + "Très longue chanson ".repeat(12),
    },
    metrics: {
      score: 2147483647,
      combo: 1234567890,
      notesMissed: 12345,
      notesBadCut: 12345,
      bombsHit: 12345,
    },
  };
  await metadata(unusual);
  await page.waitForFunction(() =>
    document.querySelector("#song-title").textContent.startsWith("<img"),
  );
  assert.equal(
    await page.locator("#song-title img").count(),
    0,
    "song metadata is text, never HTML",
  );
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 950 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
      "long metadata must not overflow",
    );
  }
  const phone = await browser.newContext({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 844, height: 390 },
  });
  const phonePage = await phone.newPage();
  await phonePage.goto(origin);
  const phoneCards = await phonePage.locator(".camera").all();
  const phoneFirst = await phoneCards[0].boundingBox(),
    phoneSecond = await phoneCards[1].boundingBox();
  assert.equal(phoneFirst.x, phoneSecond.x);
  assert.ok(
    phoneSecond.y > phoneFirst.y,
    "landscape phones keep vertical views",
  );
  await phone.close();

  clearInterval(timer);
  clearInterval(metadataHeartbeat);
  await fetch(origin + "/api/ingest/activity", {
    method: "DELETE",
    headers: metaHeaders,
  });
  await fetch(origin + "/api/ingest/sync", { method: "DELETE", headers });
  await page.waitForFunction(
    () => document.querySelector("#status").textContent === "Hors ligne",
  );
  await page.waitForFunction(
    () => document.querySelector("#phase").textContent === "SESSION EN ATTENTE",
  );
  await page.setViewportSize({ width: 1536, height: 1100 });
  await page.screenshot({
    path: process.env.DRP_TEST_SCRATCH + "/redesign-offline-desktop.png",
    fullPage: true,
  });
  assert.deepEqual(metadataFailures, []);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      passed: true,
      metadata: "same Discord fields",
      responsiveWidths: 6,
      menuClearsStats: true,
      cinema: true,
      errors: 0,
      artifacts,
    }),
  );
} finally {
  clearInterval(timer);
  clearInterval(metadataHeartbeat);
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
