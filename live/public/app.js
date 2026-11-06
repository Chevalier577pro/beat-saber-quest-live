const status = document.querySelector('#status');
const cameras = Array.from(document.querySelectorAll('[data-camera]'), (element) => ({
  element,
  view: element.dataset.camera,
  video: element.querySelector('video'),
  placeholder: element.querySelector('.placeholder'),
  url: null,
  player: null,
}));

function disconnect(camera) {
  camera.player?.destroy();
  camera.player = null;
  if (camera.url) {
    camera.video.removeAttribute('src');
    camera.video.load();
  }
  camera.url = null;
  camera.element.dataset.live = 'false';
  camera.video.hidden = true;
  camera.placeholder.hidden = false;
}

function connect(camera, url) {
  if (url === camera.url) return;
  disconnect(camera);
  if (!url) return;
  const { video } = camera;
  camera.url = url;
  camera.element.dataset.live = 'true';
  camera.video.hidden = false;
  camera.placeholder.hidden = true;
  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = url;
  } else if (window.Hls?.isSupported()) {
    const player = new window.Hls({liveSyncDuration: 5, liveMaxLatencyDuration: 12});
    camera.player = player;
    player.on(window.Hls.Events.ERROR, (_, detail) => {
      if (detail.fatal && camera.player === player) disconnect(camera);
    });
    player.loadSource(url);
    player.attachMedia(video);
  } else {
    disconnect(camera);
    camera.placeholder.querySelector('p').textContent = 'Ce navigateur ne peut pas lire le flux.';
    return;
  }
  video.autoplay = true;
  video.play().catch(() => {});
}

for (const camera of cameras) {
  camera.video.addEventListener('error', () => disconnect(camera));
}

async function refresh() {
  try {
    const response = await fetch('/api/live', {signal: AbortSignal.timeout(7000)});
    if (!response.ok) throw new Error('Statut indisponible');
    const feeds = await response.json();
    for (const camera of cameras) connect(camera, feeds[camera.view]);
    const live = Boolean(feeds.pov || feeds.avatar);
    status.dataset.live = String(live);
    status.textContent = live ? 'En direct' : 'Hors ligne';
  } catch {
    status.textContent = 'Reconnexion…';
    status.dataset.live = 'false';
  } finally {
    setTimeout(refresh, 3500);
  }
}

refresh();
