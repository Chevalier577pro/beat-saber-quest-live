const status = document.querySelector("#status");
const audioButton = document.querySelector("#audio-toggle");
const program = document.querySelector("#program");
const main = document.querySelector("main");
const volume = document.querySelector("#volume");
const liveEdge = document.querySelector("#live-edge");
const hint = document.querySelector("#viewer-hint");
const preferences = {
  get(key, fallback) {
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {}
  },
};
const cameras = Array.from(
  document.querySelectorAll("[data-camera]"),
  (element) => ({
    element,
    view: element.dataset.camera,
    video: element.querySelector("video"),
    placeholder: element.querySelector(".placeholder"),
    url: null,
    player: null,
    canvas: element.querySelector("canvas"),
    context: element.querySelector("canvas").getContext("2d", { alpha: false }),
  }),
);

let programUrl = null;
let programPlayer = null;
let programGeneration = 0;
let hasAudio = false;
let wantsAudio = false;
const failedRealtime = new Set();
let probe = null;
let probeAfter = 0;
let connectedAt = 0;
let lastFrameAt = 0;
let lastMediaTime = -1;
let savedLayout = null;
let refreshing = false;
let refreshTimer;
volume.value = String(
  Math.max(0, Math.min(100, Number(preferences.get("volume", "80")) || 0)),
);
program.volume = Number(volume.value) / 100;

function setLayout(layout) {
  if (!["both", "pov", "avatar"].includes(layout)) layout = "both";
  main.dataset.layout = layout;
  for (const button of document.querySelectorAll("button[data-layout]")) {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.layout === layout),
    );
  }
  preferences.set("layout", layout);
}
setLayout(preferences.get("layout", "both"));
for (const button of document.querySelectorAll("button[data-layout]"))
  button.addEventListener("click", () => setLayout(button.dataset.layout));
function setCinema(enabled) {
  main.classList.toggle("cinema", enabled);
  document
    .querySelector("#cinema")
    .setAttribute("aria-pressed", String(enabled));
  document
    .querySelector("#cinema")
    .setAttribute(
      "aria-label",
      enabled ? "Quitter le mode cinéma" : "Activer le mode cinéma",
    );
}
document
  .querySelector("#cinema")
  .addEventListener("click", () =>
    setCinema(!main.classList.contains("cinema")),
  );
async function toggleFullscreen() {
  if (document.fullscreenElement) return document.exitFullscreen?.();
  try {
    await main.requestFullscreen();
  } catch {
    setCinema(true);
  }
}
document
  .querySelector("#fullscreen-all")
  .addEventListener("click", toggleFullscreen);
for (const camera of cameras)
  camera.element
    .querySelector(".fullscreen")
    .addEventListener("click", async () => {
      savedLayout = main.dataset.layout;
      setLayout(camera.view);
      try {
        await main.requestFullscreen();
      } catch {
        savedLayout = null;
      }
    });
document.addEventListener("fullscreenchange", () => {
  document.querySelector("#exit-fullscreen").hidden =
    !document.fullscreenElement;
  if (!document.fullscreenElement && savedLayout) {
    setLayout(savedLayout);
    savedLayout = null;
  }
});
document
  .querySelector("#exit-fullscreen")
  .addEventListener("click", () => document.exitFullscreen?.());
document
  .querySelector("#copy-link")
  .addEventListener("click", async (event) => {
    const button = event.currentTarget;
    const label = button.querySelector("span");
    button.dataset.feedback = "true";
    try {
      await navigator.clipboard.writeText(location.origin + "/");
      label.textContent = "Lien copié";
    } catch {
      label.textContent = "Adresse en haut";
    }
    setTimeout(() => {
      label.textContent = "Partager le live";
      delete button.dataset.feedback;
    }, 1800);
  });
function seekLive() {
  if (!program.buffered.length) return;
  const edge = program.buffered.end(program.buffered.length - 1);
  const start = program.buffered.start(program.buffered.length - 1);
  if (edge - program.currentTime > 0.6)
    program.currentTime = Math.max(start, edge - 0.3);
  program.play().catch(() => {});
}
liveEdge.addEventListener("click", seekLive);
volume.addEventListener("input", () => {
  program.volume = Number(volume.value) / 100;
  preferences.set("volume", volume.value);
  updateAudio();
});
document.addEventListener("keydown", (event) => {
  if (
    event.repeat ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.target.closest('input,textarea,select,[contenteditable="true"]')
  )
    return;
  if (event.key.toLowerCase() === "f") {
    event.preventDefault();
    toggleFullscreen();
  }
  if (
    event.key.toLowerCase() === "t" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.target.closest('input,textarea,select,[contenteditable="true"]')
  ) {
    event.preventDefault();
    setCinema(!main.classList.contains("cinema"));
  }
  if (
    event.key.toLowerCase() === "m" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.target.closest('input,textarea,select,[contenteditable="true"]')
  ) {
    event.preventDefault();
    audioButton.click();
  }
});

function updateAudio() {
  const enabled = hasAudio && !program.muted && program.volume > 0;
  audioButton.disabled = !hasAudio;
  audioButton.setAttribute("aria-pressed", String(enabled));
  audioButton.textContent = enabled ? "Couper le son" : "Activer le son";
  audioButton.title = hasAudio ? "" : "Le flux avec audio est indisponible";
}

audioButton.addEventListener("click", async () => {
  if (!hasAudio) return;
  wantsAudio = program.muted || program.volume === 0;
  if (wantsAudio && program.volume === 0) {
    volume.value = "80";
    program.volume = 0.8;
    preferences.set("volume", "80");
  }
  program.muted = !wantsAudio;
  updateAudio();
  if (wantsAudio) {
    try {
      await program.play();
    } catch (error) {
      if (error.name === "NotAllowedError") {
        program.muted = true;
        wantsAudio = false;
      }
    }
  }
  updateAudio();
});

function closeProgram() {
  programGeneration++;
  const wasOpen = Boolean(programUrl);
  programUrl = null;
  const previous = programPlayer;
  programPlayer = null;
  previous?.destroy();
  probe?.close();
  probe = null;
  if (wasOpen) {
    program.removeAttribute("src");
    program.load();
  }
  program.hidden = true;
  hasAudio = false;
  liveEdge.disabled = true;
  for (const camera of cameras) {
    camera.canvas.hidden = true;
    camera.element.dataset.phase = "";
    camera.element.querySelector(".resolution").textContent = "";
    if (wasOpen) {
      camera.element.dataset.live = "false";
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
  connectedAt = performance.now();
  lastFrameAt = 0;
  lastMediaTime = -1;
  liveEdge.disabled = false;
  const generation = programGeneration;
  program.hidden = false;
  program.muted = !wantsAudio;
  hasAudio = audio;
  updateAudio();
  if (
    realtime &&
    !failedRealtime.has(url) &&
    window.mpegts?.getFeatureList().mseLivePlayback
  ) {
    const socketUrl = new URL(realtime, location.href);
    socketUrl.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const player = window.mpegts.createPlayer(
      { type: "mpegts", isLive: true, url: socketUrl.href, hasAudio: audio },
      {
        enableStashBuffer: false,
        lazyLoad: false,
        liveBufferLatencyChasing: true,
        liveBufferLatencyMaxLatency: 1.2,
        liveBufferLatencyMinRemain: 0.35,
        liveSync: true,
        liveSyncMaxLatency: 0.9,
        liveSyncTargetLatency: 0.4,
        liveSyncPlaybackRate: 1.1,
        autoCleanupSourceBuffer: true,
        autoCleanupMaxBackwardDuration: 8,
        autoCleanupMinBackwardDuration: 2,
      },
    );
    programPlayer = player;
    player.on(window.mpegts.Events.ERROR, () => {
      if (programPlayer !== player) return;
      failedRealtime.add(url);
      if (failedRealtime.size > 8)
        failedRealtime.delete(failedRealtime.values().next().value);
      probeAfter = Date.now() + 10_000;
      closeProgram();
      connectProgram(url, audio, null);
    });
    player.attachMediaElement(program);
    player.load();
  } else if (program.canPlayType("application/vnd.apple.mpegurl")) {
    program.src = url;
  } else if (window.Hls?.isSupported()) {
    const player = new window.Hls({
      liveSyncDuration: 0.9,
      liveMaxLatencyDuration: 3,
      maxBufferLength: 3,
      backBufferLength: 2,
      maxLiveSyncPlaybackRate: 1.1,
    });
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
  program.play().catch((error) => {
    if (programGeneration !== generation) return;
    if (error.name === "NotAllowedError") {
      program.muted = true;
      wantsAudio = false;
      updateAudio();
      program.play().catch(() => {});
    }
  });
  const nextFrame = (callback) => {
    if (program.requestVideoFrameCallback)
      program.requestVideoFrameCallback(callback);
    else requestAnimationFrame(callback);
  };
  const draw = () => {
    if (programGeneration !== generation) return;
    if (program.readyState >= 2 && program.videoWidth > 0) {
      if (program.currentTime !== lastMediaTime) {
        lastFrameAt = performance.now();
        lastMediaTime = program.currentTime;
      }
      const width = program.videoWidth / 2;
      const height = program.videoHeight;
      // Both canvases use the same decoded frame and update in the same callback.
      for (const [index, camera] of cameras.entries()) {
        if (camera.canvas.width !== width) camera.canvas.width = width;
        if (camera.canvas.height !== height) camera.canvas.height = height;
        camera.context.drawImage(
          program,
          index * width,
          0,
          width,
          height,
          0,
          0,
          width,
          height,
        );
        if (camera.canvas.hidden) camera.canvas.hidden = false;
        if (!camera.placeholder.hidden) camera.placeholder.hidden = true;
        if (camera.element.dataset.live !== "true")
          camera.element.dataset.live = "true";
        const resolution = camera.element.querySelector(".resolution");
        if (resolution.textContent !== height + "p")
          resolution.textContent = height + "p";
      }
    }
    nextFrame(draw);
  };
  nextFrame(draw);
}

program.addEventListener("error", () => {
  if (programUrl) closeProgram();
});
program.addEventListener("canplay", () => {
  if (programUrl && program.paused) program.play().catch(() => {});
});

function disconnect(camera) {
  camera.player?.destroy();
  camera.player = null;
  if (camera.url) {
    camera.video.removeAttribute("src");
    camera.video.load();
  }
  camera.url = null;
  camera.element.dataset.live = "false";
  camera.video.hidden = true;
  camera.placeholder.hidden = false;
}

function connect(camera, url) {
  if (url === camera.url) return;
  disconnect(camera);
  if (!url) return;
  const { video } = camera;
  camera.url = url;
  camera.element.dataset.live = "true";
  camera.video.hidden = false;
  camera.placeholder.hidden = true;
  if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = url;
  } else if (window.Hls?.isSupported()) {
    const player = new window.Hls({
      liveSyncDuration: 5,
      liveMaxLatencyDuration: 12,
    });
    camera.player = player;
    player.on(window.Hls.Events.ERROR, (_, detail) => {
      if (detail.fatal && camera.player === player) disconnect(camera);
    });
    player.loadSource(url);
    player.attachMedia(video);
  } else {
    disconnect(camera);
    camera.placeholder.querySelector("p").textContent =
      "Ce navigateur ne peut pas lire le flux.";
    return;
  }
  video.autoplay = true;
  video.play().catch(() => {});
}

for (const camera of cameras) {
  camera.video.addEventListener("error", () => disconnect(camera));
}

function probeRealtime(url, audio, realtime) {
  if (
    !realtime ||
    !failedRealtime.has(url) ||
    probe ||
    Date.now() < probeAfter ||
    !window.mpegts?.getFeatureList().mseLivePlayback ||
    document.hidden
  )
    return;
  probeAfter = Date.now() + 15_000;
  const address = new URL(realtime, location.href);
  address.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(address);
  probe = socket;
  socket.binaryType = "arraybuffer";
  const timeout = setTimeout(() => socket.close(), 3000);
  socket.onmessage = (event) => {
    if (programUrl !== url || probe !== socket) return socket.close();
    if (
      event.data instanceof ArrayBuffer &&
      new Uint8Array(event.data)[0] === 0x47
    ) {
      failedRealtime.delete(url);
      closeProgram();
      connectProgram(url, audio, realtime);
    }
  };
  socket.onclose = () => {
    clearTimeout(timeout);
    if (probe === socket) probe = null;
  };
  socket.onerror = () => socket.close();
}

async function refresh() {
  if (refreshing) return;
  clearTimeout(refreshTimer);
  refreshing = true;
  try {
    const response = await fetch("/api/live", {
      signal: AbortSignal.timeout(7000),
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Statut indisponible");
    const feeds = await response.json();
    if (feeds.sync) {
      connectProgram(feeds.sync, feeds.audio === true, feeds.realtime);
      probeRealtime(feeds.sync, feeds.audio === true, feeds.realtime);
      const stalled = performance.now() - (lastFrameAt || connectedAt);
      for (const camera of cameras)
        camera.element.dataset.phase = stalled > 2500 ? "buffering" : "";
      if (!document.hidden && stalled > 10_000) closeProgram();
    } else {
      if (programUrl) closeProgram();
      for (const camera of cameras) connect(camera, feeds[camera.view]);
    }
    const live = Boolean(feeds.sync || feeds.pov || feeds.avatar);
    const playing =
      live &&
      (!feeds.sync ||
        (lastFrameAt > 0 && performance.now() - lastFrameAt < 2500));
    status.dataset.live = String(playing);
    status.dataset.state = live && !playing ? "loading" : "";
    const label = playing
      ? "En direct"
      : live
        ? "Connexion au direct…"
        : "Hors ligne";
    if (status.textContent !== label) status.textContent = label;
    const help = live
      ? (matchMedia("(pointer: fine)").matches
          ? "M : son · T : cinéma · F : plein écran. "
          : "") + "Les deux vues partagent la même lecture."
      : "Le live est arrêté. La page se reconnectera automatiquement au prochain partage.";
    if (hint.textContent !== help) hint.textContent = help;
  } catch {
    status.textContent = "Reconnexion…";
    status.dataset.live = "false";
  } finally {
    refreshing = false;
    refreshTimer = setTimeout(refresh, document.hidden ? 4000 : 1000);
  }
}

window.addEventListener("online", refresh);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    seekLive();
    refresh();
  }
});
refresh();
