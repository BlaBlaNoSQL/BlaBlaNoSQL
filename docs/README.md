# Documentation du projet

Sommaire de `docs/`. Un tiroir par pôle : chaque pôle tient le sien à jour, dans la même PR que le changement qu'il décrit.
Les règles de travail, elles, sont dans [AGENTS.md](../AGENTS.md) et dans le `AGENTS.md` de chaque dossier de code.

## Les tiroirs

| Tiroir                          | Ce qu'on y trouve                                                                  | Tenu par                              |
| ------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------- |
| [architecture/](architecture/)  | [architecture.md](architecture/architecture.md) : schéma global, répartition des données, CAP, réplication · [analyse-bdd.md](architecture/analyse-bdd.md) : analyse et architecture des trois bases | Architecte NoSQL        |
| [bases/](bases/)                | [schema-bases-de-donnees.pdf](bases/schema-bases-de-donnees.pdf) : schéma des trois bases en 5 pages · [requetes.md](bases/requetes.md) : toutes les requêtes (*query-first*) · [cassandra.md](bases/cassandra.md) : requêtes et tables · [redis.md](bases/redis.md) : clés et événements · [mongodb.md](bases/mongodb.md) : collection `trips_search`, validation et index · [seconde-base.md](bases/seconde-base.md) : choix et justification · [securite.md](bases/securite.md) : comptes, droits, sauvegardes · [charge-positions.md](bases/charge-positions.md) : test de charge des positions (Redis, Cassandra) · [charge-utilisateurs.md](bases/charge-utilisateurs.md) : test de charge des utilisateurs (1 000 simultanés) | Pôles base principale et base secondaire |
| [api/](api/)                    | [api-rest.md](api/api-rest.md) : le contrat entre le back et le front · [socle.md](api/socle.md) : démarrage, connexion aux bases, CORS, erreurs, models, tests | Pôle API |
| [securite/](securite/)          | [jwt.md](securite/jwt.md) : rôles, jeton, middlewares, cas à tester                | Pôle Sécurité JWT                     |
| [front/](front/)                | [accessibilite.md](front/accessibilite.md) : règles d'accessibilité et vérifications · [maquettes.md](front/maquettes.md) : écrans de v0.2 et v0.3, palette et contrastes | Pôle React |
| [equipe/](equipe/)              | [organisation-git.md](equipe/organisation-git.md) : branches, commits, PR, CI · [versions.md](equipe/versions.md) : feuille de route, versions et releases · [issues-a-creer.md](equipe/issues-a-creer.md) · [utilisation-ia.md](equipe/utilisation-ia.md) : utilisation de l'IA, séance par séance | Pôle Qualité et documentation |
| [assets/](assets/)              | Logo et bannière                                                                   | Pôle Qualité et documentation         |

[decisions.md](decisions.md) : le journal des décisions de l'équipe, une ligne par décision, la plus récente en haut.

## Où ranger un nouveau document

- **Dans le tiroir du pôle qui le tient**, pas à la racine de `docs/`. Seuls ce sommaire et `decisions.md` restent à la racine.
- **Un fichier par sujet**, nommé en minuscules avec des tirets : `jeu-de-donnees.md`, `maquettes.md`.
- **Le plan d'un pôle** (ce qu'il va faire et comment) : `plan.md` dans son tiroir.
- **Une image ou un schéma** d'un document : dans le même tiroir que lui. `assets/` ne sert qu'à l'identité du projet.
- **Un nouveau fichier s'ajoute à ce sommaire** dans la même PR.

## Ce qui est attendu au rendu

| Livrable du sujet        | Où il se trouve                                                              |
| ------------------------ | ---------------------------------------------------------------------------- |
| README                   | [README.md](../README.md) à la racine                                        |
| Documentation de l'API   | [api/api-rest.md](api/api-rest.md)                                           |
| Schéma des bases         | [bases/schema-bases-de-donnees.pdf](bases/schema-bases-de-donnees.pdf) (vue d'ensemble), [bases/cassandra.md](bases/cassandra.md), [bases/mongodb.md](bases/mongodb.md), [bases/seconde-base.md](bases/seconde-base.md), fichiers `.cql` et scripts MongoDB de `database/` |
| Justification de la seconde base | [bases/seconde-base.md](bases/seconde-base.md)                       |
| Jeu de données de démo   | Comptes générés : `database/seed-users.cql`. Trajets générés : `scripts/seed-trips.js` ([bases/cassandra.md](bases/cassandra.md), « Données de démo »). Jeu volumineux : `scripts/import-open-data.js`, registre de preuve de covoiturage ([database/open-data.md](../database/open-data.md) : source, licence, volumétrie) |

## Tenir la documentation à jour

- La doc change **dans la même PR** que le code : une route livrée sans sa ligne dans le contrat d'API n'est pas finie.
- Une décision prise en réunion ou dans une PR s'ajoute à [decisions.md](decisions.md), et sort de la liste « À décider »
  d'[AGENTS.md](../AGENTS.md).
- Un document qui ne correspond plus au code se corrige ou se supprime : une doc fausse est pire que pas de doc.
