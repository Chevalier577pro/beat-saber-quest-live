import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { publicActivity } from "../activity.js";
import { liveServer } from "../server.js";

const sample = () => ({
  schema: 1,
  sequence: 0,
  phase: "Playing",
  activity: {
    name: "Beat Saber",
    details: "Artist - Song | Mapped by Mapper",
    state: "Expert+ | 🎯 123456 | 🔥 Combo: 42",
    assets: {
      large_image: "https://cdn.beatsaver.com/test.jpg",
      small_text: "Meta Quest",
    },
    timestamps: { start: 1_790_000_000, end: 1_790_000_180 },
  },
  song: {
    title: "Song",
    author: "Artist",
    difficulty: "Expert+",
    mappers: ["Mapper"],
  },
  metrics: { score: 123456, combo: 42 },
});

test("the public snapshot preserves Discord display fields and excludes private fields", () => {
  const value = sample();
  value.activity.secrets = { join: "private-lobby-code" };
  value.activity.party = { id: "private-party-id", size: [2, 5] };
  value.activity.assets.small_image = "javascript:alert(1)";
  value.token = "private-token";
  value.metrics.arbitrary = 999;
  const result = publicActivity(value);
  assert.equal(result.activity.details, value.activity.details);
  assert.equal(result.activity.state, value.activity.state);
  assert.deepEqual(result.activity.party, { size: [2, 5] });
  assert.equal(result.activity.assets.small_image, undefined);
  assert.equal(JSON.stringify(result).includes("private-"), false);
  assert.equal(result.metrics.arbitrary, undefined);
  assert.equal(publicActivity({ ...value, sequence: NaN }), null);
  assert.equal(publicActivity({ ...value, phase: "Unknown" }), null);
});

test("authenticated activity is updated, expires and cannot be revived after stop", async (t) => {
  const key = "a".repeat(64);
  const server = await liveServer(key);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const endpoint = origin + "/api/ingest/activity";
  const headers = {
    Authorization: "Bearer " + key,
    "X-Live-Session": "abcdef0123456789",
  };
  const read = async () => (await fetch(origin + "/api/activity")).json();
  const post = (value) =>
    fetch(endpoint, { method: "POST", headers, body: JSON.stringify(value) });
  try {
    assert.equal(
      (
        await fetch(endpoint, {
          method: "POST",
          body: JSON.stringify(sample()),
        })
      ).status,
      401,
    );
    assert.equal((await post({ schema: 1 })).status, 422);
    assert.equal(
      (await post({ ...sample(), extra: "x".repeat(33_000) })).status,
      413,
    );
    assert.equal((await post(sample())).status, 204);
    const state = await read();
    assert.equal(state.activity.metrics.score, 123456);
    assert.ok(state.updatedAt <= state.serverTime);
    assert.equal((await post(sample())).status, 409);
    assert.equal(
      (
        await post({
          ...sample(),
          sequence: 1,
          phase: "MainMenu",
          activity: { state: "Status: Main Menu" },
          song: {},
          metrics: {},
        })
      ).status,
      204,
    );
    assert.deepEqual((await read()).activity.metrics, {});
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 26_000 });
    assert.equal(
      (await read()).activity,
      null,
      "old gameplay must disappear when the Quest stops updating",
    );
    t.mock.timers.reset();
    assert.equal((await post({ ...sample(), sequence: 2 })).status, 204);
    const replacement = { ...headers, "X-Live-Session": "abcdef0123456780" };
    assert.equal(
      (
        await fetch(endpoint, {
          method: "POST",
          headers: replacement,
          body: JSON.stringify({ ...sample(), phase: "Lobby" }),
        })
      ).status,
      204,
    );
    assert.equal((await post({ ...sample(), sequence: 3 })).status, 410);
    assert.equal(
      (await fetch(endpoint, { method: "DELETE", headers })).status,
      204,
    );
    assert.equal(
      (await read()).activity.phase,
      "Lobby",
      "an old session must not erase its replacement",
    );
    assert.equal(
      (await fetch(endpoint, { method: "DELETE", headers: replacement }))
        .status,
      204,
    );
    assert.equal((await read()).activity, null);
    assert.equal((await post({ ...sample(), sequence: 3 })).status, 410);
  } finally {
    t.mock.timers.reset();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
