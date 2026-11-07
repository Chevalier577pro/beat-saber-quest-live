(() => {
  const find = (id) => document.getElementById(id);
  const labels = {
    MainMenu: "Dans le menu",
    LevelSelect: "Choix de la chanson",
    MissionSelect: "Mode campagne",
    Playing: "En pleine partie",
    MultiplayerPlaying: "Partie multijoueur",
    Spectating: "Mode spectateur",
    Paused: "Partie en pause",
    Cleared: "Chanson terminée",
    Failed: "Fin de la tentative",
    Lobby: "Salon multijoueur",
    Hidden: "Activité du casque",
  };
  const numbers = new Intl.NumberFormat("fr-FR");
  let snapshot = null;
  let updatedAt = 0;
  let clockOffset = 0;
  let receivedAt = 0;
  let refreshing = false;
  let timer;
  let signature = "";
  const setText = (id, value) => {
    const element = find(id);
    if (element.textContent !== value) element.textContent = value;
  };
  const time = (seconds) => {
    seconds = Math.max(0, Math.floor(seconds));
    return (
      Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")
    );
  };
  function render(value) {
    snapshot = value;
    const activity = value?.activity;
    const song = value?.song ?? {};
    const phase = value ? labels[value.phase] : "Session en attente";
    setText("hero-phase", phase);
    setText(
      "hero-song",
      song.title ||
        activity?.details ||
        (value ? phase : "La prochaine partie commence ici."),
    );
    setText("phase", phase.toLocaleUpperCase("fr-FR"));
    setText("song-title", song.title || (value ? phase : "Le rythme arrive."));
    setText(
      "song-author",
      song.author ||
        (value
          ? "Depuis le Quest"
          : "Les infos de la partie apparaîtront ici."),
    );
    find("song-mappers").hidden = !song.mappers?.length;
    setText(
      "song-mappers",
      song.mappers?.length ? "Mappé par " + song.mappers.join(", ") : "",
    );
    find("song-difficulty").hidden = !song.difficulty;
    setText("song-difficulty", song.difficulty || "");
    const difficulty = (song.difficulty || "").toLowerCase().replace(/\s/g, "");
    find("song-difficulty").dataset.level =
      difficulty === "expert+" || difficulty === "expertplus"
        ? "expertplus"
        : difficulty;
    const cover = activity?.assets?.large_image;
    const image = find("song-cover");
    if (cover && image.getAttribute("src") !== cover) {
      image.src = cover;
      image.hidden = false;
      find("cover-placeholder").hidden = true;
    }
    if (!cover) {
      image.hidden = true;
      image.removeAttribute("src");
      find("cover-placeholder").hidden = false;
    }
    const discordCover = find("discord-cover");
    if (cover && discordCover.getAttribute("src") !== cover) {
      discordCover.src = cover;
      discordCover.hidden = false;
    }
    if (!cover) {
      discordCover.hidden = true;
      discordCover.removeAttribute("src");
    }
    for (const line of document.querySelectorAll(".discord-game-mark span"))
      line.hidden = Boolean(cover);
    const platformIcon = find("discord-platform-icon");
    const platformImage = activity?.assets?.small_image;
    if (platformImage && platformIcon.getAttribute("src") !== platformImage) {
      platformIcon.src = platformImage;
      platformIcon.hidden = false;
    }
    if (!platformImage) {
      platformIcon.hidden = true;
      platformIcon.removeAttribute("src");
    }
    const metrics = value?.metrics ?? {};
    const any = Object.keys(metrics).length > 0;
    find("metrics").hidden = !any;
    for (const element of document.querySelectorAll("[data-metric]")) {
      const number = metrics[element.dataset.metric];
      element.hidden = !Number.isSafeInteger(number);
      element.dataset.alert = String(
        ["notesMissed", "notesBadCut", "bombsHit"].includes(
          element.dataset.metric,
        ) && number > 0,
      );
      const text = Number.isSafeInteger(number) ? numbers.format(number) : "—";
      if (element.querySelector("strong").textContent !== text)
        element.querySelector("strong").textContent = text;
    }
    find("stats-placeholder").hidden = any;
    setText(
      "stats-placeholder",
      value
        ? value.phase === "Paused"
          ? "La partie est en pause. Le direct continue."
          : value.phase === "Playing"
            ? "Les statistiques ne sont pas partagées dans l’activité Discord."
            : "Les statistiques apparaîtront pendant une chanson, selon les réglages du mod."
        : "La chanson, la difficulté et les statistiques suivront l’activité partagée sur Discord.",
    );
    setText(
      "discord-details",
      activity?.details || (value ? "" : "En attente de l’activité du casque"),
    );
    find("discord-details").hidden = Boolean(value) && !activity?.details;
    setText("discord-state", activity?.state || "");
    find("discord-state").hidden = !activity?.state;
    const party = activity?.party?.size;
    setText(
      "discord-party",
      party ? party[0] + " / " + party[1] + " joueurs dans le salon" : "",
    );
    find("discord-party").hidden = !party;
    setText("discord-platform", activity?.assets?.small_text || "");
    find("discord-platform").hidden = !activity?.assets?.small_text;
    document.documentElement.dataset.phase = value?.phase || "Offline";
    tick();
  }
  find("song-cover").addEventListener("error", () => {
    find("song-cover").hidden = true;
    find("song-cover").removeAttribute("src");
    find("cover-placeholder").hidden = false;
  });
  find("discord-cover").addEventListener("error", () => {
    find("discord-cover").hidden = true;
    find("discord-cover").removeAttribute("src");
    for (const line of document.querySelectorAll(".discord-game-mark span"))
      line.hidden = false;
  });
  find("discord-platform-icon").addEventListener("error", () => {
    find("discord-platform-icon").hidden = true;
    find("discord-platform-icon").removeAttribute("src");
  });
  function tick() {
    const now = Date.now() + clockOffset;
    if (
      snapshot &&
      (now - updatedAt > 25_000 || Date.now() - receivedAt > 25_000)
    ) {
      render(null);
      return;
    }
    setText(
      "metadata-freshness",
      snapshot
        ? "Actualisé il y a " +
            Math.max(0, Math.floor((now - updatedAt) / 1000)) +
            " s"
        : "En attente du casque",
    );
    const stamps = snapshot?.activity?.timestamps;
    find("song-timer").hidden = !stamps;
    find("discord-time").hidden = !stamps;
    if (!stamps) return;
    const duration = stamps.end - stamps.start;
    const elapsed = Math.min(duration, Math.max(0, now / 1000 - stamps.start));
    setText("song-elapsed", time(elapsed));
    setText("song-duration", time(duration));
    const progress = Math.min(100, (elapsed / duration) * 100);
    find("song-progress").querySelector("span").style.width = progress + "%";
    find("song-progress").setAttribute(
      "aria-valuenow",
      String(Math.round(progress)),
    );
    find("song-progress").setAttribute(
      "aria-valuetext",
      time(elapsed) + " sur " + time(duration),
    );
    setText("discord-time", time(duration - elapsed) + " restantes");
  }
  async function refreshActivity() {
    if (refreshing) return;
    clearTimeout(timer);
    refreshing = true;
    try {
      const response = await fetch("/api/activity", {
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw Error("Activity unavailable");
      const value = await response.json();
      receivedAt = Date.now();
      clockOffset = value.serverTime - Date.now();
      updatedAt = value.updatedAt || 0;
      const next = JSON.stringify(value.activity);
      if (next !== signature || (!snapshot && value.activity)) {
        signature = next;
        render(value.activity);
      }
      tick();
    } catch {
      tick();
    } finally {
      refreshing = false;
      timer = setTimeout(refreshActivity, document.hidden ? 6000 : 2000);
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      tick();
      refreshActivity();
    }
  });
  window.addEventListener("online", refreshActivity);
  setInterval(() => {
    if (!document.hidden) tick();
  }, 1000);
  refreshActivity();
})();
