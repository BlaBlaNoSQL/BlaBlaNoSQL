# Requêtes de l'application (modélisation *query-first*)

La liste de toutes les requêtes que l'application fait aux bases, écrite **avant** les tables : en NoSQL, on modélise pour
les requêtes, pas pour les données. Chaque ligne dit quelle base et quelle structure la servent, avec quelle clé et quel
niveau de cohérence. Tenue par l'Architecte NoSQL ; une route ajoutée au [contrat d'API](../api/api-rest.md) ajoute sa
ligne ici dans la même PR.

Références : [architecture/analyse-bdd.md](../architecture/analyse-bdd.md) (pourquoi trois bases),
[cassandra.md](cassandra.md) (tables Cassandra), [redis.md](redis.md) (clés Redis et événements),
[seconde-base.md](seconde-base.md) (Redis et MongoDB). Versions : [equipe/versions.md](../equipe/versions.md).

## Règles

- **Cassandra est la seule référence.** Toute écriture métier va d'abord dans Cassandra ; Redis et MongoDB n'en gardent
  que des copies ou des états dérivés, reconstructibles.
- **Une requête Cassandra lit une seule partition**, désignée par sa clé complète. Jamais d'`ALLOW FILTERING`.
- **Une même donnée écrite dans plusieurs tables** : `BATCH` logué. Puis, si une copie en dépend, un événement dans le
  Stream `events:trips` ([redis.md](redis.md)).
- Cohérence : `LOCAL_QUORUM` pour les comptes, les trajets et les réservations ; `ONE` pour les positions
  ([architecture.md](../architecture/architecture.md)).

## Socle (v0.1)

| #   | Besoin                         | Route                | Base et structure                          | Accès                                      | Cohérence |
| --- | ------------------------------ | -------------------- | ------------------------------------------ | ------------------------------------------ | --------- |
| Q0  | État des bases                 | `GET /health`        | Cassandra, Redis, MongoDB                  | `SELECT release_version FROM system.local`, `PING`, `db.runCommand({ ping: 1 })` | `ONE`     |

## Comptes (v0.2)

| #   | Besoin                              | Route                    | Base et structure                        | Accès                                         | Cohérence            |
| --- | ----------------------------------- | ------------------------ | ---------------------------------------- | --------------------------------------------- | -------------------- |
| Q1  | Inscription, e-mail unique          | `POST /auth/register`    | Cassandra `users_by_email`, puis `users` | `INSERT … IF NOT EXISTS` sur `email`, puis `INSERT` par `user_id` | `LOCAL_SERIAL` + `LOCAL_QUORUM` |
| Q2  | Connexion par e-mail                | `POST /auth/login`       | Cassandra `users_by_email`               | Partition `email`                             | `LOCAL_QUORUM`       |
| Q3  | Profil par identifiant              | `GET /auth/me`           | Cassandra `users`                        | Partition `user_id`                           | `LOCAL_QUORUM`       |
| Q4  | Tentatives de connexion par IP et par compte | `POST /auth/login` | Redis `login:attempts:<ip>`, `login:attempts:user:<user_id>` | `INCR` + `EXPIRE … NX` sur chaque compteur | —      |
| Q5  | Jeton révoqué avant expiration      | toute route protégée     | Redis `jwt:revoked:<jti>`                | `EXISTS` ; Redis injoignable : refus 503      | —                    |
| Q5b | Renouvellement du jeton (si retenu) | à décider (AGENTS.md §7) | Redis `jwt:refresh:<jti>`                | `GETDEL`, puis `SET … EX 604800`              | —                    |

## Trajets et réservations (v0.3)

| #   | Besoin                                  | Route                          | Base et structure                                                    | Accès                                                         | Cohérence      |
| --- | --------------------------------------- | ------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------- | -------------- |
| Q6  | Publier un trajet                       | `POST /trips`                  | Cassandra `trips` + `trips_by_route_date` + `trips_by_driver`        | `BATCH` logué, puis événement `trip.created`                  | `LOCAL_QUORUM` |
| Q7  | Détail d'un trajet                      | `GET /trips/:id`               | Cassandra `trips`                                                    | Partition `trip_id`                                           | `LOCAL_QUORUM` |
| Q8  | Modifier ou supprimer un trajet         | `PUT`, `DELETE /trips/:id`     | Les trois tables de Q6                                               | Lecture Q7 (propriétaire, anciennes clés), `BATCH` logué, événement `trip.updated` ou `trip.deleted` | `LOCAL_QUORUM` |
| Q9  | Mes trajets publiés                     | `GET /users/me/trips`          | Cassandra `trips_by_driver`                                          | Partition `driver_id`, tri `departure_time DESC`, paginé      | `LOCAL_QUORUM` |
| Q10 | Recherche par départ, arrivée et date   | `GET /trips/search`            | Cassandra `trips_by_route_date` (recherche de repli)                 | Partition `(origin_city, destination_city, day)`, tri `departure_time` | `LOCAL_ONE`    |
| Q11 | Recherche multicritère                  | `GET /trips/search`            | MongoDB `trips_search`, résultat mis en cache dans Redis             | Index composé axe + date + prix ; filtres places, note, options ; cache `search:<hash>` 60 s | lecture sur le primaire |
| Q12 | Départs autour d'un point               | `GET /trips/nearby`            | MongoDB `trips_search`                                               | `$geoNear` sur l'index `2dsphere` de `origin.location`        | lecture sur le primaire |
| Q13 | Réserver une place                      | `POST /trips/:id/bookings`     | Cassandra `trips`, puis `bookings` + `bookings_by_trip` + `bookings_by_user` | `UPDATE … IF seats_left >= ?` (transaction légère), puis `BATCH` logué, événement `booking.created` | `LOCAL_SERIAL` + `LOCAL_QUORUM` |
| Q14 | Annuler une réservation                 | `DELETE /bookings/:id`         | Cassandra `bookings`, puis les tables de Q13                         | Partition `booking_id` (propriétaire, trajet), place rendue, événement `booking.cancelled` | `LOCAL_QUORUM` |
| Q15 | Mes réservations                        | `GET /users/me/bookings`       | Cassandra `bookings_by_user`                                         | Partition `user_id`, tri `created_at DESC`, paginé            | `LOCAL_QUORUM` |
| Q16 | Passagers d'un trajet                   | `GET /trips/:id/bookings`      | Cassandra `bookings_by_trip`                                         | Partition `trip_id`                                           | `LOCAL_QUORUM` |

## Évaluations et géolocalisation (v0.4)

| #   | Besoin                                       | Route                              | Base et structure                                         | Accès                                                         | Cohérence      |
| --- | -------------------------------------------- | ---------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------- | -------------- |
| Q17 | Noter un participant, une seule fois         | `POST /trips/:id/reviews`          | Cassandra `bookings_by_trip` (participation), `reviews_by_trip`, `reviews_by_user`, `user_rating` | Q16 pour la participation ; `INSERT … IF NOT EXISTS` sur `(trip_id, author_id, target_id)` ; puis avis et compteurs ; événement `review.created` | `LOCAL_SERIAL` + `LOCAL_QUORUM` |
| Q18 | Avis reçus par un utilisateur                | `GET /users/:id/reviews`           | Cassandra `reviews_by_user`                               | Partition `target_user_id`, tri `created_at DESC`, paginé     | `LOCAL_ONE`    |
| Q19 | Note moyenne                                 | `GET /users/:id/rating`            | Cassandra `user_rating` (compteurs)                       | Partition `user_id` ; moyenne = somme / nombre, à la lecture   | `LOCAL_ONE`    |
| Q20 | Enregistrer une position                     | `POST /trips/:id/positions`        | Cassandra `positions_by_trip`, puis Redis                 | `INSERT` par lot, sans lecture ; puis `HSET`, `GEOADD`, `PUBLISH` en un aller-retour ([redis.md](redis.md)) | `ONE`          |
| Q21 | Position actuelle                            | `GET /trips/:id/positions/current` | Redis `{trip:<id>}:pos`                                   | `HGETALL` ; si la clé a expiré : dernière ligne de Q22        | —              |
| Q22 | Historique des positions (rejeu)             | `GET /trips/:id/positions`         | Cassandra `positions_by_trip`                             | Partition `(trip_id, day)`, plage sur `ts` (`from`, `to`) ; une requête par jour couvert | `ONE`          |
| Q23 | Progression du trajet                        | `GET /trips/:id/progress`          | Redis `{trip:<id>}:pos`                                   | `HGET … progress`, calculée à l'écriture (Q20)                | —              |
| Q24 | Suivi en direct                              | méthode à décider (AGENTS.md §7)   | Redis, canal `trip:<id>`                                  | `SUBSCRIBE` côté API, si le suivi par flux est retenu         | —              |
| Q25 | Véhicules en circulation autour d'un point   | `GET /trips/live`                  | Redis `trips:live`                                        | `GEOSEARCH … BYRADIUS`                                        | —              |
| Q26 | Statistiques : axes demandés, prix moyen, remplissage | `GET /stats/routes` | MongoDB `trips_search`                                    | Pipeline d'agrégation (`$match` indexé, `$group`)             | secondaire possible |

## Ce que cette liste change pour les tables

À valider par les responsables de la base principale, puis à reporter dans [cassandra.md](cassandra.md) avant d'être codé :

| Table proposée     | Clé de partition | Clustering                 | Pourquoi                                                                                              |
| ------------------ | ---------------- | -------------------------- | ----------------------------------------------------------------------------------------------------- |
| `bookings`         | `booking_id`     |                            | Q14 : `DELETE /bookings/:id` ne connaît que l'identifiant ; sans cette table, il faudrait parcourir les partitions |
| `reviews_by_trip`  | `trip_id`        | `author_id`, `target_id`   | Q17 : garantir un seul avis par auteur, cible et trajet avec `IF NOT EXISTS`                          |
| `user_rating`      | `user_id`        |                            | Q19 : compteurs `rating_sum` et `rating_count`, incrémentés sans lecture préalable                    |

À noter aussi pour [cassandra.md](cassandra.md) : le keyspace donné en exemple (`'dc1': 3`) ne fonctionne pas en local. Le
datacenter s'appelle `datacenter1` et n'a qu'un nœud. Le keyspace est donc créé par le service `cassandra-init` de
`docker-compose.yml`, avec `{'datacenter1': 1}` ; les scripts `.cql` créent seulement les tables
([securite.md](securite.md), §2).

## Pour le pôle API

- Q0, Q12, Q25 et Q26 ont ajouté quatre routes au [contrat d'API](../api/api-rest.md) : `GET /health`,
  `GET /trips/nearby`, `GET /trips/live` et `GET /stats/routes`.
- Toutes ces requêtes passent par les **comptes applicatifs** de `.env`, jamais par les comptes d'administration
  ([securite.md](securite.md)).
- Q24 dépend du choix « Suivi de position » ([AGENTS.md](../../AGENTS.md) §7) : interrogation régulière (Q21 suffit) ou flux.
- Q13 suppose la transaction légère pour les places restantes, encore à trancher ([AGENTS.md](../../AGENTS.md) §7).
