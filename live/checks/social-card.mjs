import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const font = (
  await readFile(
    new URL("../public/fonts/barlow-condensed-semibold.woff2", import.meta.url),
  )
).toString("base64");
const output = fileURLToPath(
  new URL("../public/social-card.png", import.meta.url),
);
const browser = await chromium.launch({
  headless: true,
  ...(process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH }
    : {}),
});
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
    deviceScaleFactor: 1,
  });
  await page.setContent(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><style>
  @font-face{font-family:Barlow;src:url(data:font/woff2;base64,${font}) format('woff2');font-weight:600}
  *{box-sizing:border-box}body{margin:0;width:1200px;height:630px;background:radial-gradient(ellipse at 85% 30%,#14333f55,transparent 55%),#0a0d12;color:#f3f3ed;font-family:Arial,sans-serif;overflow:hidden}
  .poster{position:relative;width:100%;height:100%;padding:45px 60px;border:1px solid #263741;overflow:hidden}
  .brand{font:600 27px Barlow;letter-spacing:.08em;display:flex;gap:14px;align-items:center}.brand em{font-style:normal;color:#8ee8ec}.mark{width:22px;height:32px;border-left:7px solid #ff727e;border-right:7px solid #8ee8ec;transform:skew(-20deg)}
  .platform{position:absolute;right:60px;top:57px;color:#8b9faa;font:10px Arial;letter-spacing:.18em}
  .eyebrow{margin-top:49px;color:#a3b2be;font-size:10px;letter-spacing:.2em}.eyebrow:before{content:'';display:inline-block;vertical-align:middle;width:24px;height:1px;background:#ff727e;margin-right:12px}
  h1{position:relative;z-index:2;font:600 145px/.83 Barlow;letter-spacing:-.025em;margin:25px 0 0}h1 span{color:#8ee8ec}h1 i{color:#ff727e;font-style:normal}
  .description{font-size:17px;color:#a0b4c1;line-height:1.6;margin-top:25px}
  .art{position:absolute;left:670px;right:-30px;top:90px;bottom:70px;overflow:hidden;mask-image:linear-gradient(90deg,transparent,black 25%)}
  .grid{position:absolute;inset:-90px;background:linear-gradient(#8ee8ec0b 1px,transparent 1px),linear-gradient(90deg,#8ee8ec0b 1px,transparent 1px);background-size:34px 34px;transform:perspective(400px) rotateY(-20deg) rotateZ(-18deg)}
  .orbit{position:absolute;width:440px;height:440px;border:1px solid #8ee8ec1f;border-radius:50%;top:-35px;left:85px;transform:rotateX(30deg) rotateY(38deg)}
  .beam{position:absolute;width:7px;height:480px;border-radius:8px;left:220px;top:-50px;background:#e5faff;transform:rotate(-36deg);box-shadow:0 0 8px 2px #8ee8ec,0 0 37px 8px #36adc444}
  .beam.red{left:300px;top:15px;transform:rotate(37deg);background:#fff0f1;box-shadow:0 0 8px 2px #ff727e,0 0 37px 8px #ff727e40}
  .angles{position:absolute;bottom:48px;left:125px;color:#b6ccd6;font:10px/2 Arial;letter-spacing:.16em}.angles span{color:#ff727e}.angles span+span{color:#8ee8ec}
  .footer{position:absolute;left:60px;right:60px;bottom:34px;padding-top:18px;border-top:1px solid #273842;display:flex;justify-content:space-between;gap:20px;color:#7894a4;font-size:9px;letter-spacing:.13em}.footer strong{font-weight:400;color:#a6c3d0}
  </style></head><body><div class="poster"><div class="brand"><span class="mark"></span>BEAT SABER <em>LIVE +</em></div><span class="platform">META QUEST 3</span><p class="eyebrow">DEUX PERSPECTIVES. UN MÊME RYTHME.</p><h1>ENTRE DANS<br><span>LA PARTIE<i>.</i></span></h1><p class="description">La vue casque pour l’immersion.<br>La vue spectateur pour le mouvement.</p><div class="art"><div class="grid"></div><div class="orbit"></div><div class="beam"></div><div class="beam red"></div><div class="angles"><span>01 — POV</span><br><span>02 — SPECTATEUR</span></div></div><div class="footer"><strong>UNE SESSION. DEUX ANGLES.</strong><span>BEAT-SABER-QUEST-LIVE.ONRENDER.COM</span></div></div></body></html>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: output });
  console.log(
    JSON.stringify({
      output,
      width: 1200,
      height: 630,
      bytes: (await stat(output)).size,
    }),
  );
} finally {
  await browser.close();
}
