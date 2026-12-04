# Redis : clés et événements

Le contrat que tous les pôles suivent pour utiliser Redis : noms des clés, structures, durées de vie et format des
événements. Tenu par l'Architecte NoSQL. **Un nom ou un format ne change pas sans prévenir l'équipe** (salon
`bdd-discussion`), dans une PR qui met ce fichier à jour.

Pourquoi Redis et ce qu'il porte : [seconde-base.md](seconde-base.md) et
[architecture/analyse-bdd.md](../architecture/analyse-bdd.md). Les requêtes qui utilisent ces clés : [requetes.md](requetes.md). Comptes et droits d'accès :
[securite.md](securite.md).

## Règles

- **Redis ne contient aucune donnée métier unique.** Tout se reconstruit depuis Cassandra : une donnée métier ne s'écrit
  jamais d'abord dans Redis. Seules exceptions, les clés de sécurité `jwt:*` : les perdre déconnecte tout le monde
  (`jwt:refresh`) ou rend valides, jusqu'à leur expiration, des jetons révoqués (`jwt:revoked`).
- **Toute clé éphémère a une durée de vie** (`EX` ou `EXPIRE`), et c'est elle seule qui libère la mémoire : Redis
  n'efface jamais une clé pour faire de la place (`noeviction`, dans `docker-compose.yml`), sinon une révocation de jeton
  pourrait disparaître. Mémoire pleine : les écritures échouent avec une erreur, à traiter comme une panne de Redis.
- **Noms** : `objet:identifiant:attribut`, en minuscules, séparés par `:`. Les accolades `{trip:<id>}` sont un *hash tag* :
  en Redis Cluster, toutes les clés d'un même trajet tombent sur le même nœud. Les ensembles partagés (`trips:live`,
  `trips:live:seen`) sont sur un autre nœud : les scripts qui les touchent avec `{trip:<id>}:pos` supposent un seul
  Redis, comme aujourd'hui. Passer en Cluster demanderait d'envoyer ces commandes séparément.
- **Un seul client par instance de l'API**, créé au démarrage dans `backend/config/`, plus une connexion à part pour les
  abonnements (`SUBSCRIBE` bloque la connexion qui l'appelle). Il se connecte avec `REDIS_URL`, qui porte le compte
  applicatif : les commandes `@dangerous` lui sont refusées ([securite.md](securite.md)).
- **Jamais `KEYS *`** : il parcourt tout l'espace de clés et bloque le serveur. Chaque besoin a sa structure, prévue ici.
- Aucun secret ni donnée personnelle dans un nom de clé.

## Les clés

`<id>` est un identifiant de la base principale (`trip_id`), `<email_hmac>` l'empreinte de l'e-mail saisi (règle plus bas),
`<ip>` l'adresse du client, `<jti>` l'identifiant du jeton.

| Clé                      | Structure        | Contenu                                              | Durée de vie                    | Écrit par                      | Lu par                       | Version |
| ------------------------ | ---------------- | ---------------------------------------------------- | ------------------------------- | ------------------------------ | ---------------------------- | ------- |
| `login:attempts:<ip>`    | `STRING` (entier)| Nombre de tentatives de connexion                    | 15 min après la première        | Connexion (`INCR`, `EXPIRE NX`)| Connexion                    | v0.2    |
| `login:attempts:email:<email_hmac>` | `STRING` (entier)| Tentatives sur un même e-mail, toutes IP confondues | 15 min après la première | Connexion (`INCR`, `EXPIRE NX`)| Connexion         | v0.2    |
| `jwt:revoked:<jti>`      | `STRING`         | `1`                                                  | Jusqu'à l'expiration du jeton   | Déconnexion, modération        | Middleware `authenticate`    | v0.2    |
| `jwt:refresh:<jti>`      | `STRING`         | `user_id` du propriétaire                            | 7 jours                         | Connexion, renouvellement      | Renouvellement, déconnexion  | v0.2 (si retenu) |
| `events:trips`           | `STREAM`         | Événements métier (format plus bas)                  | Bornée : `MAXLEN ~ 100000`      | API, après l'écriture Cassandra| Consommateur `trip-indexer`  | v0.3    |
| `search:<hash>`          | `STRING` (JSON)  | Résultat d'une recherche multicritère                | 60 s                            | Recherche                      | Recherche                    | v0.3    |
| `{trip:<id>}:pos`        | `HASH`           | `lat`, `lon`, `speed`, `ts`, `progress`              | 10 min après la dernière position | Enregistrement d'une position | Position actuelle, progression | v0.4  |
| `trips:live`             | `GEO`            | Trajets en circulation, membre `trip:<id>`           | Membre retiré à la fin du trajet, ou 10 min sans position (`trips:live:seen`) | Enregistrement d'une position | Carte « autour de moi »      | v0.4    |
| `trips:live:seen`        | `ZSET`           | Mêmes membres que `trips:live`, score : date de la dernière position (ms) | Comme `trips:live` | Enregistrement d'une position | Purge des trajets muets | v0.4 |
| `trip:<id>` (canal)      | Pub/Sub          | La position, à chaque point reçu                     | —                               | Enregistrement d'une position  | Suivi en direct              | v0.4    |
| `drivers:rating`         | `ZSET`           | Conducteurs classés par note moyenne                 | Aucune (reconstruite)           | Consommateur, sur `review.created` | Classement (si retenu)   | v0.4    |

- `login:attempts:<ip>` seul ne suffit pas : derrière un proxy, tous les clients partagent une IP, et une attaque répartie
  sur plusieurs IP n'est jamais comptée. D'où un second compteur, par e-mail saisi.
- `<email_hmac>` : HMAC-SHA256 de l'e-mail normalisé (minuscules, espaces retirés), avec un secret serveur à ajouter à
  `.env.example` quand la connexion sera codée. L'e-mail n'apparaît donc jamais dans un nom de clé, et une empreinte ne
  se retrouve pas en essayant des e-mails connus sans le secret.
- Ce compteur est incrémenté **que l'e-mail corresponde à un compte ou non**, avant la lecture Q2 de
  [requetes.md](requetes.md). Sinon, seuls les e-mails inscrits finiraient bloqués (429) et un attaquant saurait lesquels
  existent. Pour la même raison, e-mail inconnu et mauvais mot de passe donnent la même réponse 401.
- Pour que `<ip>` soit la vraie adresse du client, Express doit avoir `trust proxy` réglé sur le proxy de déploiement.
- `jwt:refresh:<jti>` n'existe que si le refresh token est retenu (« Stockage du jeton, refresh token »,
  [AGENTS.md](../../AGENTS.md) §7). Rotation à chaque usage : le renouvellement supprime l'ancienne clé (`GETDEL`) et en
  crée une nouvelle ; une clé absente veut dire jeton inconnu, expiré ou déjà utilisé : réponse 401. Un jeton déjà
  utilisé qui revient signale un vol possible : l'usage recommandé est de révoquer alors tous les refresh tokens de
  l'utilisateur, ce qui suppose de pouvoir les retrouver par `user_id`. À décider avec le refresh token.
- `<hash>` : empreinte SHA-256 des critères de recherche normalisés (clés triées, valeurs vides retirées), pour que deux
  recherches identiques partagent la même entrée.
- `progress` : nombre entre `0` et `1`, calculé **une fois** à l'écriture de la position, jamais à la lecture. C'est la
  distance parcourue **le long de l'itinéraire** (`trip_routes`, Q27 de [requetes.md](requetes.md)) divisée par sa
  longueur. La recherche part de la progression précédente : un itinéraire qui repasse au même endroit (aller-retour,
  croisement) ne fait ni reculer ni sauter la progression, et un écart sur le côté de la route non plus.
- Le canal `trip:<id>` ne sert que si le suivi par flux est retenu (« Suivi de position », [AGENTS.md](../../AGENTS.md) §7) ;
  avec une interrogation régulière, l'API lit seulement `{trip:<id>}:pos`.
- `drivers:rating` est facultatif : il n'existe que si un classement des conducteurs est ajouté au contrat d'API.
- `jwt:revoked:<jti>` suppose un claim `jti` dans le jeton, absent pour l'instant de [securite/jwt.md](../securite/jwt.md)
  (`sub`, `role`, `iat`, `exp`) : **à valider avec le pôle Sécurité JWT**, avec la révocation elle-même (liée au refresh
  token, encore à décider).

## Utiliser le client dans l'API

Les deux connexions viennent de `backend/config/redis.js`. Aucune n'est ouverte par requête.

- **`redisClient`** : toutes les commandes. Il est créé par `connectRedis()` au démarrage. Un model l'importe et le lit
  au moment de la requête, jamais à l'import du fichier (il vaut `undefined` avant la connexion).
- **`getRedisSubscriber()`** : la connexion réservée aux abonnements, ouverte au premier appel puis réutilisée. Une
  connexion abonnée n'accepte plus d'autre commande : ne jamais appeler `subscribe` sur `redisClient`.

```js
import { getRedisSubscriber, redisClient } from "../config/redis.js";

// Command: the main client, read at query time
await redisClient.set(`search:${hash}`, JSON.stringify(results), { EX: 60 });

// Pub/Sub: publish on the main client, subscribe on the dedicated connection
await redisClient.publish(`trip:${tripId}`, JSON.stringify(position));
const subscriber = await getRedisSubscriber();
const onPosition = (message) => send(JSON.parse(message));
await subscriber.subscribe(`trip:${tripId}`, onPosition);
// When the client leaves (SSE closed): unsubscribe this listener only
await subscriber.unsubscribe(`trip:${tripId}`, onPosition);
```

- Une erreur de connexion est journalisée avec son seul message, jamais `REDIS_URL` qui contient le mot de passe.
- Dans les tests, aucun vrai Redis : `getRedisSubscriber(client)` accepte un faux client
  (`backend/tests/config/redis.test.js`).

## Commandes types

Une position reçue, après l'écriture dans Cassandra : **un seul aller-retour**, un script Lua (`EVAL`) appliqué d'un
bloc. Il ne fait rien si `trips:live:seen` a déjà une position plus récente ou de la même seconde pour ce trajet : deux
lots traités en parallèle, ou un lot rejoué, ne remettent jamais un point plus ancien. Sinon :

```text
HSET {trip:42}:pos lat 45.8336 lon 1.2611 speed 87 ts 2026-12-18T17:42:05Z progress 0.37
EXPIRE {trip:42}:pos 600
GEOADD trips:live 1.2611 45.8336 trip:42
ZADD trips:live:seen 1797615725000 trip:42
PUBLISH trip:42 {"lat":45.8336,"lon":1.2611,"speed":87,"ts":"2026-12-18T17:42:05Z","progress":0.37}
```

Un trajet qui n'envoie plus rien (simulateur arrêté, conducteur sans réseau) : chaque minute, l'API retire de
`trips:live` et de `trips:live:seen` les membres dont la dernière position date de plus de 10 minutes
(`ZRANGE trips:live:seen -inf <maintenant − 600 s> BYSCORE`, puis `ZREM` dans les deux, dans un même script).

Une tentative de connexion (le compteur démarre à la première, la durée de vie n'est posée qu'une fois), par IP puis par
e-mail saisi :

```text
INCR login:attempts:203.0.113.7
EXPIRE login:attempts:203.0.113.7 900 NX
INCR login:attempts:email:9f2c4e7a1b6d8e0f3a5c7b9d1e2f4a6c8b0d2e4f6a8c0e2a4b6d8f0a2c4e6b8d
EXPIRE login:attempts:email:9f2c4e7a1b6d8e0f3a5c7b9d1e2f4a6c8b0d2e4f6a8c0e2a4b6d8f0a2c4e6b8d 900 NX
```

Un renouvellement de jeton (l'ancien refresh token ne sert qu'une fois) :

```text
GETDEL jwt:refresh:<ancien jti>
SET jwt:refresh:<nouveau jti> <user_id> EX 604800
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
