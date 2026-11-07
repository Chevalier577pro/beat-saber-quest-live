const status = document.querySelector('#status');
const audioButton = document.querySelector('#audio-toggle');
const program = document.querySelector('#program');
const cameras = Array.from(document.querySelectorAll('[data-camera]'), (element) => ({
  element,
  view: element.dataset.camera,
  video: element.querySelector('video'),
  placeholder: element.querySelector('.placeholder'),
  url: null,
  player: null,
  canvas: element.querySelector('canvas'),
  context: element.querySelector('canvas').getContext('2d', {alpha: false}),
}));

let programUrl = null;
let programPlayer = null;
let programGeneration = 0;
let hasAudio = false;
let wantsAudio = false;
const failedRealtime = new Set();

function updateAudio() {
  const enabled = hasAudio && !program.muted;
  audioButton.disabled = !hasAudio;
  audioButton.setAttribute('aria-pressed', String(enabled));
  audioButton.textContent = enabled ? 'Couper le son' : 'Activer le son';
  audioButton.title = hasAudio ? '' : 'Le flux avec audio est indisponible';
}

audioButton.addEventListener('click', async () => {
  if (!hasAudio) return;
  wantsAudio = program.muted;
  program.muted = !wantsAudio;
  if (wantsAudio) {
    try {
      await program.play();
    } catch {
      program.muted = true;
      wantsAudio = false;
    }
  }
  updateAudio();
});

function closeProgram() {
  programGeneration++;
  const wasOpen = Boolean(programUrl);
  programUrl = null;
  programPlayer?.destroy();
  programPlayer = null;
  if (wasOpen) {
    program.removeAttribute('src');
    program.load();
  }
  program.hidden = true;
  hasAudio = false;
  for (const camera of cameras) {
    camera.canvas.hidden = true;
    if (wasOpen) {
      camera.element.dataset.live = 'false';
      camera.placeholder.hidden = false;
    }
  }
  updateAudio();
}

function connectProgram(url, audio, realtime) {
  if (programUrl === url) return;
  closeProgram();
  for (const camera of cameras) disconnect(camera);
  programUrl = url;
  const generation = programGeneration;
  program.hidden = false;
  program.muted = !wantsAudio;
  hasAudio = audio;
  updateAudio();
  if (realtime && !failedRealtime.has(url) && window.mpegts?.getFeatureList().mseLivePlayback) {
    const socketUrl = new URL(realtime, location.href);
    socketUrl.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const player = window.mpegts.createPlayer({type: 'mpegts', isLive: true, url: socketUrl.href, hasAudio: audio}, {
      enableStashBuffer: false, lazyLoad: false,
      liveBufferLatencyChasing: true, liveBufferLatencyMaxLatency: 1.2, liveBufferLatencyMinRemain: .35,
      liveSync: true, liveSyncMaxLatency: .9, liveSyncTargetLatency: .4, liveSyncPlaybackRate: 1.1,
      autoCleanupSourceBuffer: true, autoCleanupMaxBackwardDuration: 8, autoCleanupMinBackwardDuration: 2,
    });
    programPlayer = player;
    player.on(window.mpegts.Events.ERROR, () => {
      if (programPlayer !== player) return;
      failedRealtime.add(url);
      closeProgram();
      connectProgram(url, audio, null);
    });
    player.attachMediaElement(program);
    player.load();
  } else if (program.canPlayType('application/vnd.apple.mpegurl')) {
    program.src = url;
  } else if (window.Hls?.isSupported()) {
    const player = new window.Hls({liveSyncDuration: .9, liveMaxLatencyDuration: 3, maxBufferLength: 3, backBufferLength: 2, maxLiveSyncPlaybackRate: 1.1});
    programPlayer = player;
    player.on(window.Hls.Events.ERROR, (_, detail) => {
      if (detail.fatal && programPlayer === player) closeProgram();
    });
    player.loadSource(url);
    player.attachMedia(program);
  } else {
    closeProgram();
    return;
  }
  program.play().catch(() => {
    program.muted = true;
    wantsAudio = false;
    updateAudio();
    program.play().catch(() => {});
  });
  const nextFrame = (callback) => {
    if (program.requestVideoFrameCallback) program.requestVideoFrameCallback(callback);
    else requestAnimationFrame(callback);
  };
  const draw = () => {
    if (programGeneration !== generation) return;
    if (program.readyState >= 2 && program.videoWidth > 0) {
      const width = program.videoWidth / 2;
      const height = program.videoHeight;
      // Both canvases use the same decoded frame and update in the same callback.
      for (const [index, camera] of cameras.entries()) {
        if (camera.canvas.width !== width) camera.canvas.width = width;
        if (camera.canvas.height !== height) camera.canvas.height = height;
        camera.context.drawImage(program, index * width, 0, width, height, 0, 0, width, height);
        camera.canvas.hidden = false;
        camera.placeholder.hidden = true;
        camera.element.dataset.live = 'true';
      }
    }
    nextFrame(draw);
  };
  nextFrame(draw);
}

program.addEventListener('error', () => {
  if (programUrl) closeProgram();
});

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
    if (feeds.sync) connectProgram(feeds.sync, feeds.audio === true, feeds.realtime);
    else {
      if (programUrl) closeProgram();
      for (const camera of cameras) connect(camera, feeds[camera.view]);
    }
    const live = Boolean(feeds.sync || feeds.pov || feeds.avatar);
    status.dataset.live = String(live);
    status.textContent = live ? 'En direct' : 'Hors ligne';
  } catch {
    status.textContent = 'Reconnexion…';
    status.dataset.live = 'false';
  } finally {
    setTimeout(refresh, 1000);
  }
}

refresh();
