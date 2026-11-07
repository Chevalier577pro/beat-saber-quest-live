import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import test from "node:test";
import { liveServer } from "../server.js";

// Only session state is tested here; stream.test.js validates real AVC/AAC decoding.
const body = Buffer.from([0, 0, 0, 6, 0, 0, 0, 1, 0x65, 0x80]);
async function fixture() {
  const key = randomBytes(32).toString("hex");
  const server = await liveServer(key);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const headers = (session) => ({
    Authorization: "Bearer " + key,
    "X-Live-Session": session,
  });
  const post = (session, sequence) =>
    fetch(origin + "/api/ingest/pov", {
      method: "POST",
      body,
      headers: { ...headers(session), "X-Live-Sequence": String(sequence) },
    });
  const stop = (session) =>
    fetch(origin + "/api/ingest/pov", {
      method: "DELETE",
      headers: headers(session),
    });
  const state = async () => (await fetch(origin + "/api/live")).json();
  const close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return { origin, headers, post, stop, state, close };
}

test("a stopped or superseded publisher cannot resurrect a live stream", async () => {
  const f = await fixture();
  const first = "1111111111111111",
    second = "2222222222222222";
  try {
    assert.equal((await f.post(first, 0)).status, 202);
    assert.equal((await f.post(first, 1)).status, 204);
    const old = (await f.state()).pov;
    assert.ok(old);
    assert.equal((await f.post(first, 0)).status, 409);
    assert.equal((await f.post(first, 1)).status, 409);
    assert.equal((await f.post(second, 0)).status, 202);
    assert.equal((await f.post(first, 2)).status, 410);
    assert.equal((await f.post(second, 1)).status, 204);
    const current = (await f.state()).pov;
    assert.notEqual(current, old);
    await f.stop(first);
    assert.equal(
      (await f.state()).pov,
      current,
      "an old stop must not stop its replacement",
    );
    await f.stop(second);
    assert.equal((await f.post(second, 2)).status, 410);
    assert.equal((await f.state()).pov, null);
  } finally {
    await f.close();
  }
});

test("DELETE wins against an upload whose body is still arriving", async () => {
  const f = await fixture();
  const session = "3333333333333333";
  try {
    await f.post(session, 0);
    await f.post(session, 1);
    const upload = request(f.origin + "/api/ingest/pov", {
      method: "POST",
      headers: {
        ...f.headers(session),
        "Content-Length": body.length,
        "X-Live-Sequence": "2",
      },
    });
    const response = once(upload, "response");
    upload.write(body.subarray(0, 4));
    await f.stop(session);
    upload.end(body.subarray(4));
    const [result] = await response;
    result.resume();
    assert.equal(result.statusCode, 410);
    assert.equal((await f.state()).pov, null);
  } finally {
    await f.close();
  }
});

test("a server restart changes the decoder URL even when the session is reused", async () => {
  const session = "4444444444444444";
  const urls = [];
  for (let i = 0; i < 2; i++) {
    const f = await fixture();
    try {
      await f.post(session, 0);
      await f.post(session, 1);
      urls.push((await f.state()).pov);
    } finally {
      await f.close();
    }
  }
  assert.notEqual(urls[0], urls[1]);
});

test(
  "an interrupted upload releases its slot without blocking the next group",
  { timeout: 16_000 },
  async () => {
    const f = await fixture();
    const session = "5555555555555555";
    let upload;
    try {
      upload = request(f.origin + "/api/ingest/pov", {
        method: "POST",
        headers: { ...f.headers(session), "Content-Length": body.length },
      });
      upload.on("error", () => {});
      const response = once(upload, "response");
      upload.write(body.subarray(0, 4));
      const [result] = await response;
      result.resume();
      assert.equal(result.statusCode, 408);
      // The aborted body unwinds its async iterator on the next event turn.
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal((await f.post(session, 0)).status, 202);
    } finally {
      upload?.destroy();
      await f.close();
    }
  },
);
