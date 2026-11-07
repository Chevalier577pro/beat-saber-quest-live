# Beat Saber Live sur Quest

La préversion cible **Beat Saber 1.40.8** et **Quest 3**. Le site affiche deux vues côte à côte sur ordinateur et l’une sous l’autre sur téléphone.

- **Vue casque**. L’APK Beat Saber Live reçoit l’image du partage d’écran de Meta Quest et la recadre au centre en 16:9. Elle reste active pendant les changements de chanson et dans les menus tant que le partage est autorisé.
- **Vue spectateur**. Le QMOD ajoute une caméra dans Beat Saber, avec un avatar animé par le casque et les manettes. Elle se rattache à la nouvelle scène quand le jeu passe du menu à la partie et inversement. Le modèle est défini dans `src/utils/Live/live.cpp`.

À partir du QMOD **0.3.6-live.5** et de l’APK **0.2.0**, le casque assemble les vues dans un seul flux H.264 de 2560 × 720 à 30 images/s, soit 1280 × 720 par vue, avec un débit vidéo visé de 7 Mbit/s. Il faut une connexion montante suffisante. Render remuxe les données sans réencoder la vidéo.

Le site utilise un seul lecteur et découpe chaque image en deux panneaux. Les vues partagent donc le même tampon, les mêmes pauses et la même horloge de lecture. Sur le casque, un tampon de 90 ms permet d’apparier les images sources dont les horodatages diffèrent d’au plus une image (33,3 ms). Cela évite la dérive de deux lecteurs indépendants, sans garantir deux captures physiques exactement simultanées. Si aucune image spectateur assez proche n’est disponible, son panneau reste vide plutôt que d’afficher une image ancienne.

Le son du jeu est capturé en AAC stéréo à 48 kHz et 160 kbit/s, puis horodaté dans ce même flux. Le microphone n’est pas utilisé. La lecture commence sans son ; le bouton **Activer le son** en haut de la page le réactive. Sans l’autorisation Android nécessaire, la vidéo fonctionne sans audio et le bouton reste désactivé. L’application du jeu doit aussi autoriser la capture de son audio, conformément aux [règles Android](https://developer.android.com/media/platform/av-capture).

La diffusion est publique tant que le partage est actif. HLS ajoute quelques secondes de délai. L’APK 0.1.0 reste compatible avec le serveur, mais utilise les deux anciens lecteurs, leur qualité et leur synchronisation indépendantes.

## Installer et lancer le partage

1. Mettre à jour **les deux composants** : QMOD 0.3.6-live.5 via ModsBeforeFriday et APK Beat Saber Live 0.2.0. Le QMOD utilise Hollywood 1.2.2. Pour une installation de l’APK par ADB sur un jeu déjà patché, utiliser `adb install -r --force-queryable BeatSaberLive-Capture-0.2.0.apk` : Beat Saber pourra ainsi trouver la surface spectateur sans être repatché. Un nouveau patch MBF applique aussi la déclaration `queryPackages` incluse dans le QMOD.
2. Ouvrir Beat Saber Live dans **Sources inconnues**. Renseigner l’adresse du site et la valeur de `LIVE_PUBLISH_KEY` dans Render. La clé est enregistrée dans l’application.
3. Appuyer sur **Partager l’écran et ouvrir Beat Saber**, autoriser l’accès audio demandé par Android puis le partage d’écran dans le casque. Android présente l’autorisation audio comme un accès au microphone, mais le code capture uniquement la sortie du jeu via AudioPlaybackCapture. Pour arrêter, rouvrir Beat Saber Live et appuyer sur **Arrêter le partage**.
4. Dans **Mod Settings → Discord Rich Presence**, activer **Quest Discord App** et **Stream spectator camera**. Le QMOD lit les mêmes informations depuis `live.json` dans le dossier du mod.
5. Pour vérifier **Voir le live**, ouvrir son profil depuis un autre compte Discord.

## Configurer les deux composants via USB

Créer un fichier local `live.json` avec l’URL HTTPS du site et la valeur de `LIVE_PUBLISH_KEY` du service Render. Garder ce fichier hors du dépôt.

```json
{
  "url": "https://votre-service.onrender.com",
  "publishKey": "COLLER_LA_CLE_RENDER_ICI"
}
```

Copier le fichier dans le dossier du mod et dans le dossier de l’APK. L’APK importe puis supprime sa copie au prochain lancement.

```powershell
adb push live.json /sdcard/ModData/com.beatgames.beatsaber/Mods/DiscordRichPresence/live.json
adb shell mkdir -p /sdcard/Android/data/fr.beatsaber.questlive.capture/files
adb push live.json /sdcard/Android/data/fr.beatsaber.questlive.capture/files/live.json
```

## Serveur et dépannage

Le Blueprint `render.yaml` crée un service web Node.js et génère la clé. Pour une configuration directe depuis la racine, utiliser `npm --prefix live ci` à la compilation et `node live/server.js` au démarrage. Le point de contrôle est `/healthz`. Le service gratuit peut prendre environ une minute à se réveiller après une période d’inactivité.

Les journaux de l’APK indiquent quand la surface de capture démarre et quand Render accepte un flux. Le code HTTP 204 indique que le flux peut être lu. Le code 401 indique que la clé est refusée.

`Paired 300 frames; maximum input gap … ms` permet de contrôler l’écart des horodatages sources. La compilation et le décodage avec mires et son synthétique ne remplacent pas un essai sur casque : vérifier une chanson, le retour au menu, le son audible, l’écart des vues et la fluidité du jeu avant de considérer cette préversion comme validée.

```powershell
adb logcat -s QuestLiveCapture
adb shell tail -n 60 /sdcard/ModData/com.beatgames.beatsaber/logs2/DiscordRichPresence.log
```

Pour compiler l’APK sous Windows avec le SDK Android 36, exécuter `./quest-capture/build.ps1`. Pour le QMOD, suivre la section **Building** du README.

Pour vérifier le serveur et le remuxage audio/vidéo avec FFmpeg : `npm --prefix live test`. Définir `FFMPEG` avec le chemin de l’exécutable s’il n’est pas dans le PATH. Le test est ignoré si FFmpeg est absent ; lorsqu’il s’exécute, il génère trois secondes de vidéo à deux vues et d’audio, les envoie au serveur local puis contrôle le décodage et les horodatages du flux HLS.
