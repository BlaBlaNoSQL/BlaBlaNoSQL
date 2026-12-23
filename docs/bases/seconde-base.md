# Bases secondaires NoSQL : justification

Choix libre, justification obligatoire (2 points au barème). L'analyse complète (besoins, limites de Cassandra,
modèles, flux, optimisations) est dans [architecture/analyse-bdd.md](../architecture/analyse-bdd.md).
Responsables : Responsable base secondaire et Architecte NoSQL.

## Candidats

| Candidat | Usage envisagé |
|---|---|
| Redis | Suivi temps réel (position courante, expiration, pub/sub) |
| MongoDB | Profils utilisateurs, recherche multicritère |
| Neo4j | Relations conducteurs / passagers, recommandations |

## Grille de justification

Notes de 1 à 5 : adéquation au besoin que la base porterait dans BlaBlaNoSQL.

| Critère | Redis | MongoDB | Neo4j | Justification / mesures |
|---|:-:|:-:|:-:|---|
| Volumétrie | 4 | 4 | 3 | Redis : état courant (11 à 43 Mo pour 2 000 trajets en direct, plafond 256 Mo, `noeviction`) ; MongoDB tient le disque ; Neo4j suit la croissance des relations |
| Performance (latence, débit) | 5 | 4 | 3 | Mesuré : écriture d'une position (Redis, script Lua) à 10 000/s, p95 de 1 à 4 ms, soit 25 fois la cible ([charge-positions.md](charge-positions.md)) ; recherche Q11 par le cache p95 1 ms, par MongoDB 5 ms ([charge-utilisateurs.md](charge-utilisateurs.md)) ; index B-Tree ; graphe rapide en lecture, pas en écriture massive |
| Temps réel | 5 | 3 | 1 | Pub/Sub, Streams, TTL livrés (diffusion p95 de 1 à 4 ms vers 8 000 suiveurs, aucun message perdu) ; `GEO` écrit, lecture prévue ; *change streams* ; rien |
| Modèle de données | 4 | 4 | 3 | `HASH`, `GEO`, `ZSET` et Pub/Sub dans un seul script `EVAL` ; documents pour la recherche (`$geoNear`, index composé) ; graphe pour une fonction non demandée |
| Cohérence | 4 | 4 | 4 | Positions tolérantes à un léger retard ; copie MongoDB à terme, ordonnée par `version` ; les places restent réservées dans Cassandra (300 demandes pour 5 places : aucune surréservation) ; ACID |
| Disponibilité | 4 | 4 | 2 | Sentinel / Cluster et replica set : cible de production, **non déployée** (un nœud par base en local, point « Périmètre du cluster » d'AGENTS.md §7) ; un seul nœud en édition Community |
| Complexité des requêtes | 3 | 5 | 5 | Accès par clé (`GEOSEARCH` prévu) ; `$geoNear` et filtres livrés, agrégation des axes (Q26) prévue ; traversées |
| **Total** | **29** | **28** | **21** | |

Rappel CAP :

| Base | Position | Comportement lors d'une partition réseau |
|---|---|---|
| Redis | AP | Réplication asynchrone : le service continue, quelques écritures peuvent être perdues lors d'une bascule |
| MongoDB | CP | Un seul primaire : sans majorité, plus d'écriture jusqu'à l'élection d'un nouveau primaire |
| Neo4j | CP | Transactions ACID ; en cluster (Enterprise), écritures refusées sans majorité |

## Décision

Validée par l'enseignant le 27/11/2026.

- **Bases retenues : Redis et MongoDB**, en plus de Cassandra. Neo4j est écarté : aucune fonctionnalité demandée ne
  repose sur des relations entre utilisateurs.
- **Données qu'elles portent** (livré le 09/12/2026, sinon « prévu ») :
  - Redis : position courante des trajets, diffusion en direct, tentatives de connexion, jetons de session et jetons
    révoqués, cache des recherches (60 s), Stream d'événements. Prévus : véhicules en circulation en `GEO` (écrit,
    jamais lu), classement des conducteurs.
  - MongoDB : copie des trajets dédiée à la recherche multicritère et géographique (`trips_search`, alimentée par le
    consommateur `trip-indexer` et la reconstruction). Prévues : les statistiques (Q26).
- **Pourquoi Cassandra ne suffit pas :**
  - Temps réel : Cassandra ne prévient pas le front d'un changement ; le suivi en direct imposerait des milliers de
    lectures par seconde en boucle. Redis les remplace par une diffusion (Pub/Sub + Server-Sent Events, livrée : `GET
    /trips/:id/positions/stream`).
  - Recherche : Cassandra ne filtre que sur sa clé primaire ; les filtres prix, places, note, rayon autour d'un point
    exigeraient `ALLOW FILTERING` ou une table par combinaison. MongoDB les sert avec des index composés et `2dsphere`.
    Le service existe, mais **aucune route ne l'appelle encore** : `GET /trips/search` ne lit aujourd'hui que Cassandra
    (Q10) et `GET /trips/nearby` n'existe pas.
- **Risques et limites :**
  - Trois bases à installer, alimenter et documenter en 16 h : ordre de livraison Cassandra, puis Redis, puis MongoDB ;
    MongoDB peut être retiré sans casser l'application (vrai
    aujourd'hui : l'API ne le lit pas).
  - Redis est limité par la RAM : il ne stocke jamais l'historique.
  - MongoDB est en retard de quelques millisecondes à quelques secondes sur Cassandra (cohérence à terme) : les places
    sont toujours revérifiées dans Cassandra au moment de réserver. Retard non borné pour un trajet **publié par
    l'API** : sa création ne publie pas encore d'événement, il n'arrive dans MongoDB qu'à sa première modification ou
    par `reindex:mongo`.
- **Requêtes complexes illustrant le choix :**
  - Redis : lecture des Streams en groupe de consommateurs (livré) ; `GEOSEARCH` des véhicules dans un rayon et
    classement des conducteurs par `ZSET` (prévus).
  - MongoDB : recherche `$geoNear` + filtres prix, places, note, options, tri par heure (livré, service seul) ;
    agrégation des axes les plus demandés : nombre de trajets, prix moyen, taux de remplissage (prévue).

## Synchronisation avec Cassandra

- **Cassandra est la seule référence.** Aucune donnée métier n'est écrite d'abord dans Redis ou MongoDB. Seules
  exceptions, les clés de sécurité `jwt:*`, qui n'existent que dans Redis ([redis.md](redis.md)).
- **Positions :** l'API lit la progression précédente dans Redis, écrit dans Cassandra (`ONE`), puis met à jour Redis
  par un script Lua (`EVAL`), en un aller-retour. Redis coupé : **503 avant même l'écriture Cassandra**, aucun point
  n'est gardé pendant la coupure.
- **Réservations :** après l'écriture Cassandra, l'API publie `booking.created` ou `booking.cancelled` dans le Stream
  Redis `events:trips`. Un consommateur met à jour MongoDB (`seats_left`) de façon idempotente, ordonnée par `version`.
  La modification et la suppression d'un trajet (`trip.updated`, `trip.deleted`) et les avis (`review.created`) sont
  publiés de même ; `trip.created` est défini mais **pas encore publié**.
- **Si Redis est coupé :** chaque fonction est fermée (503) ou ouverte, tableau complet dans
  [redis.md](redis.md#si-redis-est-en-panne). En bref : connexion, session, jetons, positions et flux de suivi refusent
  ; le cache de recherche et la publication d'événements continuent sans Redis (événement perdu, journalisé). Il n'y a
  **pas de mode dégradé** pour le suivi : la position actuelle ne se lit pas dans Cassandra (prévu).
- **Si MongoDB est coupé :** l'API n'est pas touchée, elle ne le lit pas. Le consommateur n'acquitte rien et réessaie
  toutes les 5 s. La recherche (service seul) répond 503 sans MongoDB. `GET /trips/search` sert Cassandra seul, ce qui
  est un choix d'état actuel et non un repli codé.
- **Reconstruction :** `scripts/reindex-mongo.js` (`npm run reindex:mongo -- --yes`, lancé à la main, consommateur
  arrêté) reconstruit MongoDB depuis Cassandra, avec `version`. Rien ne reconstruit Redis : les clés `jwt:*` perdues le
  restent.
