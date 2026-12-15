# OpenDub

Extension Chrome **gratuite et open source** qui double en direct les vidéos YouTube, y compris les lecteurs YouTube intégrés dans d'autres sites (Udacity, par exemple).

Tu fournis ta propre clé d'API : OpenDub n'a ni serveur, ni compte, ni abonnement.

## Comment ça marche

1. **Sous-titres :** l'extension récupère la piste de sous-titres que le lecteur YouTube télécharge lui-même (manuelle de préférence, sinon automatique).
2. **Découpage :** elle regroupe les mots en phrases horodatées (ponctuation, silences, 12 s max).
3. **Traduction :** elle envoie les phrases par lots de 40 à ton LLM (Claude, OpenAI ou compatible, Gemini), avec le contexte et un glossaire de termes à garder en anglais.
4. **Voix :** chaque phrase est synthétisée par OpenAI ou ElevenLabs, 10 phrases à l'avance.
5. **Synchronisation :** chaque phrase est jouée à son instant. Si elle déborde de son créneau, la voix accélère jusqu'à ×1,3 sans changer de hauteur. Pause, saut dans la vidéo et changement de vitesse sont suivis, et la voix originale est baissée pendant le doublage.

Traductions et voix sont mises en cache localement : revoir une vidéo ne coûte rien.

## Installation (2 minutes)

1. Décompresse le dossier `opendub`.
2. Ouvre `chrome://extensions` et active le **mode développeur** (en haut à droite).
3. Clique sur **Charger l'extension non empaquetée** et choisis le dossier `opendub`.
4. Clique sur l'icône OpenDub dans la barre d'outils : la page des réglages s'ouvre.

## Réglages

- **Traduction :** choisis le fournisseur et colle ta clé. Pour Claude, le modèle par défaut est `claude-sonnet-5-5`. Pour OpenAI et Gemini, renseigne le nom exact du modèle.
- **Voix :**
  - *OpenAI* : modèle `gpt-4o-mini-tts` par défaut, qui accepte des consignes de style (ton, rythme) ; voix au choix (`coral`, `sage`, `ash`…).
  - *ElevenLabs* : les voix les plus naturelles ; colle l'ID d'une voix de ta bibliothèque. Le modèle `eleven_multilingual_v2` gère le français.
- **Glossaire :** les termes à laisser en anglais (loss, embedding…).
- **Volume de la voix originale :** 15 % par défaut.

## Utilisation

Lance une vidéo, puis clique sur **🔊 Doubler la vidéo** en haut à droite du lecteur. La première fois, compte quelques secondes à une minute de traduction selon la longueur de la vidéo. Le statut s'affiche sous le bouton.

## Coût (payé directement à ton fournisseur)

Ordres de grandeur pour **1 heure de cours** :

- Débit oral d'environ 150 mots/min, soit environ 9 000 mots et 51 000 caractères en anglais. Le français est plus long de 15 % environ, soit à peu près **60 000 caractères** à faire lire.
- **Voix :** coût ≈ 0,06 × *P*, où *P* est le prix pour 1 million de caractères chez ton fournisseur. Si tu es facturé à la minute d'audio, compte environ 60 minutes.
- **Traduction :** environ 20 000 tokens en entrée et 20 000 en sortie, soit 0,02 × *P_entrée* + 0,02 × *P_sortie* (prix par million de tokens). Ce poste est en général négligeable devant la voix.

Vérifie les tarifs actuels de tes fournisseurs : ils changent souvent.

## Limites connues

- Il faut que la vidéo ait des sous-titres, même automatiques. Sans sous-titres, OpenDub ne peut rien faire (pas de reconnaissance vocale intégrée pour l'instant).
- OpenDub s'appuie sur des fonctions internes du lecteur YouTube, non documentées : une mise à jour de YouTube peut les casser.
- La synchronisation est faite phrase par phrase : un léger décalage est normal quand le français est beaucoup plus long que l'anglais.
- Les clés sont stockées en clair dans le stockage local de l'extension, sur ta machine.

## Structure

| Fichier | Rôle |
|---|---|
| `manifest.json` | Déclaration de l'extension (Manifest V3) |
| `src/hook.js` | Dans la page YouTube : intercepte les sous-titres, pilote le lecteur |
| `src/content.js` | Bouton, pipeline, préchargement des voix |
| `src/captions.js` | Analyse des formats json3, srv3, XML et WebVTT, découpage en phrases |
| `src/scheduler.js` | Synchronisation voix-vidéo |
| `src/background.js` | Appels aux API, cache IndexedDB |
| `options.html`, `options.js` | Page de réglages |
| `tests/` | Tests unitaires (`node tests/captions.test.js`, `node tests/scheduler.test.js`) |

## Licence

MIT
