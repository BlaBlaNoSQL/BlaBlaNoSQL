# Versions de l'application

La feuille de route du projet, version par version. Chaque version est **une application qui marche**, de la base jusqu'à
l'écran, publiée en *release* sur GitHub. Pour chaque version, chaque pôle sait ce qu'il doit livrer.

## Les règles

- **Une seule version pour toute l'application**, pas une par pôle : le React seul ou l'API seule ne se démontrent pas.
- **Une version = une tranche complète.** Son scénario de recette passe de bout en bout : la base stocke, l'API répond,
  l'écran affiche.
- **On ne décale pas une version.** À l'échéance, elle sort avec ce qui est prêt ; ce qui manque passe à la version
  suivante. Sinon tout glisse jusqu'au rendu.
- **Chaque PR porte le milestone de la version qu'elle vise** (champ *Milestone*, à droite de la PR). Une PR sans milestone
  n'est pas prévue dans la feuille de route : en parler à son responsable de pôle.
- Les pôles restent en chaîne (base de données, puis API, puis React) : chaque pôle **prépare la version suivante** pour
  le pôle qui dépend de lui. Le React peut avancer sur des données factices qui suivent le contrat
  [api/api-rest.md](../api/api-rest.md), avant que la route existe.
- Numérotation `vMAJEUR.MINEUR.CORRECTIF` ([SemVer](https://semver.org/lang/fr/)) : `0.x` jusqu'au rendu, `1.0.0` au rendu.
  Une correction publiée après une version donne `v0.2.1`, `v0.2.2`…

## Vue d'ensemble

Les heures sont celles du projet (16 h au total), comptées sur les séances de l'emploi du temps.

| Version | Nom       | Ce qu'on peut faire dans l'application                                    | Échéance                      |
| ------- | --------- | ------------------------------------------------------------------------- | ----------------------------- |
| v0.1.0  | Socle     | Tout démarre : les trois bases, l'API, le site ; la CI est verte           | 04/12, fin de séance (h 7)    |
| v0.2.0  | Comptes   | S'inscrire, se connecter, voir son profil ; les rôles sont appliqués       | 09/12, fin de séance (h 11)   |
| v0.3.0  | Trajets   | Publier un trajet, le trouver par recherche multicritère, réserver         | h 13 (date à venir)           |
| v0.4.0  | Complet   | Évaluations, géolocalisation simulée, jeu de démo : *release candidate*    | h 15 (date à venir)           |
| v1.0.0  | Rendu     | Rien de nouveau : corrections, documentation, démo prête                   | h 16, date de rendu           |

Après v0.4.0, **plus aucune nouvelle fonctionnalité** : seulement des corrections et de la documentation.

## v0.1.0 · Socle

**Recette** : depuis un clone neuf, en suivant seulement le [README](../../README.md), on lance les trois bases (Cassandra, Redis,
MongoDB), puis l'API : `GET /api/health` répond 200 avec l'état des trois bases. Le site s'ouvre et affiche cet état. La CI est verte sur `develop`.

| Pôle                    | À livrer                                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Bases de données        | Liste des requêtes de l'application (modélisation *query-first*) ; choix de Redis (temps réel, cache) et de MongoDB (recherche, statistiques) justifié sur les 7 critères dans [bases/seconde-base.md](../bases/seconde-base.md) ; keyspace et table des utilisateurs en script `.cql` rejouable ; lancement des trois bases documenté |
| API                     | Projet Express dans `backend/` (lint, tests) avec les couches de [backend/AGENTS.md](../../backend/AGENTS.md) ; connexion aux trois bases ; `GET /api/health` ; gestionnaire d'erreurs au format commun |
| Sécurité JWT            | [securite/jwt.md](../securite/jwt.md) : les rôles, le contenu et la durée du jeton, le hachage des mots de passe, le tableau route × rôle |
| React                   | Projet React dans `frontend/` (lint, build) ; navigation et mise en page responsive ; page d'accueil qui affiche l'état de l'API ; maquettes des écrans de v0.2 et v0.3 |
| Qualité & documentation | CI qui vérifie `backend/` et `frontend/` ; README : installation et lancement ; recette de la version                   |

## v0.2.0 · Comptes

**Recette** : on crée un compte, on se connecte, on voit son profil, on se déconnecte. Une route protégée répond 401 sans
jeton et 403 avec un rôle qui n'y a pas droit.

| Pôle                    | À livrer                                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Bases de données        | Tables des utilisateurs (par identifiant, par e-mail) ; quelques utilisateurs de démo de chaque rôle ; **pour v0.3** : tables des trajets et des réservations prêtes et documentées |
| API                     | Routes d'inscription, de connexion et de profil, documentées dans [api/api-rest.md](../api/api-rest.md) ; **pour v0.3** : contrat des routes des trajets et des réservations écrit |
| Sécurité JWT            | Inscription et connexion (mot de passe haché, jeton signé) ; middlewares `authenticate`, `authorize`, `isOwner` testés, cas 401 et 403 compris |
| React                   | Pages d'inscription, de connexion et de profil ; conservation du jeton ; pages réservées aux personnes connectées ; déconnexion |
| Qualité & documentation | Recette de la version ; vérification des cas 401 / 403 ; relecture de la doc de l'API                                   |

## v0.3.0 · Trajets

**Recette** : un conducteur publie un trajet. Un passager le trouve en cherchant par ville de départ, ville d'arrivée et
date, avec au moins un filtre en plus (prix maximum, places libres). Il réserve une place : le nombre de places restantes
baisse, et le conducteur voit la réservation.

| Pôle                    | À livrer                                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Bases de données        | Tables des trajets (une par requête de recherche) et des réservations ; niveau de cohérence justifié pour les places restantes ; trajets de démo ; **pour v0.4** : tables des évaluations et stockage des positions prêts |
| API                     | Routes de publication, de recherche multicritère, de détail d'un trajet, de réservation et de « mes réservations » ; entrées validées |
| Sécurité JWT            | Droits des trajets : seul un conducteur publie, seul le propriétaire modifie ou annule, on ne réserve pas son propre trajet |
| React                   | Écrans de publication, de recherche avec filtres, de fiche d'un trajet, de réservation, « mes trajets » et « mes réservations » |
| Qualité & documentation | Recette de la version ; doc des requêtes dans [bases/cassandra.md](../bases/cassandra.md) relue                           |

## v0.4.0 · Complet (*release candidate*)

**Recette** : après un trajet, le passager et le conducteur se notent ; la note moyenne apparaît sur le profil. Pendant
un trajet, la position simulée du conducteur avance sur l'écran sans recharger la page. Le jeu de démo complet se charge
en une commande. **Les recettes de v0.1 à v0.3 passent toujours.**

| Pôle                    | À livrer                                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Bases de données        | Tables des évaluations ; positions dans Redis (temps réel) ; jeu de données de démo complet, avec sa source et sa licence |
| API                     | Routes des évaluations ; simulateur de positions, transmis au front selon la méthode choisie ([AGENTS.md](../../AGENTS.md) §7 ; le code livre un flux Server-Sent Events) |
| Sécurité JWT            | On ne note qu'un trajet auquel on a participé, une seule fois ; seuls les participants suivent la position d'un trajet  |
| React                   | Notation, note moyenne sur le profil, suivi du trajet en direct                                                          |
| Qualité & documentation | Recette complète (toutes les versions) ; liste des défauts à corriger avant le rendu                                    |

## v1.0.0 · Rendu

**Recette** : la démo de la soutenance se déroule du début à la fin sur un clone neuf. Chaque livrable du sujet est à sa
place (voir [docs/README.md](../README.md), « Ce qui est attendu au rendu »).

| Pôle                    | À livrer                                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Tous les pôles          | Corrections des défauts relevés en recette ; tiroir de `docs/` du pôle à jour et relu                                    |
| Bases de données        | Schéma des trois bases ; justification de Redis et de MongoDB finalisée                                                           |
| API                     | Documentation de l'API complète, conforme aux routes livrées                                                            |
| Qualité & documentation | README final ; scénario de démo de la soutenance ; vérification de l'historique Git                                     |

## Publier une version

Le **Chef de projet et l'Assistant chef de projet**, ensemble, publient chaque version à l'échéance.

1. **Gel** : au début de la séance d'échéance, `develop` ne reçoit plus que les PR `fix` du milestone de la version.
2. **Recette** : sur un clone neuf de `develop`, on déroule le scénario de la version. Le pôle Qualité coche chaque étape.
   Ce qui ne passe pas est corrigé dans la séance, ou retiré de la version et reporté.
3. **PR de version** `develop` → `main`, titre `chore(release): v0.2.0`, avec dans la description le scénario de recette
   coché et ce qui est reporté. Le Chef de projet ou l'Assistant l'ouvre, l'autre l'approuve. Le dépôt exige une seconde
   approbation (l'auteur ne peut pas approuver sa propre PR) : un responsable de pôle la donne.
4. **Fusion** avec *Create a merge commit*.
5. **Release** : sur GitHub, *Releases* → *Draft a new release* → tag `v0.2.0` créé sur `main`, titre `v0.2.0 · Comptes`,
   puis *Generate release notes*. Ou en ligne de commande :

   ```bash
   gh release create v0.2.0 --repo BlaBlaNoSQL/BlaBlaNoSQL --target main --title "v0.2.0 · Comptes" --generate-notes
   ```

6. **Clôture** : fermer le milestone (les PR non fusionnées passent au milestone suivant), puis annoncer la version dans
   #annonces sur Discord.

Les notes de version sont rangées par pôle d'après les labels des PR (`bdd`, `back`, `securite`, `front`, `doc`, `infra`).
Ces labels sont posés automatiquement selon les dossiers touchés (voir [`.github/labeler.yml`](../../.github/labeler.yml)) ;
on peut les corriger à la main sur la PR.
