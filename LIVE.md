# Beat Saber Live sur Quest

Cette version de test cible Beat Saber **1.40.8** sur Quest 3. Le casque produit deux vidéos pendant une partie solo et les envoie en HTTPS au service Render. La page affiche les vues côte à côte sur ordinateur et l'une sous l'autre sur téléphone.

- **Vue casque**. Caméra monoscopique qui suit la position et l'orientation de la caméra du joueur.
- **Vue spectateur**. Caméra fixe dans la scène du jeu. L'avatar de base suit la tête et les deux sabres. Le modèle est défini séparément dans `src/utils/Live/live.cpp` pour pouvoir le remplacer par la suite.

Cette version diffuse deux flux vidéo 640 × 360 à 24 i/s, sans piste audio. HLS ajoute quelques secondes de délai. Le rendu simultané, la fluidité et l'affichage du bouton dans l'application Discord restent à vérifier sur le Quest.

## Préparer le serveur

Déployer `live/` comme service web Node.js sur Render. Le Blueprint `render.yaml` configure un service gratuit et génère une clé `LIVE_PUBLISH_KEY`. Pour un service configuré directement depuis la racine du dépôt, utiliser `npm --prefix live ci` à la compilation et `node live/server.js` au démarrage, puis ajouter une clé aléatoire d'au moins 32 caractères dans **Environment**. Le point de contrôle est `/healthz`.

La page et les vidéos sont publiques pour les spectateurs. Seul le casque configuré avec la clé peut publier. Render garde une courte fenêtre de vidéo en mémoire.

## Installer sur le casque

1. Vérifier la version de Beat Saber dans ModsBeforeFriday (MBF).
2. Installer le QMOD de test via MBF. Il remplace Discord Rich Presence v0.3.5 et dépend de Hollywood 1.2.2. Garder le QMOD d'origine pour revenir à la version précédente via MBF.
3. Créer un fichier local `live.json`. Utiliser l'URL HTTPS exacte du service et la valeur de `LIVE_PUBLISH_KEY` affichée dans **Environment** sur Render.

   ```json
   {
     "url": "https://votre-service.onrender.com",
     "publishKey": "COLLER_LA_CLE_RENDER_ICI"
   }
   ```

4. Brancher le Quest, accepter le débogage USB et copier le fichier. Garder ce fichier et la clé hors du dépôt.

   ```powershell
   adb push live.json /sdcard/ModData/com.beatgames.beatsaber/Mods/DiscordRichPresence/live.json
   ```

5. Ouvrir Beat Saber. Dans **Mod Settings → Discord Rich Presence**, garder **Send Presence to Quest Discord App** activé et activer **Broadcast solo games live**. Lancer une chanson en solo. Désactiver le réglage quand tu souhaites arrêter les prochaines diffusions.
6. Ouvrir l'URL publique et attendre l'apparition des deux vues. Vérifier **Voir le live** depuis un autre compte Discord, car Discord masque les boutons sur son propre profil.

Au premier essai après une période d'inactivité, la formule gratuite peut mettre environ une minute à se réveiller. Ouvrir la page un peu avant de lancer la chanson.

## Dépannage

Filtrer les messages du mod avec `adb logcat`. Le code HTTP 204 indique qu'une caméra a envoyé assez de vidéo pour être lue. Le code 401 indique une clé différente de celle configurée sur Render. Un message demandant OpenGL ES 3 signifie que le moteur de capture utilisé dans ce QMOD ne peut pas encoder avec le mode graphique actif.

```powershell
adb logcat -d | Select-String 'Quest Live|Live camera|Discord RPC protocol reply|Hollywood'
```

Pour afficher le site en local, exécuter `npm --prefix live ci`, puis `npm --prefix live start` et ouvrir `http://localhost:10000`. Sans casque configuré, la page affiche l'état hors ligne.
