import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { makeSegment, readGop } from './transport.js';

const maxBytes = 1_500_000;
const windowSize = 5;
const expiresAfter = 16_000;
const fps = 24;
const views = ['pov', 'avatar'];
const digest = (value) => createHash('sha256').update(value).digest();
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/hls.js', ['../node_modules/hls.js/dist/hls.light.min.js', 'text/javascript; charset=utf-8']],
]);

function send(res, status, type, body = '') {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

const json = (res, status, body) => send(res, status, 'application/json', JSON.stringify(body));

export async function liveServer(key) {
  const keyHash = key?.length >= 32 ? digest('Bearer ' + key) : null;
  const files = new Map(await Promise.all([...assets].map(async ([path, [name, type]]) => [
    path, [await readFile(new URL('public/' + name, import.meta.url)), type],
  ])));
  const cameras = new Map();
  const uploading = new Set();
  let nextStream = 0;

  return createServer(async (req, res) => {
    const path = req.url.split('?', 1)[0];
    const now = Date.now();
    for (const [view, feed] of cameras) {
      if (now - feed.last > expiresAfter) cameras.delete(view);
    }

    if (req.method === 'GET' && files.has(path)) {
      const [body, type] = files.get(path);
      return send(res, 200, type, body);
    }
    if (req.method === 'GET' && path === '/healthz') return json(res, 200, {ok: true});
    if (req.method === 'GET' && path === '/api/live') {
      return json(res, 200, Object.fromEntries(views.map((view) => {
        const feed = cameras.get(view);
        return [view, feed?.segments.length >= 2 ? '/live/' + view + '/' + feed.id + '/index.m3u8' : null];
      })));
    }

    const ingest = /^\/api\/ingest\/(pov|avatar)$/.exec(path);
    if (ingest && (req.method === 'POST' || req.method === 'DELETE')) {
      const view = ingest[1];
      if (!keyHash || !timingSafeEqual(keyHash, digest(req.headers.authorization ?? ''))) {
        return json(res, 401, {error: 'Clé de diffusion requise'});
      }
      const session = req.headers['x-live-session'] ?? '';
      if (!/^[a-f0-9]{16,32}$/.test(session)) return json(res, 400, {error: 'Session invalide'});
      if (req.method === 'DELETE') {
        if (cameras.get(view)?.session === session) cameras.delete(view);
        return send(res, 204, 'text/plain');
      }
      const length = Number(req.headers['content-length']);
      if (!Number.isSafeInteger(length) || length < 5) {
        return json(res, 400, {error: 'Segment invalide'});
      }
      if (length > maxBytes) return json(res, 413, {error: 'Segment trop volumineux'});
      if (uploading.has(view)) return json(res, 409, {error: 'Transfert déjà en cours'});
      uploading.add(view);
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const units = readGop(Buffer.concat(chunks), fps);
        if (!units) return json(res, 422, {error: 'Vidéo H.264 invalide'});
        const durationUs = Number(req.headers['x-live-duration-us'] ?? Math.round(units.length * 1e6 / fps));
        if (!Number.isSafeInteger(durationUs) || durationUs < 10_000 || durationUs > 5_000_000) {
          return json(res, 422, {error: 'Durée vidéo invalide'});
        }
        const ticks = Math.round(durationUs * 0.09);
        let feed = cameras.get(view);
        if (feed?.session !== session) {
          feed = {
            session, id: session + '-' + nextStream++, firstTick: 0,
            continuity: new Map(), segments: [], sequence: 0,
          };
          cameras.set(view, feed);
        }
        const data = makeSegment(units, ticks, feed.firstTick, feed.continuity);
        feed.segments.push({id: feed.sequence++, duration: ticks / 90_000, data});
        if (feed.segments.length > windowSize + 2) feed.segments.shift();
        feed.firstTick += ticks;
        feed.last = Date.now();
        return send(res, feed.segments.length >= 2 ? 204 : 202, 'text/plain');
      } catch {
        if (!res.destroyed) return json(res, 400, {error: 'Transfert interrompu'});
      } finally {
        uploading.delete(view);
      }
      return;
    }

    const hls = /^\/live\/(pov|avatar)\/([a-f0-9]{16,32}-\d+)\/(index\.m3u8|\d+\.ts)$/.exec(path);
    if (req.method === 'GET' && hls) {
      const [, view, session, file] = hls;
      const feed = cameras.get(view);
      if (feed?.id === session && file === 'index.m3u8') {
        const segments = feed.segments.slice(-windowSize);
        const lines = [
          '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:5',
          '#EXT-X-MEDIA-SEQUENCE:' + segments[0].id, '#EXT-X-INDEPENDENT-SEGMENTS',
        ];
        for (const segment of segments) lines.push('#EXTINF:' + segment.duration.toFixed(6) + ',', segment.id + '.ts');
        return send(res, 200, 'application/vnd.apple.mpegurl', lines.join('\n') + '\n');
      }
      const segment = feed?.id === session && feed.segments.find(({id}) => file === id + '.ts');
      if (segment) return send(res, 200, 'video/mp2t', segment.data);
    }
    return json(res, 404, {error: 'Introuvable'});
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await liveServer(process.env.LIVE_PUBLISH_KEY);
  const port = Number(process.env.PORT ?? 10000);
  server.listen(port, '0.0.0.0', () => console.log('Beat Saber Live écoute sur le port', port));
}
