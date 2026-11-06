# Beat Saber Live sur Quest

La préversion cible **Beat Saber 1.40.8** et **Quest 3**. Le site affiche deux lecteurs côte à côte sur ordinateur et l’un sous l’autre sur téléphone.

- **Vue casque**. L’APK Beat Saber Live envoie l’image du partage d’écran de Meta Quest. Le lecteur la recadre au centre en 16:9. Elle reste active pendant les changements de chanson et dans les menus tant que le partage est autorisé.
- **Vue spectateur**. Le QMOD ajoute une caméra dans Beat Saber, avec un avatar animé par le casque et les manettes. Elle se rattache à la nouvelle scène quand le jeu passe du menu à la partie et inversement. Le modèle est défini dans `src/utils/Live/live.cpp`.

La diffusion est publique tant que le partage est actif. Les deux flux sont vidéo uniquement et HLS ajoute quelques secondes de délai.

## Installer et lancer le partage

1. Installer le QMOD via ModsBeforeFriday et installer l’APK Beat Saber Live sur le Quest. Le QMOD remplace la préversion précédente et utilise Hollywood 1.2.2.
2. Ouvrir Beat Saber Live dans **Sources inconnues**. Renseigner l’adresse du site et la valeur de `LIVE_PUBLISH_KEY` dans Render. La clé est enregistrée dans l’application.
3. Appuyer sur **Partager l’écran et ouvrir Beat Saber**, puis autoriser le partage d’écran dans le casque. Pour arrêter, rouvrir Beat Saber Live et appuyer sur **Arrêter le partage**.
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

```powershell
adb logcat -s QuestLiveCapture
adb shell tail -n 60 /sdcard/ModData/com.beatgames.beatsaber/logs2/DiscordRichPresence.log
```

Pour compiler l’APK sous Windows avec le SDK Android 36, exécuter `./quest-capture/build.ps1`. Pour le QMOD, suivre la section **Building** du README.
