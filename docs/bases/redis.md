# Redis : clés et événements

Le contrat que tous les pôles suivent pour utiliser Redis : noms des clés, structures, durées de vie et format des
événements. Tenu par l'Architecte NoSQL. **Un nom ou un format ne change pas sans prévenir l'équipe** (salon
`bdd-discussion`), dans une PR qui met ce fichier à jour.

Pourquoi Redis et ce qu'il porte : [seconde-base.md](seconde-base.md) et
[architecture/analyse-bdd.md](../architecture/analyse-bdd.md). Comptes et droits d'accès : [securite.md](securite.md).

## Règles

- **Redis ne contient rien d'unique.** Tout se reconstruit depuis Cassandra : une clé perdue n'est jamais une donnée
  perdue. Une donnée métier ne s'écrit donc jamais d'abord dans Redis.
- **Toute clé éphémère a une durée de vie** (`EX` ou `EXPIRE`) : quand la mémoire est pleine, Redis efface d'abord ces
  clés-là (`volatile-lru`, dans `docker-compose.yml`).
- **Noms** : `objet:identifiant:attribut`, en minuscules, séparés par `:`. Les accolades `{trip:<id>}` sont un *hash tag* :
  en Redis Cluster, toutes les clés d'un même trajet tombent sur le même nœud.
- **Un seul client par instance de l'API**, créé au démarrage dans `backend/config/`, plus une connexion à part pour les
  abonnements (`SUBSCRIBE` bloque la connexion qui l'appelle). Il se connecte avec `REDIS_URL`, qui porte le compte
  applicatif : les commandes `@dangerous` lui sont refusées ([securite.md](securite.md)).
- **Jamais `KEYS *`** : il parcourt tout l'espace de clés et bloque le serveur. Chaque besoin a sa structure, prévue ici.
- Aucun secret ni donnée personnelle dans un nom de clé.

## Les clés

`<id>` est un identifiant de la base principale (`trip_id`), `<ip>` l'adresse du client, `<jti>` l'identifiant du jeton.

| Clé                      | Structure        | Contenu                                              | Durée de vie                    | Écrit par                      | Lu par                       | Version |
| ------------------------ | ---------------- | ---------------------------------------------------- | ------------------------------- | ------------------------------ | ---------------------------- | ------- |
| `login:attempts:<ip>`    | `STRING` (entier)| Nombre de tentatives de connexion                    | 15 min après la première        | Connexion (`INCR`, `EXPIRE NX`)| Connexion                    | v0.2    |
| `jwt:revoked:<jti>`      | `STRING`         | `1`                                                  | Jusqu'à l'expiration du jeton   | Déconnexion, modération        | Middleware `authenticate`    | v0.2    |
| `events:trips`           | `STREAM`         | Événements métier (format plus bas)                  | Bornée : `MAXLEN ~ 100000`      | API, après l'écriture Cassandra| Consommateur `trip-indexer`  | v0.3    |
| `search:<hash>`          | `STRING` (JSON)  | Résultat d'une recherche multicritère                | 60 s                            | Recherche                      | Recherche                    | v0.3    |
| `{trip:<id>}:pos`        | `HASH`           | `lat`, `lon`, `speed`, `ts`, `progress`              | 10 min après la dernière position | Enregistrement d'une position | Position actuelle, progression | v0.4  |
| `trips:live`             | `GEO`            | Trajets en circulation, membre `trip:<id>`           | Membre retiré à la fin du trajet | Enregistrement d'une position | Carte « autour de moi »      | v0.4    |
| `trip:<id>` (canal)      | Pub/Sub          | La position, à chaque point reçu                     | —                               | Enregistrement d'une position  | Suivi en direct              | v0.4    |
| `drivers:rating`         | `ZSET`           | Conducteurs classés par note moyenne                 | Aucune (reconstruite)           | Consommateur, sur `review.created` | Classement (si retenu)   | v0.4    |

- `<hash>` : empreinte SHA-256 des critères de recherche normalisés (clés triées, valeurs vides retirées), pour que deux
  recherches identiques partagent la même entrée.
- `progress` : nombre entre `0` et `1`, calculé **une fois** à l'écriture de la position, jamais à la lecture.
- Le canal `trip:<id>` ne sert que si le suivi par flux est retenu (« Suivi de position », [AGENTS.md](../../AGENTS.md) §7) ;
  avec une interrogation régulière, l'API lit seulement `{trip:<id>}:pos`.
- `drivers:rating` est facultatif : il n'existe que si un classement des conducteurs est ajouté au contrat d'API.
- `jwt:revoked:<jti>` suppose un claim `jti` dans le jeton, absent pour l'instant de [securite/jwt.md](../securite/jwt.md)
  (`sub`, `role`, `iat`, `exp`) : **à valider avec le pôle Sécurité JWT**, avec la révocation elle-même (liée au refresh
  token, encore à décider).

## Commandes types

Une position reçue, en **un seul aller-retour** (*pipeline*), après l'écriture dans Cassandra :

```text
HSET {trip:42}:pos lat 45.8336 lon 1.2611 speed 87 ts 2026-12-18T17:42:05Z progress 0.37
EXPIRE {trip:42}:pos 600
GEOADD trips:live 1.2611 45.8336 trip:42
PUBLISH trip:42 {"lat":45.8336,"lon":1.2611,"speed":87,"ts":"2026-12-18T17:42:05Z","progress":0.37}
```

Une tentative de connexion (le compteur démarre à la première, la durée de vie n'est posée qu'une fois) :

```text
INCR login:attempts:203.0.113.7
EXPIRE login:attempts:203.0.113.7 900 NX
```

## Événements : le Stream `events:trips`

Il transporte les changements de Cassandra vers les copies (MongoDB, classement). **Un événement n'est publié qu'après la
réussite de l'écriture Cassandra** qu'il décrit.

Chaque entrée a un seul champ, `data`, qui contient un objet JSON :

```json
{
  "type": "trip.created",
  "id": "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c",
  "occurredAt": "2026-12-18T17:30:00Z",
  "payload": {}
}
```

```text
XADD events:trips MAXLEN ~ 100000 * data <objet JSON ci-dessus>
```

| `type`              | `id`             | `payload`                                                                                   |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------- |
| `trip.created`      | `trip_id`        | Le trajet tel que la recherche l'affiche : villes et coordonnées, `departureTime`, `price`, `seatsTotal`, `seatsLeft`, `status`, conducteur (`id`, `name`, `rating`, `ratingCount`), options |
| `trip.updated`      | `trip_id`        | Le trajet complet après modification (même forme)                                           |
| `trip.deleted`      | `trip_id`        | `{}`                                                                                        |
| `booking.created`   | `booking_id`     | `tripId`, `seatsLeft` (après la réservation)                                                |
| `booking.cancelled` | `booking_id`     | `tripId`, `seatsLeft` (après l'annulation)                                                  |
| `review.created`    | `review_id`      | `targetUserId`, `rating` (moyenne après l'avis), `ratingCount`                              |

- Les champs du `payload` suivent la casse du [contrat d'API](../api/api-rest.md) (camelCase, en attendant la décision sur
  la casse, [AGENTS.md](../../AGENTS.md) §7).
- Le `payload` porte l'**état après** le changement, pas la différence : rejouer un événement redonne le même résultat
  (idempotence).

**Lecture** : groupe de consommateurs `trip-indexer`, créé une fois au démarrage du consommateur.

```text
XGROUP CREATE events:trips trip-indexer $ MKSTREAM
XREADGROUP GROUP trip-indexer <nom de l'instance> COUNT 100 BLOCK 5000 STREAMS events:trips >
XACK events:trips trip-indexer <id de l'entrée>
```

Un événement n'est acquitté (`XACK`) qu'une fois la copie mise à jour. Au redémarrage, le consommateur retraite d'abord
ses entrées en attente (`XPENDING`, puis `XREADGROUP … 0`). Un événement perdu (API arrêtée entre l'écriture Cassandra et
`XADD`) se rattrape avec le script de reconstruction de MongoDB (issue #19).
