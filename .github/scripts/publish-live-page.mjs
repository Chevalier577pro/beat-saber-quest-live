#!/usr/bin/env node
// Publie la page GitHub Pages de Beat Saber Live.
//
//   node publish-live-page.mjs             publie l'adresse du direct (PUBLIC_URL requis)
//   node publish-live-page.mjs --offline   publie l'état hors ligne
//
// Variables d'environnement :
//   GH_TOKEN            jeton GitHub (obligatoire)
//   GITHUB_REPOSITORY   propriétaire/dépôt (obligatoire)
//   PUBLIC_URL          adresse HTTPS du tunnel (obligatoire sans --offline)
//   PAGES_BRANCH        branche Pages, « gh-pages » par défaut

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const offline = process.argv.includes("--offline");
const url = (process.env.PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
const token = process.env.GH_TOKEN ?? "";
const repo = process.env.GITHUB_REPOSITORY ?? "";
const branch = process.env.PAGES_BRANCH ?? "gh-pages";

if (!token || !/^[^/]+\/[^/]+$/.test(repo)) {
  console.error("GH_TOKEN et GITHUB_REPOSITORY sont requis.");
  process.exit(1);
}
if (!offline && !/^https:\/\/[^\s"'<>]+$/.test(url)) {
  console.error(`PUBLIC_URL est absente ou invalide : « ${url} »`);
  process.exit(1);
}

const [owner, name] = repo.split("/");
const pagesUrl = `https://${owner.toLowerCase()}.github.io/${name}/`;
const actionsUrl = `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}/actions/workflows/live-host.yml`;
const remote = `https://x-access-token:${token}@github.com/${repo}.git`;

function git(cwd, args) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    const detail = String(error.stderr || error.stdout || error.message || error);
    throw new Error(detail.replaceAll(token, "***").trim());
  }
}

// La page est statique : elle lit latest.json à chaque visite, avec un
// paramètre qui contourne le cache de dix minutes de GitHub Pages. L'adresse
// du direct peut donc changer sans que le HTML soit mis en cache. Le même
// fichier permet à l'APK et au QMOD de retrouver le tunnel en cours.
const page = String.raw`<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Beat Saber Live</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
  background: radial-gradient(circle at 50% 0%, #1c2b5e 0%, #070b18 62%);
  color: #eef2ff; font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif;
  text-align: center;
}
main { max-width: 620px; }
.tag { margin: 0 0 10px; color: #8fb4ff; font-size: 12px; font-weight: 700; letter-spacing: .2em; text-transform: uppercase; }
h1 { margin: 0 0 12px; font-size: clamp(30px, 7vw, 46px); line-height: 1.08; }
p { margin: 0 0 12px; color: #b9c3e0; }
.spinner { width: 34px; height: 34px; margin: 30px auto 0; border: 3px solid #2c3a66; border-top-color: #8fb4ff; border-radius: 50%; animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.button { display: inline-block; margin-top: 6px; padding: 12px 24px; border-radius: 999px; background: #4f7cff; color: #fff; font-weight: 700; text-decoration: none; }
.button:hover { background: #6b91ff; }
.small { margin-top: 30px; font-size: 13px; color: #7d89ad; }
.small a { color: #8fb4ff; }
[hidden] { display: none !important; }
</style>
</head>
<body>
<main>
  <p class="tag">Beat Saber Live</p>
  <h1 id="title">Connexion au direct…</h1>
  <p id="detail">Recherche de l'adresse du direct.</p>
  <div class="spinner" id="spinner"></div>
  <p id="actions" hidden><a class="button" id="link" href="#">Ouvrir le direct</a></p>
  <p class="small"><a id="launch" href="#">Lancer un direct</a> · <a href="https://github.com/${repo}">Dépôt</a></p>
</main>
<script>
(function () {
  var title = document.getElementById("title");
  var detail = document.getElementById("detail");
  var spinner = document.getElementById("spinner");
  var actions = document.getElementById("actions");
  var link = document.getElementById("link");
  document.getElementById("launch").href = ${JSON.stringify(actionsUrl)};

  function showOffline() {
    spinner.hidden = true;
    title.textContent = "Le direct est hors ligne";
    detail.textContent = "Cette page se met à jour automatiquement dès qu'un direct démarre.";
    setTimeout(load, 30000);
  }

  function load() {
    fetch("./latest.json?t=" + Date.now(), { cache: "no-store" })
      .then(function (response) {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.json();
      })
      .then(function (data) {
        if (!data || !/^https:\/\/[^\s"'<>]+$/.test(data.url || "")) throw new Error("offline");
        title.textContent = "Redirection vers le direct…";
        detail.textContent = "Tu vas être redirigé automatiquement.";
        link.href = data.url;
        actions.hidden = false;
        setTimeout(function () { location.replace(data.url); }, 1200);
      })
      .catch(showOffline);
  }

  load();
})();
</script>
</body>
</html>
`;

const dir = mkdtempSync(join(tmpdir(), "bslive-pages-"));
try {
  try {
    git(dir, ["clone", "--depth", "1", "--branch", branch, remote, "."]);
  } catch {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "-q"]);
    git(dir, ["checkout", "-q", "-b", branch]);
    git(dir, ["remote", "add", "origin", remote]);
  }

  writeFileSync(join(dir, "index.html"), page);
  writeFileSync(join(dir, ".nojekyll"), "");
  // Retire le fichier publié par l'ancienne version de cette page.
  rmSync(join(dir, "live.json"), { force: true });
  writeFileSync(
    join(dir, "latest.json"),
    offline
      ? '{"offline":true}\n'
      : `{"url":"${url}","updated":"${new Date().toISOString()}"}\n`,
  );

  git(dir, ["add", "-A"]);
  if (!git(dir, ["status", "--porcelain"])) {
    console.log(`Page déjà à jour : ${pagesUrl}`);
  } else {
    git(dir, [
      "-c", "user.name=github-actions[bot]",
      "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit", "-q", "-m", offline ? "Direct hors ligne" : `Direct en ligne : ${url}`,
    ]);
    git(dir, ["push", "-q", "origin", branch]);
    console.log(`Page publiée (${offline ? "hors ligne" : url}) : ${pagesUrl}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
