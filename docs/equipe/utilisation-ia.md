# Utilisation de l'IA, séance par séance

Ce document dit, pour chaque séance du projet, **ce que l'équipe a confié à l'IA, ce qu'elle a fait elle-même et ce qui a
été vérifié par un humain**. Il est complété à la fin de chaque séance.

## Vue d'ensemble

| Séance | Date et créneau             | Jalon      | Commits | dont avec IA | PR ouvertes | dont description par IA |
| ------ | --------------------------- | ---------- | ------- | ------------ | ----------- | ----------------------- |
| 1      | 27/11, 9 h – 12 h (112)     | Lancement  | 18      | 7 (39 %)     | 7           | 3                       |
| 2      | 02/12, 17 h 30 – 19 h 30 (111) | v0.1 Socle | 51      | 25 (49 %)    | 17          | 8                       |
| 3      | 04/12, 17 h 30 – 19 h 30 (111), relevé à 19 h 20 | v0.1 Socle | 45 | 27 (60 %) | 25          | 18                      |
| 4      | 09/12, 13 h 30 – 15 h 30 (112) | v0.2 Comptes | 83 | 32 (39 %) | 19 | 8 |
| 5      | 09/12, 17 h 30 – 19 h 30 (112), relevé à 19 h 22 | v0.3 à v1.0 | 72 | 46 (64 %) | 26 | 19 |

**Ce qui ressort après cinq séances** : la part des commits signés par Claude Code change beaucoup d'une séance à
l'autre (39 %, 49 %, 60 %, 39 %, 64 %). La baisse de la séance 4 vient de la mesure, pas de l'usage : en ajoutant les
commits faits dans des sessions Claude Code sans la signature, on arrive à 71 % au moins. Depuis le 09/12, l'IA sert
autant à relire qu'à écrire : plus de deux comptes rendus sur trois sont des relectures de PR.

## Méthode

Les chiffres ne comptent que ce qui laisse une **trace vérifiable**, pendant le **créneau exact** de la séance (emploi du
temps de l'IUT, lu par BlaBlaBot) :

- **Commits** : toutes les branches du dépôt, hors commits de fusion, à l'heure de leur auteur. Un commit compte « avec IA »
  s'il porte la ligne `Co-Authored-By: Claude …` que Claude Code ajoute.
- **Fusions « squash »** (un seul commit pour toute la PR, titre qui finit par `(#NN)`) : comptées seulement si le travail a
  été fait pendant la séance **et** si les commits d'origine ne sont plus visibles. Sinon, le même travail compterait deux
  fois, ou dans la mauvaise séance.
- **PR** : la description contient la signature « Generated with Claude Code ». Une description recopiée d'une autre PR ne
  compte pas.
- **Relectures** : approbations et demandes de changement déposées sur GitHub.
- **Comptes rendus de session** : un fichier par session Claude Code, sur le dépôt privé `BlaBlaNoSQL/comptes-rendus`.
  L'outil est en place depuis la fusion de la PR 42, le 03/12 : il sert depuis la séance 3.
- **Journal de pilotage** de l'assistant chef de projet, pour le travail hors dépôt (Discord, GitHub, BlaBlaBot).
- **Relectures avec IA** : signées « Relecture préparée avec Claude Code » ou « Generated with Claude Code ».
- **Branches supprimées** : leurs commits restent lisibles dans les PR
  (`git fetch origin '+refs/pull/*/head:refs/pull/*/head'`). Les séances 4 et 5 ont été comptées ainsi.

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
| **Contrôle du nommage** (`.github/scripts/nommage.mjs`) | CI et Claude Code | Bloque les noms de branche et de commit hors règles, avant le push (PR 51) |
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
| Bases de données | 12 | 7 |
| Front React | 10 | 3 |
| Sécurité JWT | 3 | 0 |
| Organisation et outillage | 6 | 6 |
| **Total** | **51** | **25** |

_Chiffres corrigés le 04/12 : la fusion de la PR 39 était comptée en plus de ses commits, et la description de la PR 49 est
une copie de celle de la PR 48._

- 11 personnes ont commité ; 6 ont au moins un commit fait avec Claude Code.
- 17 PR ouvertes, dont 8 avec une description rédigée par Claude Code.
- 27 relectures déposées pendant le créneau (approbations ou demandes de changement).
- Par type de commit : `docs` 13 sur 20 avec IA, `chore` 6 sur 8, `fix` 4 sur 7, `feat` 1 sur 14.

### Ce qui a été confié à l'IA

- **Bases de données** : contrats des clés Redis et règles de sécurité des bases, Docker Compose sécurisé des trois bases
  (PR 39), liste de toutes les requêtes de l'application (PR 48), écritures sûres des places et des notes, protection contre
  l'énumération des comptes, documentation des changements de mot de passe.
- **API** : documentation de la route `/health` et du socle, gestionnaire d'erreurs durci (valeurs qui ne sont pas des
  `Error`, codes 4xx), points encore ouverts du contrat d'authentification, description de la PR 43.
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

---

## Séance 3 · 04/12 · v0.1 Socle

**Créneau** 17 h 30 – 19 h 30, salle 111. **Objectif** : livrer la v0.1 Socle et avancer sur la v0.2 Comptes.
**Chiffres arrêtés à 19 h 20**, dix minutes avant la fin : ce qui a été fait ensuite n'est pas compté.

### En chiffres

| Domaine | Commits | dont avec IA |
| ------- | ------- | ------------ |
| API | 13 | 5 |
| Bases de données | 18 | 11 |
| Front React | 1 | 1 |
| Sécurité JWT | 3 | 0 |
| Organisation et outillage | 10 | 10 |
| **Total** | **45** | **27** |

- 10 personnes ont commité ; 7 ont au moins un commit fait avec Claude Code.
- 25 PR ouvertes, dont 18 avec une description rédigée par Claude Code ; 23 PR fusionnées pendant le créneau.
- 62 relectures déposées (59 approbations, 3 demandes de changement).
- Par type de commit : `docs` 8 sur 10 avec IA, `chore` 1 sur 3, `fix` 8 sur 11, `feat` 10 sur 19.
- 17 comptes rendus de session Claude Code, laissés par 7 personnes.

**Par rapport à la séance 2** : un peu moins de commits (45 contre 51), mais une part d'IA plus forte (60 % contre 49 %), plus
de PR ouvertes (25 contre 17) et plus de relectures (62 contre 27).

### Ce qui a été confié à l'IA

- **Bases de données** : connexion Redis pour le Pub/Sub (PR 60), tentatives de connexion et révocation des jetons dans Redis
  (PR 62), collection MongoDB `trips_search` (PR 64), positions en direct et progression sur l'itinéraire (PR 66), modèle
  Cassandra des comptes (PR 71).
- **API** : route `GET /api/health`, qui donne l'état des trois bases (PR 63), flux des positions en direct (PR 79),
  documentation de la connexion aux bases et de l'authentification.
- **Front** : écrans de connexion, d'inscription et de profil (PR 59).
- **Organisation et outillage** : README complété (PR 61 et 68), fins de ligne communes à Windows et Mac (PR 67), relecture
  obligatoire du responsable du pôle (PR 74), réparation des labels automatiques (PR 77, ouverte).
- **Relecture** : plusieurs PR ont été relues avec Claude Code (tests lancés, essais sur des bases jetables), d'après les
  comptes rendus. GitHub Copilot a aussi relu la PR 66.
- **Pilotage** : écran de suivi du projet projeté en classe, publication de la release v0.1.0 à 18 h 52.

### Fait sans trace d'IA

Les middlewares JWT `authenticate`, `authorize` et `isOwner` (PR 73), l'ajout des identifiants dans le client Cassandra
(PR 58 ; seule sa documentation est faite avec Claude).

L'inscription, la connexion et le profil côté API (PR 69), les comptes de démo (PR 65) et les tables des trajets et des
réservations (PR 70) n'ont pas la signature de Claude sur leur code, **mais les comptes rendus montrent qu'ils ont été faits
dans des sessions Claude Code**. Au moins 7 commits comptés « sans IA » sont dans ce cas : les 27 commits sont bien un minimum.

### Contrôle humain et limites

- **Erreur vue en relecture** (PR 48, écrite avec Claude) : une annulation envoyée deux fois rendait deux places. Corrigé
  pendant la séance avec Claude, puis approuvé.
- **Autre erreur vue en relecture** (PR 66) : sur un aller-retour, la progression du trajet pouvait reculer. Signalé par
  Copilot, confirmé par un relecteur, corrigé avant la fusion.
- **Erreur passée dans `develop`** (PR 71) : rejouer le schéma Cassandra efface les noms des comptes créés avant elle. La
  correction (PR 80) a été fusionnée à 19 h 23.
- **Travail en double** : la connexion à Cassandra a été corrigée deux fois en parallèle. La PR 57, faite avec Claude, a été
  fermée au profit de la PR 58. Les PR 69, 71 et 73 créaient aussi des fichiers en double.
- **Recette de la v0.1** : elle a été déroulée par un agent, pas par le pôle Qualité comme le prévoit la feuille de route.
- **Trou dans la mesure** : des personnes qui ont commité avec Claude n'ont laissé aucun compte rendu. La PR 56, qui devait
  activer l'outil depuis n'importe quel dossier, a été fermée sans fusion.

### Pour la séance 4 (09/12, 13 h 30)

- Fusionner la PR 73 (middlewares JWT).
- Terminer la v0.2 Comptes : déconnexion, renouvellement du jeton, puis recette par le pôle Qualité, cas 401 et 403 compris.
- Avant de corriger un problème, regarder les branches ouvertes et SAGA, pour ne pas le corriger deux fois.
- Garder la ligne `Co-Authored-By: Claude …` dans les commits faits avec Claude Code, et ouvrir Claude Code dans un clone à
  jour pour laisser un compte rendu.

---

## Séance 4 · 09/12 · v0.2 Comptes

**Créneau** 13 h 30 – 15 h 30, salle 112. **Objectif** : livrer la v0.2 Comptes et lancer la v0.3 Trajets.

### En chiffres

| Domaine | Commits | dont avec IA |
| ------- | ------- | ------------ |
| API | 20 | 3 |
| Bases de données | 47 | 26 |
| Front React | 12 | 0 |
| Sécurité JWT | 2 | 2 |
| Qualité et documentation | 1 | 1 |
| Organisation et outillage | 1 | 0 |
| **Total** | **83** | **32** |

- 11 personnes ont commité ; 5 ont au moins un commit signé par Claude Code.
- 19 PR ouvertes, dont 8 avec une description rédigée par Claude Code ; 18 PR fusionnées pendant le créneau.
- 65 relectures déposées (49 approbations, 16 demandes de changement) par 13 personnes, et 105 commentaires de
  relecture.
- Par type de commit : `docs` 19 sur 26 avec IA, `fix` 6 sur 26, `feat` 6 sur 25, `refactor` 1 sur 4.
- 27 comptes rendus de session Claude Code, laissés par 7 personnes. Près de deux sur trois servent à relire une PR.

**Par rapport à la séance 3** : presque deux fois plus de commits (83 contre 45), mais une part signée plus faible (39 %
contre 60 %). L'usage de l'IA n'a pas baissé : trois personnes ont travaillé dans Claude Code sans que leurs commits
portent la signature (voir « Fait sans trace d'IA »).

### Ce qui a été confié à l'IA

- **Bases de données** : tables des trajets et des réservations reportées dans la liste des requêtes, avec des
  réservations sûres en cas de nouvel essai (PR 85), numérotation des requêtes Cassandra (PR 91), publication des
  événements des trajets après chaque écriture (PR 92), colonne `version` qui ordonne ces écritures (PR 97), test de
  charge Redis des positions (PR 99), réservation et annulation par transactions légères (PR 101).
- **API** : service des réservations réparé après une fusion de `develop` qui l'avait cassé, place libérée sur toute
  erreur de réservation (PR 100).
- **Sécurité JWT** : renouvellement du jeton, déconnexion et cookie de refresh (PR 87).
- **Qualité et documentation** : relectures Qualité de 7 PR (de la 96 à la 103) préparées avec Claude Code. L'agent
  relance les tests dans une copie à part, essaie les cas limites, puis rend un avis, publié si la personne le décide.
- **Relectures des pôles** : les PR des bases ont été relues avec Claude Code, parfois en cinq ou six passes sur la même
  PR (PR 85). Plusieurs essais sur des bases jetables (Cassandra, Redis), supprimées ensuite.
- **Pilotage** : suivi des PR depuis un clone (contrôle toutes les 3 minutes, un sous-chat par pôle), doublons repérés,
  recette sur une copie neuve de `develop`, puis release v0.2.0 publiée à 14 h 28. Le correctif CORS qui bloquait la
  connexion depuis le site (PR 84) a été préparé la nuit d'avant, hors séance. Depuis 15 h, l'écran mural relance seul
  une base arrêtée.

### Fait sans trace d'IA

Le front des trajets (recherche, fiche, réservation, publication : PR 90) et les premiers écrans de la v0.4 (notation,
suivi en direct : PR 104), les trajets de démo (PR 86), la documentation des routes et la première version des
réservations côté API (PR 89 et 100).

Les routes des trajets (PR 96), la correction du `--reset` (PR 98), l'historique GPS (PR 102), le script qui reconstruit
la recherche MongoDB (PR 95) et le consommateur qui la tient à jour (PR 103) n'ont pas la signature de Claude sur leur
code, **mais les comptes rendus montrent qu'ils ont été faits dans des sessions Claude Code**. Au moins 27 commits
comptés « sans IA » sont dans ce cas : les 32 commits sont bien un minimum.

### Contrôle humain et limites

- **Erreurs vues en relecture** : la recherche des trajets (PR 96) ne renvoyait pas le format attendu par le front. Une
  relecture Qualité préparée avec Claude l'a vu, l'auteur a corrigé avant la fusion. Sur la PR 92, l'heure de l'API ne
  suffisait pas à ordonner les événements d'un trajet : d'où la colonne `version` (PR 97). Sur la PR 102, une plage de
  dates énorme faisait planter le calcul des jours : corrigé.
- **Travail en double** : la déconnexion a été écrite deux fois (PR 87 et 93, la 93 est fermée). Les PR 100 (API) et 101
  (BDD) créaient le même model et le même service de réservation : la 100 a été fusionnée d'abord, la 101 adaptée
  ensuite. Un verrou SAGA a en revanche évité d'écrire deux fois le même passage de `cassandra.md`.
- **Fusions trop rapides** : la PR 88 (`AGENTS.md`) a été fusionnée sans l'accord du chef de projet que demandent les
  règles, et la PR 100 sans relecture Qualité de ses derniers commits.
- **Erreurs de l'IA** : un compte rendu donnait des heures inventées, corrigées dans la session. En lançant
  l'application pour la montrer, un agent a démarré par erreur une seconde copie de l'écran mural. En se fermant, elle a
  arrêté les bases de l'écran, relancées à 14 h 52 : c'est sans doute l'arrêt noté entre 14 h 47 et 14 h 51.
- **Force-push** : un auteur a réécrit sa branche et effacé le correctif qu'un agent y avait poussé (PR 100). L'agent
  l'a repris sans forcer à son tour.
- **Recette de la v0.2** : déroulée par l'agent de pilotage, comme celle de la v0.1, et non par le pôle Qualité.
- **Essais limités** : plusieurs postes n'avaient ni Docker ni `.env`. Une partie du code n'a été testée qu'avec des
  doubles, pas sur de vraies bases.
- **Trou dans la mesure** : trois personnes ont travaillé dans Claude Code sans la ligne `Co-Authored-By`, et trois
  autres ont commité avec Claude sans laisser de compte rendu.

### Pour la séance 5 (09/12, 17 h 30)

- Régler le conflit de la PR 101 avec `develop`, puis la fusionner.
- Relire et fusionner les PR 102, 103 et 104, puis publier la v0.3 Trajets après sa recette.
- Avant de commencer une tâche, regarder les PR ouvertes et SAGA : deux doublons à cette séance.
- Garder la ligne `Co-Authored-By: Claude …` dans les commits faits avec Claude Code.

---

## Séance 5 · 09/12 · v0.3 Trajets, v0.4 Complet et v1.0 Rendu

**Créneau** 17 h 30 – 19 h 30, salle 112. **Objectif** : livrer la v0.3 Trajets, puis la v0.4 Complet et la v1.0 du rendu.
**Chiffres provisoires, arrêtés à 19 h 22** : la séance n'était pas finie, ce qui a été fait ensuite n'est pas compté.

Le travail fait entre les deux séances (15 h 30 – 17 h 30) n'est compté dans aucune : ni commit ni PR, seulement
quelques relectures en local et un commentaire de suivi.

### En chiffres

| Domaine | Commits | dont avec IA |
| ------- | ------- | ------------ |
| API | 14 | 4 |
| Bases de données | 41 | 30 |
| Front React | 8 | 6 |
| Sécurité JWT | 2 | 2 |
| Qualité et documentation | 6 | 4 |
| Organisation et outillage | 1 | 0 |
| **Total** | **72** | **46** |

- 14 personnes ont commité ; 9 ont au moins un commit signé par Claude Code.
- 26 PR ouvertes, dont 19 avec une description rédigée par Claude Code ; 25 PR fusionnées pendant le créneau. Les PR 116
  et 117 ont été fermées puis refaites aussitôt (PR 119 et 120).
- 79 relectures déposées (64 approbations, 15 demandes de changement) par 14 personnes.
- Par type de commit : `docs` 21 sur 30 avec IA, `feat` 12 sur 19, `fix` 12 sur 17, `refactor` 1 sur 4, `chore` 0 sur 2.
- 20 comptes rendus de session Claude Code commencés pendant le créneau, par 4 personnes ; 9 sessions ouvertes à la
  séance 4 ont continué. Trois nouveaux comptes rendus sur quatre sont des relectures de PR.

**Par rapport à la séance 4** : un peu moins de commits (72 contre 83), mais la plus forte part signée jusqu'ici (64 %),
plus de PR ouvertes (26 contre 19) et plus de relectures (79 contre 65).

### Ce qui a été confié à l'IA

- **Bases de données** : avis uniques par trajet et note par rôle (PR 115, écrite par trois agents en parallèle :
  schéma, service, doc), recherche MongoDB par axe et autour d'un point avec cache Redis (PR 110), reconstruction de la
  recherche avec les versions (PR 111), statistiques par agrégation (PR 118), recalcul des compteurs de notes (PR 126),
  tests de charge avec l'historique Cassandra et 1 000 utilisateurs simulés (PR 107, 112 et 124), doc Redis et seconde
  base alignée sur le code livré (PR 123).
- **API** : routes des avis, reprises pour ne garder que les routes branchées sur le service des bases (PR 113).
- **Sécurité JWT** : au plus 5 flux en direct par personne, flux fermé à l'expiration du jeton (PR 109), décisions de
  sécurité et limites connues consignées (PR 119 et 120).
- **Front React** : suivi d'un trajet planifié qui a déjà des positions et fin de trajet (PR 125), position lue avant le
  départ (PR 130), deux corrections d'accessibilité sur la notation et la carte.
- **Qualité et documentation** : audit de toute la documentation (35 fichiers) contre le code de `develop`, puis 13 docs
  et les règles de l'équipe alignées (PR 127 et 129). 11 sessions de relecture Qualité préparées avec Claude Code.
- **Pilotage** : recette sur une copie neuve de `develop`, puis release v0.3.0 publiée à 18 h 26.

Après 19 h 22 (non compté dans les chiffres) :

- **Bases de données** : preuves `explain()` de l'usage des index MongoDB (PR 134), documentation Cassandra (tables,
  cohérence, CAP, volumétrie : PR 131, corrigée après relecture), publication des trajets partagée entre le model et le
  chargeur de démo (PR 132).
- **Relectures** : les PR 131, 132 et 134 relues par des agents en parallèle, chaque problème signalé contre-vérifié par
  un second agent avant d'être retenu.
- **Pilotage** : recette automatique de v0.1 à v0.4 (38 points sur 43, avis et suivi en direct de bout en bout), liste
  des défauts, puis releases v0.4.0 et v1.0.0.

### Fait sans trace d'IA

La carte OpenStreetMap du suivi en direct, la première version de la validation des entrées de l'API (PR 105), l'import
de trajets réels depuis le registre public du covoiturage (PR 114) et le nettoyage des avis au `--reset` (PR 128).

Les routes des positions (PR 106), le simulateur GPS (PR 108), les dernières corrections du consommateur MongoDB (PR
103) et des tests ajoutés à la validation des entrées (PR 105) n'ont pas la signature de Claude, **mais les comptes
rendus les placent dans des sessions Claude Code** : au moins 10 commits.

### Contrôle humain et limites

- **Erreurs vues en relecture, corrigées avant la fusion** : le test de charge de 1 000 utilisateurs aurait réservé des
  places sur les trajets de démo (PR 112) ; le nettoyage d'un test interrompu laissait des restes (PR 124) ; un trajet
  terminé redevenait « En route » sur le site (PR 125) ; les routes des avis s'appuyaient sur des tables qui
  n'existaient pas encore (PR 113).
- **L'IA se trompe aussi en relecture** : une relecture préparée avec Claude citait le mauvais fichier et surestimait un
  risque (PR 103). Une correction proposée par un agent sur la PR 101 avait un trou, repéré à la relecture suivante. Les
  deux erreurs ont été signalées sur la PR.
- **Travail en double, encore** : les PR 113 (API) et 115 (BDD) recréaient le même service des avis. Réglé comme à la
  séance 4 : la base d'un côté, les routes de l'autre. Un correctif du front (PR 125) a été préparé deux fois ; le
  second n'a pas été poussé.
- **Garde-fous des agents** : des corrections automatiques ont visé la PR d'une autre personne, l'agent les a ignorées
  comme le demandent les règles. Un agent coupé par la limite d'usage a été relancé ensuite.
- **Recette de la v0.3** : faite depuis le pilotage avant la release ; aucun compte rendu ne montre une recette par le
  pôle Qualité. La recette automatique de l'écran mural ne couvre encore que la v0.2.
- **Trou dans la mesure** : une personne a demandé à Claude de ne plus mettre la ligne `Co-Authored-By` dans ses commits
  ; au moins 3 de ses commits sont comptés « sans IA ». Quatre personnes ont commité avec Claude sans laisser de compte
  rendu.

### Après la v1.0

- Faire passer un trajet « en cours » puis « terminé » côté API : sans cela, un trajet publié dans l'application ne peut
  pas être noté.
- Écrire les routes qui manquent : progression, passagers d'un trajet, trajets publiés, modification et suppression.
- Rafraîchir le jeton côté site, pour ne plus être déconnecté au bout de 15 minutes.
- Publier `trip.created` à la publication d'un trajet, pour que la recherche MongoDB le voie sans reconstruction.

