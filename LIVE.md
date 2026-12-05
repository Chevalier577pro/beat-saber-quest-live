# Beat Saber Live sur Quest

La préversion cible **Beat Saber 1.40.8** et **Quest 3**. Le site affiche deux vues côte à côte sur ordinateur et l’une sous l’autre sur téléphone.

- **Vue casque**. L’APK Beat Saber Live reçoit l’image du partage d’écran de Meta Quest et la recadre au centre en 16:9. Elle reste active pendant les changements de chanson et dans les menus tant que le partage est autorisé.
- **Vue spectateur**. Depuis **0.3.6-live.9**, le QMOD utilise directement ton avatar Beat Saber enregistré, comme Replay : mêmes éléments de tête, vêtements, couleurs et modèles de mains. La pose est calculée par le contrôleur BeatAvatarSDK du jeu à partir du casque et des manettes. Cet avatar comporte une tête, un buste et des mains flottantes, sans jambes ; les mains reprennent les formes du jeu. Ce choix remplace le modèle humain Quaternius des versions précédentes.

Une manette absente ou sans pose valide laisse sa main dans une position de repos estimée. Les poses trop éloignées du casque sont écartées. Une copie inactive de l’avatar est conservée entre les menus et les chansons, et son apparence est actualisée quand le profil change. Le modèle provient du jeu installé : aucun fichier VRM ni plugin PC n’est nécessaire. Référence du comportement : [Replay 0.5.2](https://github.com/Metalit/Replay/blob/master/src/CustomTypes/CameraRig.cpp).

À partir du QMOD **0.3.6-live.5** et de l’APK **0.2.0**, le casque assemble les vues dans un seul flux H.264 de 2560 × 720 à 30 images/s, soit 1280 × 720 par vue, avec un débit vidéo visé de 7 Mbit/s. Il faut une connexion montante suffisante. Render remuxe les données sans réencoder la vidéo.

Le QMOD **0.3.6-live.6** et l’APK **0.3.0** raccourcissent les groupes vidéo à environ 250–300 ms. Le navigateur reçoit les groupes MPEG-TS en continu par WebSocket, sans attendre le chargement successif de playlists HLS. Le lecteur maintient un petit tampon et rattrape le bord du direct si le réseau le fait prendre du retard. HLS reste disponible en secours. Cela réduit le retard introduit par les anciennes secondes de tampon ; la latence de bout en bout dépend encore de l’encodage, de la connexion montante, du réseau et du navigateur et doit être mesurée sur casque.

Le site utilise un seul lecteur et découpe chaque image en deux panneaux. Les vues partagent donc le même tampon, les mêmes pauses et la même horloge de lecture. Sur le casque, un tampon de 90 ms permet d’apparier les images sources dont les horodatages diffèrent d’au plus une image (33,3 ms). Cela évite la dérive de deux lecteurs indépendants, sans garantir deux captures physiques exactement simultanées. Si aucune image spectateur assez proche n’est disponible, son panneau reste vide plutôt que d’afficher une image ancienne.

Le son du jeu est capturé en AAC stéréo à 48 kHz et 160 kbit/s, puis horodaté dans ce même flux. Le microphone n’est pas utilisé. La lecture commence sans son ; le bouton **Activer le son** en haut de la page le réactive. Sans l’autorisation Android nécessaire, la vidéo fonctionne sans audio et le bouton reste désactivé. L’application du jeu doit aussi autoriser la capture de son audio, conformément aux [règles Android](https://developer.android.com/media/platform/av-capture).

La diffusion est publique tant que le partage est actif. Le secours HLS peut ajouter davantage de délai. L’APK 0.1.0 reste compatible avec le serveur, mais utilise les deux anciens lecteurs, leur qualité et leur synchronisation indépendantes.

## Améliorations 0.3.6-live.7 / APK 0.4.0

Le site ajoute le volume mémorisé, le choix des vues, le plein écran par vue avec commandes audio, le partage du lien et le retour au bord du direct. Les deux panneaux conservent un unique lecteur. Une panne WebSocket bascule en HLS ; une connexion de contrôle vérifie le retour du transport rapide avant de changer à nouveau de mode. Le réveil de la page rattrape le direct et les blocages prolongés relancent le lecteur.

L’APK masque la configuration déjà enregistrée et affiche l’état de diffusion. Le son du jeu peut être désactivé avant le partage. Trois plafonds vidéo sont proposés : Économie (3 Mb/s), Équilibrée (7 Mb/s, défaut) et Nette (10 Mb/s). La résolution reste 1280 × 720 par vue. Le débit descend par étapes si les transferts sont trop lents, jusqu’à 2 Mb/s, puis remonte progressivement après une période stable. Le changement utilise le paramètre [MediaCodec de débit vidéo](https://developer.android.com/reference/android/media/MediaCodec#PARAMETER_KEY_VIDEO_BITRATE). La file d’envoi conserve au maximum un groupe en attente, pour privilégier les images récentes.

Le serveur rejette les groupes anciens et ceux d’une session arrêtée ou remplacée, y compris un envoi encore en cours au moment de l’arrêt. Un redémarrage du serveur produit une nouvelle URL de lecture pour renouveler le décodeur. Les connexions spectateur inactives sont nettoyées.

Le QMOD actualise la pose de l’avatar et les propriétés de la caméra à la cadence de capture, au lieu de chaque image du casque. Une mise à jour du repère VR permet aussi de faire tourner la capture lorsque les manettes ne reçoivent pas leur mise à jour. La préparation des variantes Vivify commence avant la première requête réseau ; le correctif Vivify reste inchangé.

Validation automatique : compilation APK/ARM64, décodage AVC/AAC avec FFmpeg et contrôle des horodatages, arrêts et remplacements de session, arrêt pendant un envoi, nouveau décodeur après redémarrage, adaptation du débit, lecteur ordinateur/mobile, volume et disposition mémorisés, plein écran et retour du secours au transport rapide. Les vérifications de cette version dans le casque restent à faire : fluidité sur une carte complexe, débit réel du Wi-Fi et cas Interlope.

## Site 0.3.6-live.8 : activité et nouvelle présentation

Le site est réorganisé autour du live, avec une identité rouge/cyan, un mode cinéma, des vues agrandissables et une présentation adaptée au téléphone, y compris en paysage. Le son, le volume, le retour au direct, les préférences de vue et la reconnexion restent communs aux deux images. Le raccourci M gère le son, T le mode cinéma et F le plein écran. Le bouton de plein écran général garde les deux vues ; chaque vue possède aussi son bouton d’agrandissement. La typographie Barlow Condensed est hébergée sur le site : source Google Fonts, licence SIL OFL 1.1 dans `live/public/fonts/OFL.txt`.

Le QMOD **0.3.6-live.8** transmet aussi une copie des champs publics de l’activité qu’il envoie à Discord. Le site présente la chanson, l’artiste, les mappeurs, la pochette, la difficulté, les compteurs publiés et le temps restant. Une carte séparée reprend les textes exacts de l’activité Discord. Les données suivent les réglages du mod : une information désactivée n’est pas publiée, et la phase reste neutre si le statut est masqué. Les menus et la pause ne rendent pas le live hors ligne tant que le partage vidéo continue.

Le transfert se fait hors du fil Unity, sur le worker existant et avec la clé de diffusion déjà configurée. Aucun compte Discord n’est connecté depuis le navigateur. Les identifiants de groupe et secrets de salon sont exclus. Le serveur n’accepte que les champs d’affichage prévus et expire la dernière activité après 25 secondes sans actualisation. Le site interroge `/api/activity` toutes les deux secondes au premier plan ; la cadence des nouvelles statistiques reste celle réglée dans Discord Rich Presence (5, 10 ou 15 secondes).

L’APK de cette version reste **0.4.0**. Aucun nouveau réglage n’est nécessaire pour une installation déjà configurée avec la diffusion et Quest Discord App activés.

## Effets des mods et présence Discord

La caméra suit désormais le repère du joueur, ce qui lui permet de suivre les déplacements du joueur animés par Noodle. Elle actualise le masque des objets visibles, la profondeur et le fondu de la caméra du jeu. Quand Vivify expose ses composants, la caméra reçoit son `CameraApplier` et son contrôleur de mots-clés.

Pour les décors Vivify convertis, utiliser **Vivify 0.15.3 complet** : cette version fournit `SingleViewCameraShaders` et des variantes monoculaires du décor tout en conservant le rendu multiview du casque. Le QMOD prépare les marqueurs de caméra secondaire de Vivify pour les bundles Windows des chansons installées. Le format de clé du cache est celui de Vivify 0.15.3 ; son code MIT est crédité dans `src/utils/Live/vivify-support.cpp` et sa licence est conservée dans `assets/licenses/Vivify-MIT.txt`. La préparation se fait hors du fil Unity dès le démarrage du composant de diffusion, puis vérifie les nouveaux téléchargements toutes les trente secondes.

Le QMOD laisse les shaders normaux au casque et active les variantes monoculaires uniquement pendant le rendu de la caméra spectateur. Le correctif complémentaire **Vivify 0.15.3-live.1** prépare aussi ces variantes lorsque la carte utilise son bundle Android d’origine et dispose d’un bundle Windows. Il enregistre les décors déjà instanciés si le chargement finit après le lancement du niveau. Son code source est fourni dans `assets/patches/vivify-native-spectator.patch`, avec les instructions de reproduction et la licence MIT.

Cette intégration ne garantit pas toutes les cartes et tous les mods : les shaders non pris en charge par le port Quest restent dépendants de leurs mods. Il faut vérifier les cartes Vivify/Noodle concernées dans le casque, en conservant le rendu normal du joueur. Le précédent Vivify 0.14.29 peut être conservé pour retour arrière, mais ne fournit pas cette intégration des shaders de décor pour caméra secondaire.

La présence Discord est réémise au réveil du casque et toutes les dix secondes lorsque Beat Saber est au premier plan, y compris dans les menus. Le pont conserve l’activité à restaurer tout en l’effaçant pendant la veille. Un compte Discord connecté dans l’application du Quest reste nécessaire.

## Adresse du direct automatique (QMOD live.10 / APK 0.5.0)

Le workflow **Live Host** publie sur la branche `gh-pages` un petit fichier `latest.json` qui contient l'adresse du tunnel en cours, et une page `index.html` qui redirige les spectateurs vers ce tunnel. Il suffit donc de renseigner **une seule fois** l'adresse GitHub Pages du projet dans l'APK et dans `live.json` :

`https://chevalier577pro.github.io/beat-saber-quest-live`

- L'APK lit `latest.json` à chaque démarrage du partage. Si le tunnel change pendant un direct, il réessaie l'adresse publiée après un échec d'envoi.
- Le QMOD lit la même adresse au démarrage de la session et la rafraîchit toutes les soixante secondes. Le bouton **Voir le live** de Discord pointe ainsi toujours vers le tunnel du moment.
- La clé de diffusion reste la valeur du secret `LIVE_PUBLISH_KEY` ; elle ne change pas d'un live à l'autre.
- Une adresse de tunnel directe reste acceptée : si `latest.json` est absent, l'APK et le QMOD utilisent l'adresse saisie telle quelle.

**Activation unique de GitHub Pages** : lancer une première fois le workflow, puis dans **Settings → Pages → Build and deployment**, choisir **Source : Deploy from a branch**, branche **`gh-pages`**, dossier **`/(root)`**. Le premier lancement crée la branche. La page `https://chevalier577pro.github.io/beat-saber-quest-live/` affiche « hors ligne » quand le job est terminé et redirige automatiquement vers le direct quand il tourne.

## Installer et lancer le partage

1. Mettre à jour **les deux composants** : QMOD 0.3.6-live.10 via ModsBeforeFriday et APK Beat Saber Live 0.5.0. Le QMOD utilise Hollywood 1.2.2 et installe automatiquement le modèle humain. Pour une installation de l'APK par ADB sur un jeu déjà patché, utiliser `adb install -r --force-queryable BeatSaberLive-Capture-0.5.0.apk` : Beat Saber pourra ainsi trouver la surface spectateur sans être repatché. Un nouveau patch MBF applique aussi la déclaration `queryPackages` incluse dans le QMOD. L'APK 0.5.0 est aussi publié dans l'artefact `BeatSaberLive-Capture.apk` du workflow **Build**.
2. Lancer d'abord **Actions → Live Host → Run workflow** et attendre que le résumé affiche « Beat Saber Live est en ligne ». Ouvrir ensuite Beat Saber Live dans **Sources inconnues**, ouvrir **Paramètres de diffusion**, appuyer sur **Utiliser l'adresse GitHub Pages**, puis coller la valeur du secret `LIVE_PUBLISH_KEY` de GitHub. L'adresse reste la même à chaque live : l'application lit `latest.json` pour trouver le tunnel en cours. La clé est enregistrée et les champs se replient ensuite dans Paramètres de diffusion. Choisir le débit et le son du jeu avant de démarrer.
3. Appuyer sur **Partager l’écran et ouvrir Beat Saber**, autoriser l’accès audio demandé par Android puis le partage d’écran dans le casque. Android présente l’autorisation audio comme un accès au microphone, mais le code capture uniquement la sortie du jeu via AudioPlaybackCapture. Pour arrêter, rouvrir Beat Saber Live et appuyer sur **Arrêter le partage**.
4. Dans **Mod Settings → Discord Rich Presence**, activer **Quest Discord App** et **Stream spectator camera**. Le QMOD lit les mêmes informations depuis `live.json` dans le dossier du mod.
5. Pour vérifier **Voir le live**, ouvrir son profil depuis un autre compte Discord.

## Configurer les deux composants via USB

Créer un fichier local `live.json` avec l’adresse GitHub Pages du projet et la valeur du secret `LIVE_PUBLISH_KEY` du dépôt GitHub. Cette adresse ne change plus ; le workflow publie l'adresse du tunnel en cours dans `latest.json`. Une adresse de tunnel directe reste acceptée si `latest.json` n'existe pas. Garder ce fichier hors du dépôt.

```json
{
  "url": "https://chevalier577pro.github.io/beat-saber-quest-live",
  "publishKey": "COLLER_LA_CLE_ICI"
}
```

Copier le fichier dans le dossier du mod et dans le dossier de l’APK. L’APK importe puis supprime sa copie au prochain lancement.

```powershell
adb push live.json /sdcard/ModData/com.beatgames.beatsaber/Mods/DiscordRichPresence/live.json
adb shell mkdir -p /sdcard/Android/data/fr.beatsaber.questlive.capture/files
adb push live.json /sdcard/Android/data/fr.beatsaber.questlive.capture/files/live.json
```

## Serveur et dépannage

### Hébergement avec GitHub Actions (remplace Render)

Le serveur a besoin d'un processus Node.js permanent avec WebSocket : GitHub Pages ne convient pas. Le workflow `.github/workflows/live-host.yml` lance donc `live/server.js` dans un job GitHub Actions et l'expose par un tunnel Cloudflare.

1. Dans **Settings → Secrets and variables → Actions → Secrets**, créer `LIVE_PUBLISH_KEY` avec au moins 32 caractères (par exemple `openssl rand -hex 32`).
2. Ouvrir l'onglet **Actions → Live Host → Run workflow**.
3. Ouvrir le résumé du job : l'adresse `https://….trycloudflare.com` y est affichée, ainsi que l'adresse GitHub Pages à renseigner une seule fois dans l'APK et dans `live.json`.

Un job GitHub dure au maximum 6 heures : le workflow s'arrête après 5 h 30 par défaut. Sans configuration supplémentaire, l'adresse du tunnel rapide change à chaque lancement, mais l'APK 0.5.0 et le QMOD live.10 la retrouvent automatiquement.

**Adresse automatique.** Le workflow publie `latest.json` et la page de redirection sur la branche `gh-pages`. Activer une fois **Settings → Pages → Build and deployment → Deploy from a branch → `gh-pages` / (root)**. L'APK et le QMOD lisent ce fichier ; il n'est plus nécessaire de changer l'adresse dans le casque à chaque lancement. La page publique reste utilisable par les spectateurs : elle redirige vers le tunnel en cours et affiche « hors ligne » à la fin du job.

**Adresse fixe et relance automatique (optionnel).** Créer un tunnel nommé dans Cloudflare Zero Trust (Networks → Tunnels), faire pointer un nom d'hôte public vers `http://localhost:10000`, puis ajouter le secret `CLOUDFLARE_TUNNEL_TOKEN` et la variable `LIVE_PUBLIC_URL` (par exemple `https://live.mondomaine.fr`). Le workflow se relance alors tout seul avant la limite des 6 heures et l'adresse ne change plus.

Le point de contrôle est `/healthz`. `render.yaml` peut être supprimé si Render n'est plus utilisé ; l'ancien déploiement Render reste possible avec `npm --prefix live ci` à la compilation et `node live/server.js` au démarrage.

Les journaux de l’APK indiquent quand la surface de capture démarre et quand le serveur accepte un flux. Le code HTTP 204 indique que le flux peut être lu. Le code 401 indique que la clé est refusée.

`Paired 300 frames; maximum input gap … ms` permet de contrôler l’écart des horodatages sources. La compilation et le décodage avec mires et son synthétique ne remplacent pas un essai sur casque : vérifier une chanson, le retour au menu, le son audible, l’écart des vues et la fluidité du jeu avant de considérer cette préversion comme validée.

`Segment … ms; upload … ms; HTTP …` indique la durée réelle des groupes et le temps de transfert. Un transfert qui dépasse durablement la durée d’un groupe signale une connexion montante insuffisante pour le débit choisi. `Quest Live loaded Quaternius human` confirme le chargement du nouveau modèle.

```powershell
adb logcat -s QuestLiveCapture
adb shell tail -n 60 /sdcard/ModData/com.beatgames.beatsaber/logs2/DiscordRichPresence.log
```

Pour compiler l’APK sous Windows avec le SDK Android 36, exécuter `./quest-capture/build.ps1` ; sous Linux ou dans la CI, exécuter `bash quest-capture/build.sh`. Pour le QMOD, suivre la section **Building** du README.

Pour vérifier le serveur et le remuxage audio/vidéo avec FFmpeg : `npm --prefix live test`. Définir `FFMPEG` avec le chemin de l’exécutable s’il n’est pas dans le PATH. Le test est ignoré si FFmpeg est absent ; lorsqu’il s’exécute, il génère trois secondes de vidéo à deux vues et d’audio, les envoie au serveur local puis contrôle le décodage et les horodatages du flux HLS.

## Vérifications du 7 novembre 2026

Sur le Quest 3 avec Beat Saber 1.40.8, le modèle humain, le son du jeu et le décor de **I Got No Time (SwervyMan)** ont été observés dans le direct. Après installation et redémarrage de Vivify 0.15.3, la caméra spectateur affiche le sol et les murs qui manquaient avec Vivify 0.14.29. Le support de jeu à une seule manette évite l’étirement d’un bras jusqu’à une pose inaccessible.

Le navigateur a utilisé le transport MPEG-TS continu en 2560 × 720 avec audio actif et sans erreur JavaScript. Les quatre mesures du tampon de lecture étaient comprises entre 0,21 et 0,53 seconde ; ce chiffre n’est pas une mesure de latence totale du casque à l’écran. Les journaux montrent des groupes de 230–270 ms, des transferts réussis et des écarts d’appariement inférieurs à 33,3 ms. Discord a confirmé les activités envoyées avec le bouton Voir le live, dans le menu et dans le jeu.

La compatibilité de toutes les cartes n’est pas validée. Le premier essai d’**Interlope** avec Vivify 0.15.3 a montré une image spectateur grise. Cette carte contient à la fois un bundle Android et un bundle Windows, mais le chemin Android de Vivify ne préparait pas le compagnon monoculaire. Le correctif 0.15.3-live.1 a été compilé et installé ; le casque a ensuite été mis en veille et son essai sur cette carte est reporté à la demande de l’utilisateur. Ne pas présenter ce cas comme validé avant un nouveau test. Les cartes sans source de shaders monoculaires exploitable restent dépendantes de leurs mods.

Tester l’adaptation du débit sans casque : `./quest-capture/test.ps1` (JDK 17 ou supérieur). Les tests de session du serveur fonctionnent aussi sans FFmpeg.

## Tests du site

`npm --prefix live test` contrôle le serveur, les sessions et les métadonnées. Le test vidéo FFmpeg est ignoré seulement si cet outil est absent. Le serveur libère les transferts incomplets après douze secondes pour permettre une nouvelle connexion.

Pour tester le lecteur dans Chromium : se placer dans le dossier live, exécuter `npm ci`, puis `npx playwright install chromium` et `npm run test:browser`. Les variables `FFMPEG` et `BROWSER_PATH` permettent de réutiliser des exécutables existants. Les captures sont écrites dans un dossier temporaire, ou dans `BROWSER_ARTIFACTS` si ce dossier est fourni. Le test utilise des mires et une activité synthétique sur un serveur local ; il ne publie aucune fausse partie sur le site public.

Les essais automatiques de la nouvelle interface couvrent six largeurs d’écran, la correspondance des champs Discord, le nettoyage des données au retour au menu, le volume et les vues mémorisés, le plein écran, le mode cinéma, la lecture commune des deux panneaux et la reconnexion après coupure du transport rapide. Un essai du transport de dix minutes avec huit spectateurs et 249 reconnexions s’est terminé sans erreur d’envoi ; mémoire résidente maximale observée localement : 219 Mio. Cela ne remplace pas la validation de la nouvelle version sur le Quest réveillé.

Le favicon et l’aperçu de partage reprennent l’identité rouge/cyan. La carte statique de partage est générée depuis du HTML/CSS avec `npm --prefix live run generate:social` (Chromium requis) ; elle n’affiche pas de faux statut en direct ou de statistiques.

## Avatar Replay — live.9

L’archive utilisateur NalulunaAvatarsLite 0.2.24 contient un plugin PC et AliciaSolid.vrm. Après clarification, le choix retenu est l’avatar Beat Saber utilisé par Replay. Les fichiers de cette archive ne sont pas embarqués dans le QMOD. Les anciens actifs Quaternius restent archivés dans le dépôt pour reproduire live.6–live.8, mais la version live.9 ne les copie plus sur le casque.

La compilation ARM64 et l’installation du QMOD ont été vérifiées sur le Quest 3. Le 7 novembre, le live montre l’avatar Beat Saber dans le menu, dans une chanson puis après le retour au menu. Le journal confirme son chargement par BeatAvatarSDK ; les vues et le son restent actifs. Les couleurs, vêtements et mains proviennent du profil du jeu. Le suivi des jambes ou des doigts indépendants ne fait pas partie de cet avatar, comme dans Replay.
