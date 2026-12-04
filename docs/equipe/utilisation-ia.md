# Utilisation de l'IA, séance par séance

Ce document dit, pour chaque séance du projet, **ce que l'équipe a confié à l'IA, ce qu'elle a fait elle-même et ce qui a
été vérifié par un humain**. Il est complété à la fin de chaque séance.

## Vue d'ensemble

| Séance | Date et créneau             | Jalon      | Commits | dont avec IA | PR ouvertes | dont description par IA |
| ------ | --------------------------- | ---------- | ------- | ------------ | ----------- | ----------------------- |
| 1      | 27/11, 9 h – 12 h (112)     | Lancement  | 18      | 7 (39 %)     | 7           | 3                       |
| 2      | 02/12, 17 h 30 – 19 h 30 (111) | v0.1 Socle | 52      | 26 (50 %)    | 17          | 9                       |
| 3      | 04/12, 17 h 30 – 19 h 30 (111) | v0.1 Socle | à venir |              |             |                         |
| 4      | 09/12, 13 h 30 – 15 h 30 (112) | v0.2 Comptes | à venir |            |             |                         |
| 5      | 09/12, 17 h 30 – 19 h 30 (112) | v0.2 Comptes | à venir |            |             |                         |

**Ce qui ressort après deux séances** : l'IA sert surtout à concevoir et à documenter (règles, contrats d'API, modèle des
bases, sécurité, outillage). Le code de l'application est encore écrit en grande partie à la main : à la séance 2, 2 commits
`feat` sur 15 portent une trace d'IA, contre 13 commits `docs` sur 20.

## Méthode

Les chiffres ne comptent que ce qui laisse une **trace vérifiable**, pendant le **créneau exact** de la séance (emploi du
temps de l'IUT, lu par BlaBlaBot) :

- **Commits** : toutes les branches du dépôt, hors commits de fusion, à l'heure de leur auteur. Un commit compte « avec IA »
  s'il porte la ligne `Co-Authored-By: Claude …` que Claude Code ajoute.
- **PR** : la description contient la signature « Generated with Claude Code ».
- **Relectures** : approbations et demandes de changement déposées sur GitHub.
- **Comptes rendus de session** : un fichier par session Claude Code, sur le dépôt privé `BlaBlaNoSQL/comptes-rendus`.
  L'outil est en place depuis la fusion de la PR 42, le 03/12 : il servira à partir de la séance 3.
- **Journal de pilotage** de l'assistant chef de projet, pour le travail hors dépôt (Discord, GitHub, BlaBlaBot).

**Limite** : pas de trace ne veut pas dire pas d'IA. Une réponse copiée depuis ChatGPT, Copilot ou le chat claude.ai ne
laisse rien dans Git. Les pourcentages sont donc des **minimums**.

Pour recompter une séance (exemple : séance 2) :

```bash
git fetch --all
git log --remotes --no-merges --since="2026-12-02 17:30" --until="2026-12-02 19:30" --format='%h|%an|%s|%(trailers:key=Co-authored-by,valueonly,separator=;)'
```

Recompter **dès la fin de la séance** : le total baisse ensuite, car les commits d'une branche fusionnée puis supprimée ne
sont plus visibles.

## Outils d'IA en place

| Outil | Qui s'en sert | À quoi il sert |
| ----- | ------------- | -------------- |
| **Claude Code** | Une partie de l'équipe | Écrire du code, de la documentation, des commits et des PR, depuis le dépôt |
| **Règles partagées** : `AGENTS.md` et `CLAUDE.md` (racine, `backend/`, `frontend/`, `database/`) | Tous les agents | Les mêmes règles pour Claude Code, Copilot, Cursor et Codex : langue, nommage, architecture, Definition of Done |
| **SAGA** (`/saga-projet`) | Utilisateurs de Claude Code | Réserve les fichiers qu'un agent modifie, pour que deux agents ne s'écrasent pas le travail |
| **Contrôle du nommage** (`.github/scripts/nommage.mjs`) | CI et Claude Code | Bloque les noms de branche et de commit hors règles, avant le push (PR 51, en relecture) |
| **Comptes rendus de session** | Utilisateurs de Claude Code | Un compte rendu horodaté par session : objectif, décisions, reste à faire (PR 42) |
| **BlaBlaBot** (bot Discord, modèle Claude) | Toute l'équipe | `/demande` répond aux questions sur le projet ; récap de chaque pôle 10 min avant la séance |

---

## Séance 1 · 27/11 · lancement

**Créneau** 9 h – 12 h, salle 112. **Objectif** : se répartir les rôles et mettre en place les outils de l'équipe.

### En chiffres

| Domaine | Commits | dont avec IA |
| ------- | ------- | ------------ |
| Organisation, CI, règles | 14 | 5 |
| Architecture des bases | 1 | 1 |
| API | 2 | 0 |
| Identité visuelle | 1 | 1 |
| **Total** | **18** | **7** |

7 PR ouvertes, dont 3 avec une description rédigée par Claude Code (PR 3, 6, 7).

### Ce qui a été confié à l'IA

- **Pilotage** (Claude Code, avec le navigateur) : structure du serveur Discord (une catégorie par pôle, rôles, droits,
  filtre de modération), visuel d'annonce de la répartition des rôles, réglages de l'organisation GitHub (protection des
  branches, tableau de suivi), squelette du dépôt.
- **Règles communes des agents** (Arthur et Malik) : `AGENTS.md` racine et un par pôle, `CONTRIBUTING.md`,
  `DEFINITION_OF_DONE.md` (PR 7). Choix fait ce jour-là : les règles vivent dans `AGENTS.md`, lu par tous les agents, et
  jamais seulement dans un outil propre à Claude.
- **Coordination des agents** : skill SAGA adapté au projet (PR 6).
- **Architecture** (Arthur) : première analyse qui retient Cassandra + Redis + MongoDB.
- **Logo, bannière et logo animé** du projet (Arthur).
- **Réunion des responsables** (10 h 34) : enregistrée, transcrite sur l'ordinateur (Whisper, rien envoyé en ligne), puis
  résumée en un bilan des décisions (`reunions/`, hors dépôt).

### Fait sans trace d'IA

CI des PR, modèles de PR et règle de langue des commits (Loïs) ; premier squelette Express de l'API (Rémi).

### Contrôle humain et limites

- Chaque PR passe par deux relectures avant d'entrer dans `develop`.
- **Erreur de l'IA, rattrapée** : en réorganisant Discord, Claude a regroupé tous les pôles dans une seule catégorie et
  supprimé les autres, alors qu'il en fallait une par pôle. Les catégories ont été recréées et chaque salon vérifié.
- Arthur a lancé un sondage dans #général sur l'agent IA que chacun utilise.

---

## Séance 2 · 02/12 · v0.1 Socle

**Créneau** 17 h 30 – 19 h 30, salle 111. **Objectif** : chaque pôle arrive avec son plan et pose son socle (bases, API, site).

### En chiffres

| Domaine | Commits | dont avec IA |
| ------- | ------- | ------------ |
| API | 20 | 9 |
| Bases de données | 13 | 8 |
| Front React | 10 | 3 |
| Sécurité JWT | 3 | 0 |
| Organisation et outillage | 6 | 6 |
| **Total** | **52** | **26** |

- 11 personnes ont commité ; 6 ont au moins un commit fait avec Claude Code.
- 17 PR ouvertes, dont 9 avec une description rédigée par Claude Code.
- 27 relectures déposées pendant le créneau (approbations ou demandes de changement).
- Par type de commit : `docs` 13 sur 20 avec IA, `chore` 6 sur 8, `fix` 4 sur 7, `feat` 2 sur 15.

### Ce qui a été confié à l'IA

- **Bases de données** : contrats des clés Redis et règles de sécurité des bases, Docker Compose sécurisé des trois bases
  (PR 39), liste de toutes les requêtes de l'application (PR 48), écritures sûres des places et des notes, protection contre
  l'énumération des comptes, documentation des changements de mot de passe.
- **API** : documentation de la route `/health` et du socle, gestionnaire d'erreurs durci (valeurs qui ne sont pas des
  `Error`, codes 4xx), points encore ouverts du contrat d'authentification, descriptions des PR 43 et 49.
- **Front** : règle « les appels à l'API passent par `src/services` », description de la structure réelle, skill d'écran
  React responsive (PR 47).
- **Organisation et outillage** : relecteur sécurité tiré au sort sur les PR de code (PR 50), contrôle automatique du
  nommage (PR 51), comptes rendus de session (PR 42), feuille de route passée à trois bases (PR 36), état des PR de chaque
  pôle préparé en parallèle par cinq agents, un par pôle.
- **BlaBlaBot**, amélioré juste avant la séance : contexte envoyé à Claude réduit d'environ 40 000 à 3 900 tokens (mis en
  cache), six outils consultés seulement si besoin (fichiers, Kanban, PR, planning), réponses de 100 mots au plus. Mesure :
  0,064 $ pour une question lourde, 0,01 à 0,02 $ pour une question simple.
- **SAGA** mis en service pendant la séance : tableau partagé initialisé, blocage d'un fichier réservé vérifié.

### Fait sans trace d'IA

Le code du site React (mise en page, navigation, client d'API), le socle Express en couches et la connexion aux trois bases,
le modèle Cassandra des utilisateurs, la doc des rôles et du jeton JWT.

### Contrôle humain et limites

- La relecture a fait son travail sur le modèle des utilisateurs (PR 38) : 9 remarques en ligne (inscription non atomique,
  casse de l'email, niveau sériel des transactions légères…), toutes traitées en trois commits pendant la séance.
- **Règle que l'IA ne suivait pas encore** : deux commits faits avec Claude dépassent 72 caractères. Le contrôle du nommage
  (PR 51) le vérifiera avant chaque push, pour les humains comme pour les agents.
- **Trou dans la mesure** : l'outil des comptes rendus n'était pas encore fusionné pendant la séance (PR 42, fusionnée le
  03/12). Cette synthèse repose donc sur Git et GitHub, et ne voit pas l'IA utilisée hors de Claude Code.

### Pour la séance 3

- Mettre `develop` à jour dans chaque clone, pour que chaque session Claude Code laisse son compte rendu (PR 42).
- Chaque utilisateur de Claude Code s'inscrit à SAGA (`/saga-projet`, sur `develop` à jour).
- Livrer la v0.1 Socle : les trois bases, l'API (`/api/health`) et le site qui affiche leur état, CI verte.
