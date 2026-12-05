import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import {
  makeProgramSegment,
  makeSegment,
  readGop,
  readProgram,
} from "./transport.js";
import { publicActivity } from "./activity.js";

const maxBytes = 1_500_000;
const windowSize = 5;
const expiresAfter = 16_000;
const fps = 24;
const views = ["pov", "avatar"];
const digest = (value) => createHash("sha256").update(value).digest();
const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.css", ["app.css", "text/css; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/favicon.svg", ["favicon.svg", "image/svg+xml"]],
  ["/social-card.png", ["social-card.png", "image/png"]],
  ["/activity-ui.js", ["activity-ui.js", "text/javascript; charset=utf-8"]],
  [
    "/fonts/barlow-condensed-semibold.woff2",
    ["fonts/barlow-condensed-semibold.woff2", "font/woff2"],
  ],
  ["/fonts/OFL.txt", ["fonts/OFL.txt", "text/plain; charset=utf-8"]],
  [
    "/hls.js",
    [
      "../node_modules/hls.js/dist/hls.light.min.js",
      "text/javascript; charset=utf-8",
    ],
  ],
  [
    "/mpegts.js",
    [
      "../node_modules/mpegts.js/dist/mpegts.js",
      "text/javascript; charset=utf-8",
    ],
  ],
]);

function send(res, status, type, body = "") {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

const json = (res, status, body) =>
  send(res, status, "application/json", JSON.stringify(body));

export async function liveServer(key) {
  const keyHash = key?.length >= 32 ? digest("Bearer " + key) : null;
  // PUBLIC_URL remplace l'adresse Render dans les métadonnées de la page.
  const publicUrl = (process.env.PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  const files = new Map(
    await Promise.all(
      [...assets].map(async ([path, [name, type]]) => {
        let body = await readFile(new URL("public/" + name, import.meta.url));
        if (publicUrl && path === "/")
          body = Buffer.from(
            body
              .toString("utf8")
              .replaceAll("https://beat-saber-quest-live.onrender.com", publicUrl),
          );
        return [path, [body, type]];
      }),
    ),
  );
  const cameras = new Map();
  const uploading = new Set();
  const retired = new Map();
  const bootId = randomBytes(4).toString("hex");
  let nextStream = 0;
  let presence = null;
  const sockets = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 1024,
  });
  const discard = (feed) => {
    for (const viewer of feed?.viewers ?? []) viewer.close(1001);
  };
  const retire = (view, session) => {
    retired.set(view + ":" + session, Date.now() + 120_000);
    if (retired.size > 128) retired.delete(retired.keys().next().value);
  };
  const cleanup = () => {
    const now = Date.now();
    for (const [id, until] of retired) if (until <= now) retired.delete(id);
    if (presence && now - presence.updatedAt > 25_000) presence = null;
    for (const [view, feed] of cameras) {
      if (now - feed.last > expiresAfter) {
        discard(feed);
        cameras.delete(view);
      }
    }
  };
  const housekeeper = setInterval(() => {
    cleanup();
    for (const viewer of sockets.clients) {
      if (viewer.alive === false) viewer.terminate();
      else {
        viewer.alive = false;
        viewer.ping();
      }
    }
  }, 15_000);
  housekeeper.unref();

  // A broken uplink must release its upload slot promptly instead of blocking
  // this session for Node's default five-minute request deadline.
  const server = createServer(
    {
      requestTimeout: 12_000,
      headersTimeout: 10_000,
      connectionsCheckingInterval: 1000,
    },
    async (req, res) => {
      const path = req.url.split("?", 1)[0];
      cleanup();

      if (req.method === "GET" && files.has(path)) {
        const [body, type] = files.get(path);
        return send(res, 200, type, body);
      }
      if (req.method === "GET" && path === "/healthz")
        return json(res, 200, { ok: true });
      if (req.method === "GET" && path === "/api/activity") {
        return json(res, 200, {
          activity: presence?.data ?? null,
          updatedAt: presence?.updatedAt ?? null,
          serverTime: Date.now(),
        });
      }
      if (req.method === "GET" && path === "/api/live") {
        const feeds = Object.fromEntries(
          views.map((view) => {
            const feed = cameras.get(view);
            return [
              view,
              feed?.segments.length >= 2
                ? "/live/" + view + "/" + feed.id + "/index.m3u8"
                : null,
            ];
          }),
        );
        const combined = cameras.get("sync");
        if (combined?.segments.length >= 2) {
          feeds.sync = "/live/sync/" + combined.id + "/index.m3u8";
          feeds.audio = combined.hasAudio;
          feeds.realtime = "/live/sync/" + combined.id + "/live.ts";
        }
        return json(res, 200, feeds);
      }

      const ingest = /^\/api\/ingest\/(pov|avatar|sync|activity)$/.exec(path);
      if (ingest && (req.method === "POST" || req.method === "DELETE")) {
        const view = ingest[1];
        if (
          !keyHash ||
          !timingSafeEqual(keyHash, digest(req.headers.authorization ?? ""))
        ) {
          return json(res, 401, { error: "Clé de diffusion requise" });
        }
        const session = req.headers["x-live-session"] ?? "";
        if (!/^[a-f0-9]{16,32}$/.test(session))
          return json(res, 400, { error: "Session invalide" });
        if (req.method === "DELETE") {
          retire(view, session);
          if (view === "activity" && presence?.session === session)
            presence = null;
          if (cameras.get(view)?.session === session) {
            discard(cameras.get(view));
            cameras.delete(view);
          }
          return send(res, 204, "text/plain");
        }
        const uploadId = view + ":" + session;
        if (retired.has(uploadId))
          return json(res, 410, { error: "Diffusion terminée" });
        const combined = view === "sync";
        const length = Number(req.headers["content-length"]);
        if (!Number.isSafeInteger(length) || length < 5) {
          return json(res, 400, { error: "Segment invalide" });
        }
        if (
          length >
          (view === "activity" ? 32_000 : combined ? 3_000_000 : maxBytes)
        )
          return json(res, 413, { error: "Segment trop volumineux" });
        if (uploading.has(uploadId) || uploading.size >= 6)
          return json(res, 409, { error: "Transfert déjà en cours" });
        const sequence =
          req.headers["x-live-sequence"] === undefined
            ? null
            : Number(req.headers["x-live-sequence"]);
        if (
          sequence !== null &&
          (!Number.isSafeInteger(sequence) || sequence < 0)
        )
          return json(res, 400, { error: "Ordre vidéo invalide" });
        uploading.add(uploadId);
        try {
          const chunks = [];
          let received = 0;
          for await (const chunk of req) {
            received += chunk.length;
            if (received > length)
              return json(res, 413, { error: "Segment trop volumineux" });
            chunks.push(chunk);
          }
          // A stop or a newer publisher may have arrived during this upload.
          if (retired.has(uploadId))
            return json(res, 410, { error: "Diffusion terminée" });
          const body = Buffer.concat(chunks);
          if (view === "activity") {
            let data;
            try {
              data = publicActivity(JSON.parse(body.toString("utf8")));
            } catch {}
            if (!data) return json(res, 422, { error: "Activité invalide" });
            if (
              presence?.session === session &&
              data.sequence <= presence.data.sequence
            )
              return json(res, 409, { error: "Activité déjà remplacée" });
            if (presence && presence.session !== session)
              retire(view, presence.session);
            presence = { session, data, updatedAt: Date.now() };
            return send(res, 204, "text/plain");
          }
          const units = combined ? null : readGop(body, fps);
          const durationUs = Number(
            req.headers["x-live-duration-us"] ??
              Math.round(((units?.length ?? 0) * 1e6) / fps),
          );
          if (
            !Number.isSafeInteger(durationUs) ||
            durationUs < 10_000 ||
            durationUs > (combined ? 2_000_000 : 5_000_000)
          ) {
            return json(res, 422, { error: "Durée vidéo invalide" });
          }
          const hasAudio = combined && req.headers["x-live-audio"] === "1";
          const program = combined
            ? readProgram(body, durationUs, hasAudio)
            : null;
          if (!units && !program)
            return json(res, 422, { error: "Vidéo H.264 invalide" });
          const ticks = Math.round(durationUs * 0.09);
          let feed = cameras.get(view);
          if (
            feed?.session === session &&
            sequence !== null &&
            sequence <= feed.lastSequence
          ) {
            return json(res, 409, { error: "Segment déjà remplacé" });
          }
          if (feed?.session !== session || feed.hasAudio !== hasAudio) {
            if (feed && feed.session !== session) retire(view, feed.session);
            discard(feed);
            feed = {
              session,
              id: session + "-" + bootId + "-" + nextStream++,
              firstTick: 0,
              lastSequence: -1,
              continuity: new Map(),
              segments: [],
              sequence: 0,
              hasAudio,
              viewers: new Set(),
            };
            cameras.set(view, feed);
          }
          const data = combined
            ? makeProgramSegment(program, feed.firstTick, feed.continuity)
            : makeSegment(units, ticks, feed.firstTick, feed.continuity);
          feed.segments.push({
            id: feed.sequence++,
            duration: ticks / 90_000,
            data,
          });
          if (feed.segments.length > (combined ? 14 : windowSize + 2))
            feed.segments.shift();
          for (const viewer of feed.viewers) {
            // A slow viewer reconnects at the live edge instead of accumulating delay.
            if (viewer.bufferedAmount > 1_500_000)
              viewer.close(1013, "Reconnecting at live edge");
            else if (viewer.readyState === WebSocket.OPEN) viewer.send(data);
          }
          feed.firstTick += ticks;
          if (sequence !== null) feed.lastSequence = sequence;
          feed.last = Date.now();
          return send(res, feed.segments.length >= 2 ? 204 : 202, "text/plain");
        } catch {
          if (!res.destroyed)
            return json(res, 400, { error: "Transfert interrompu" });
        } finally {
          uploading.delete(uploadId);
        }
        return;
      }

      const hls =
        /^\/live\/(pov|avatar|sync)\/([a-f0-9]{16,32}-[a-f0-9]{8}-\d+)\/(index\.m3u8|\d+\.ts)$/.exec(
          path,
        );
      if (req.method === "GET" && hls) {
        const [, view, session, file] = hls;
        const feed = cameras.get(view);
        if (feed?.id === session && file === "index.m3u8") {
          const segments = feed.segments.slice(
            view === "sync" ? -12 : -windowSize,
          );
          const lines = [
            "#EXTM3U",
            "#EXT-X-VERSION:3",
            "#EXT-X-TARGETDURATION:" +
              Math.max(
                1,
                Math.ceil(Math.max(...segments.map((s) => s.duration))),
              ),
            "#EXT-X-MEDIA-SEQUENCE:" + segments[0].id,
            "#EXT-X-INDEPENDENT-SEGMENTS",
          ];
          for (const segment of segments)
            lines.push(
              "#EXTINF:" + segment.duration.toFixed(6) + ",",
              segment.id + ".ts",
            );
          return send(
            res,
            200,
            "application/vnd.apple.mpegurl",
            lines.join("\n") + "\n",
          );
        }
        const segment =
          feed?.id === session &&
          feed.segments.find(({ id }) => file === id + ".ts");
        if (segment) return send(res, 200, "video/mp2t", segment.data);
      }
      return json(res, 404, { error: "Introuvable" });
    },
  );
  server.on("upgrade", (request, socket, head) => {
    const match =
      /^\/live\/sync\/([a-f0-9]{16,32}-[a-f0-9]{8}-\d+)\/live\.ts$/.exec(
        request.url,
      );
    const feed = cameras.get("sync");
    if (
      !match ||
      !feed ||
      feed.id !== match[1] ||
      Date.now() - feed.last > expiresAfter
    ) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (viewer) => {
      viewer.alive = true;
      viewer.on("pong", () => {
        viewer.alive = true;
      });
      feed.viewers.add(viewer);
      viewer.on("error", () => viewer.terminate());
      viewer.on("close", () => feed.viewers.delete(viewer));
      viewer.send(feed.segments.at(-1).data);
    });
  });
  server.on("close", () => {
    clearInterval(housekeeper);
    for (const viewer of sockets.clients) viewer.terminate();
    sockets.close();
  });
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const server = await liveServer(process.env.LIVE_PUBLISH_KEY);
  const port = Number(process.env.PORT ?? 10000);
  server.listen(port, "0.0.0.0", () =>
    console.log("Beat Saber Live écoute sur le port", port),
  );
}
