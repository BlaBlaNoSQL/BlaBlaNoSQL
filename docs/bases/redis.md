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
| `jwt:revoked:<jti>`      | `STRING`         | `1`                                                  | Jusqu'à l'expiration du jeton   | Déconnexion (modération : prévu) | Middleware `authenticate`    | v0.2    |
| `jwt:revoked-before:<user_id>` | `STRING` | Date de la révocation (secondes Unix) : tout jeton émis avant ou à cette seconde est refusé | 7 jours (celle du refresh) | Refresh réutilisé (compte supprimé ou banni : prévu) | `authenticate`, renouvellement | v0.2 |
| `jwt:refresh:<jti>`      | `STRING` (JSON)  | `user_id`, `role`, `issued_at`                       | 7 jours                         | Connexion, renouvellement      | Renouvellement, déconnexion  | v0.2    |
| `jwt:refresh-used:<jti>` | `STRING` (JSON)  | `user_id`, `used_at` d'un refresh déjà utilisé       | Jusqu'à l'expiration de ce refresh | Renouvellement              | Renouvellement (détection de vol) | v0.2 |
| `events:trips`           | `STREAM`         | Événements métier (format plus bas)                  | Bornée : `MAXLEN ~ 100000`      | API, après l'écriture Cassandra| Consommateur `trip-indexer`  | v0.3    |
| `search:<hash>`          | `STRING` (JSON)  | Résultat d'une recherche multicritère                | 60 s                            | Recherche                      | Recherche                    | v0.3    |
| `{trip:<id>}:pos`        | `HASH`           | `lat`, `lon`, `speed`, `ts`, `progress`              | 10 min après la dernière position | Enregistrement d'une position | Position actuelle, progression | v0.4  |
| `trips:live`             | `GEO`            | Trajets en circulation, membre `trip:<id>`           | Membre retiré à la fin du trajet, ou 10 min sans position (`trips:live:seen`) : **prévu, rien ne le retire aujourd'hui** | Enregistrement d'une position | Carte « autour de moi » (prévue, aucune lecture) | v0.4    |
| `trips:live:seen`        | `ZSET`           | Mêmes membres que `trips:live`, score : date de la dernière position (ms) | Comme `trips:live` | Enregistrement d'une position | Purge des trajets muets (prévue) | v0.4 |
| `trip:<id>` (canal)      | Pub/Sub          | La position, à chaque point reçu                     | —                               | Enregistrement d'une position  | Suivi en direct              | v0.4    |
| `drivers:rating`         | `ZSET`           | Conducteurs classés par note moyenne                 | Aucune (reconstruite)           | Consommateur, sur `review.created` (**non livré**) | Classement (si retenu)   | v0.4    |

- `login:attempts:<ip>` seul ne suffit pas : derrière un proxy, tous les clients partagent une IP, et une attaque répartie
  sur plusieurs IP n'est jamais comptée. D'où un second compteur, par e-mail saisi.
- `<email_hmac>` : HMAC-SHA256 de l'e-mail normalisé (minuscules, espaces retirés), avec le secret serveur
  `LOGIN_EMAIL_HMAC_SECRET` (`.env.example`). L'e-mail n'apparaît donc jamais dans un nom de clé, et une empreinte ne
  se retrouve pas en essayant des e-mails connus sans le secret.
- Les deux compteurs montent à **chaque tentative, réussie ou non**, et la connexion est refusée (429) dès que l'un
  dépasse 10 (la 11e tentative). Après un mot de passe valide, seul le compteur de l'e-mail est remis à zéro (`DEL`),
  pour qu'un compte légitime ne reste pas bloqué : celui de l'IP continue. ([securite/jwt.md](../securite/jwt.md) parle
  de connexions « ratées » : à aligner par le pôle API, le code compte tout.)
- Ce compteur est incrémenté **que l'e-mail corresponde à un compte ou non**, avant la lecture Q2 de
  [requetes.md](requetes.md). Sinon, seuls les e-mails inscrits finiraient bloqués (429) et un attaquant saurait lesquels
  existent. Pour la même raison, e-mail inconnu et mauvais mot de passe donnent la même réponse 401.
- Pour que `<ip>` soit la vraie adresse du client, Express doit avoir `trust proxy` réglé sur le proxy de déploiement.
- `jwt:refresh:<jti>` : rotation à chaque usage. Le renouvellement supprime l'ancienne clé (`GETDEL`), en crée une
  nouvelle et garde l'ancien `jti` dans `jwt:refresh-used:<jti>`. Un `jti` de `jwt:refresh-used` qui revient plus de
  10 secondes après `used_at` est un vol : on écrit `jwt:revoked-before:<user_id>`. Détail et cas limites :
  [securite/jwt.md](../securite/jwt.md).
- `jwt:revoked-before:<user_id>` révoque d'un coup tous les jetons d'un utilisateur : les autres clés sont rangées par
  `jti`, on ne saurait pas les retrouver par `user_id`. Elle dure 7 jours, la vie d'un refresh token : au-delà, tout
  jeton émis avant la révocation a expiré de lui-même.
- `<hash>` : empreinte SHA-256 des critères de recherche normalisés (clés triées, valeurs vides retirées), pour que deux
  recherches identiques partagent la même entrée. Les villes y entrent telles qu'envoyées à MongoDB, sans espaces
  autour et en minuscules (« Limoges » et « limoges » partagent l'entrée), la limite une fois bornée. Jamais par
  `cityKey`, qui retire les lettres non latines : « Paris Αθήνα » partagerait l'entrée de « Paris » sans donner les
  mêmes trajets. Code : `backend/models/searchCache.model.js`, utilisé par
  la recherche Q11 ([mongodb.md](mongodb.md#la-recherche-q11-q12)). Pas d'invalidation à l'écriture d'un trajet : une
  réponse a au plus 60 s de retard. Redis en panne : la recherche se fait sans cache, jamais refusée pour lui.
- `progress` : nombre entre `0` et `1`, calculé **une fois** à l'écriture de la position, jamais à la lecture. C'est la
  distance parcourue **le long de l'itinéraire** divisée par sa longueur. **Aujourd'hui l'itinéraire est la ligne
  droite** départ-arrivée (`position.service.js`, raccourci assumé) : la table `trip_routes` (Q27 de
  [requetes.md](requetes.md)) n'existe pas encore. La recherche part de la progression précédente : un itinéraire qui
  repasse au même endroit (aller-retour, croisement) ne fait ni reculer ni sauter la progression, et un écart sur le
  côté de la route non plus.
- Le canal `trip:<id>` sert au flux `GET /trips/:id/positions/stream`, codé et monté. Le choix entre flux et
  interrogation régulière reste inscrit à « Suivi de position » ([AGENTS.md](../../AGENTS.md) §7) : l'équipe doit le
  trancher ; avec une interrogation, l'API lirait seulement `{trip:<id>}:pos`.
- `drivers:rating` est facultatif et **non livré** : aucun code ne l'écrit ni ne le lit ; il n'existera que si un
  classement des conducteurs est ajouté au contrat d'API.
- `jwt:revoked:<jti>` utilise le claim `jti` du jeton d'accès. Sa durée de vie s'arrête à l'expiration du jeton
  (`SET … EXAT <exp>`) : au-delà, le jeton est refusé de toute façon.
- Redis ne répond pas : voir « Si Redis est en panne » plus bas.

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

- Pour le canal d'un trajet, passer par `positionModel.subscribe(tripId, listener)`, qui fait ces deux appels et
  renvoie la fonction de désabonnement. Le flux `GET /trips/:id/positions/stream` s'en sert
  (`backend/controllers/positionStream.controller.js`). Plusieurs personnes qui suivent le même trajet partagent un seul
  `SUBSCRIBE` : node-redis ajoute les écouteurs suivants sans renvoyer la commande, et n'envoie `UNSUBSCRIBE` qu'au
  départ du dernier.
- Une erreur de connexion est journalisée avec son seul message, jamais `REDIS_URL` qui contient le mot de passe.
- Dans les tests, aucun vrai Redis : `getRedisSubscriber(client)` accepte un faux client
  (`backend/tests/config/redis.test.js`).

## Commandes types

Une position reçue, après l'écriture dans Cassandra : **un seul aller-retour**, un script Lua (`EVAL`) appliqué d'un
bloc. Il ne fait rien si `trips:live:seen` a déjà une position plus récente ou de la même milliseconde pour ce trajet :
deux lots traités en parallèle, ou un lot rejoué, ne remettent jamais un point plus ancien. Sinon :

```text
HSET {trip:42}:pos lat 45.8336 lon 1.2611 speed 87 ts 2026-12-18T17:42:05Z progress 0.37
EXPIRE {trip:42}:pos 600
GEOADD trips:live 1.2611 45.8336 trip:42
ZADD trips:live:seen 1797615725000 trip:42
PUBLISH trip:42 {"lat":45.8336,"lon":1.2611,"speed":87,"ts":"2026-12-18T17:42:05Z","progress":0.37}
```

Un trajet qui n'envoie plus rien (simulateur arrêté, conducteur sans réseau) : **prévu**, l'API retirerait chaque minute
de `trips:live` et de `trips:live:seen` les membres dont la dernière position date de plus de 10 minutes
(`ZRANGE trips:live:seen -inf <maintenant − 600 s> BYSCORE`, puis `ZREM` dans les deux, dans un même script).
`positionModel.purgeStale()` et `removeFromLive()` existent mais **aucun code ne les appelle** : tant que le pôle API ne
les branche pas, ces deux clés ne se vident pas (elles n'ont pas de durée de vie, contrairement à la règle du haut).

Une tentative de connexion (le compteur démarre à la première, la durée de vie n'est posée qu'une fois), par IP puis par
e-mail saisi :

```text
INCR login:attempts:203.0.113.7
EXPIRE login:attempts:203.0.113.7 900 NX
INCR login:attempts:email:9f2c4e7a1b6d8e0f3a5c7b9d1e2f4a6c8b0d2e4f6a8c0e2a4b6d8f0a2c4e6b8d
EXPIRE login:attempts:email:9f2c4e7a1b6d8e0f3a5c7b9d1e2f4a6c8b0d2e4f6a8c0e2a4b6d8f0a2c4e6b8d 900 NX
```

Un renouvellement de jeton (l'ancien refresh token ne sert qu'une fois, son `jti` est gardé jusqu'à son expiration) :

```text
GETDEL jwt:refresh:<ancien jti>
SET jwt:refresh:<nouveau jti> {"user_id":"…","role":"passager","issued_at":1796492400} EX 604800
SET jwt:refresh-used:<ancien jti> {"user_id":"…","used_at":1796492400} EXAT <expiration de l'ancien refresh>
```

Une déconnexion, puis une révocation de tous les jetons d'un utilisateur :

```text
SET jwt:revoked:<jti> 1 EXAT <exp du jeton d'accès>
SET jwt:revoked-before:<user_id> 1796492400 EX 604800
```

La vérification d'`authenticate`, en un seul aller-retour :

```text
MGET jwt:revoked:<jti> jwt:revoked-before:<user_id>
```

## Événements : le Stream `events:trips`

Il transporte les changements de Cassandra vers les copies (MongoDB, classement). **Un événement n'est publié qu'après la
réussite de l'écriture Cassandra** qu'il décrit.

Chaque entrée a un seul champ, `data`, qui contient un objet JSON :

```json
{
  "type": "trip.created",
  "id": "8f1c2b4e-0d6a-4c1e-9b7a-2f3d4e5a6b7c",
  "occurredAt": "2026-12-18T17:30:00.000Z",
  "payload": {}
}
```

```text
XADD events:trips MAXLEN ~ 100000 * data <objet JSON ci-dessus>
```

| `type`              | `id`             | `payload`                                                                                   |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------- |
| `trip.created`      | `trip_id`        | Le trajet tel que la recherche l'affiche : `version`, `origin` et `destination` (ville et coordonnées), `departureTime`, `price`, `seatsTotal`, `seatsLeft`, `status`, `driver` (`id`, `name`, `rating`, `ratingCount`), options |
| `trip.updated`      | `trip_id`        | Le trajet complet après modification (même forme)                                           |
| `trip.deleted`      | `trip_id`        | `version`                                                                                   |
| `booking.created`   | `booking_id`     | `tripId`, `seatsLeft` et `version` du trajet (après la réservation)                         |
| `booking.cancelled` | `booking_id`     | `tripId`, `seatsLeft` et `version` du trajet (après l'annulation)                           |
| `review.created`    | `review_id`      | `targetUserId`, `rating` (moyenne après l'avis), `ratingCount`                              |

- Les champs du `payload` suivent la casse du [contrat d'API](../api/api-rest.md) (camelCase, en attendant la décision sur
  la casse, [AGENTS.md](../../AGENTS.md) §7).
- Le `payload` porte l'**état après** le changement, pas la différence : rejouer un événement redonne le même résultat
  (idempotence).
- **Champs requis**, vérifiés avant l'envoi : `trip.created` et `trip.updated` : `version`, `origin`, `destination`,
  `departureTime`, `price`, `seatsTotal`, `seatsLeft`, `status`, `driver` (ceux qu'exige le validateur de `trips_search`,
  [mongodb.md](mongodb.md)) ; `trip.deleted` : `version` ; `booking.created` et `booking.cancelled` : `tripId`,
  `seatsLeft`, `version` ; `review.created` : `targetUserId`, `rating`, `ratingCount`. Seule l'absence est refusée.
- **Ordre : la `version` du trajet.** `trips` a une colonne `version` (entier, 1 à la création), augmentée de 1 par
  **la même transaction légère** que celle qui change `seats_left`, le statut ou le trajet (`IF version = ?`) :
  Cassandra ordonne donc les versions d'un trajet comme ses écritures (Q6, Q8, Q13, Q14 dans [requetes.md](requetes.md)
  et [cassandra.md](cassandra.md)). Le consommateur **ignore un événement dont la `version` est strictement inférieure**
  à celle déjà appliquée à la copie, en retard ou arrivé dans le désordre, et **applique une version égale** : un
  événement de version `v` décrit l'état après l'écriture `v`, et deux événements peuvent la porter (l'écriture et une
  étape qui relit `v`) ; ignorer l'égalité perdrait le second. Une étape qui n'écrit pas `trips` publie la version
  relue, ou rien si le trajet n'existe plus ([requetes.md](requetes.md), « Événements quand aucune version n'est
  écrite »). La compensation de Q13 publie un `booking.cancelled` pour une réservation qui n'a jamais eu de
  `booking.created` : un consommateur autre que `trip-indexer` (notifications, par exemple) ne doit pas y voir une
  annulation par le passager. La copie `trips_search` garde la `version` de chaque trajet et l'applique ainsi
  ([mongodb.md](mongodb.md), « Le consommateur trip-indexer »). La reconstruction (issue #19) recopie `version`
  depuis `trips`, sinon le premier événement suivant n'aurait rien à quoi se comparer.
- **Ordre des avis** : `review.created` n'a pas de `version`. `ratingCount` ne fait qu'augmenter (un avis n'est jamais
  supprimé) et sert de repère : le consommateur ignore un `review.created` dont le `ratingCount` est inférieur ou égal à
  celui déjà appliqué pour ce conducteur. Cela suppose que la moyenne et le nombre d'avis soient écrits ensemble.
- **Suppression** : un `trip.updated` en retard ne doit pas recréer un trajet supprimé, donc la `version` du trajet
  supprimé reste connue du consommateur : sa copie est **gardée** dans `trips_search`, avec `status: "deleted"` et la
  version de la suppression, et les recherches excluent ce statut. La reconstruction la retire, le trajet n'étant plus
  dans `trips`. Décidé le 09/12/2026 par le Responsable base secondaire (issue #18, [mongodb.md](mongodb.md)).
- **`occurredAt`** est l'instant de l'écriture (`Date` ou ISO 8601 complet avec fuseau, envoyé avec millisecondes). Il
  est **informatif** : il ne sert pas à ordonner, car l'horloge de l'API ne suit pas l'ordre des transactions légères.

**Publication** : une écriture Cassandra sur un trajet, une réservation ou un avis passe par
`writeThenPublish(type, write, toEvent)` (`backend/utils/writeThenPublish.js`), qui publie avec `tripEventModel`
(`backend/models/tripEvent.model.js`) seulement après la réussite de l'écriture.

**État de la livraison** : sont publiés `booking.created` et `booking.cancelled` (`booking.service.js`), `trip.updated` et
`trip.deleted` (`trip.service.js`, Q8) et `review.created` (`review.service.js`). Seul `trip.created` est encore
**prévu** : `POST /trips` n'appelle pas `writeThenPublish`, un trajet publié par l'API n'arrive donc dans `trips_search`
qu'à sa première modification (`trip.updated` porte le trajet entier) ou après une reconstruction. Le consommateur accepte
les six types.

- **`driver` de `trip.updated`** : prénom (`users`) et note de conducteur (`user_rating`, arrondie à 2 décimales), lus
  avant l'écriture, comme dans `scripts/lib/mongoReindexer.js`. Conducteur sans prénom : pas d'événement, c'est
  journalisé (la reconstruction refuse aussi ce trajet).
- **Erreur de programmation** : un `type` hors de ce tableau est refusé **avant l'écriture**. Ce qui dépend du résultat de
  l'écriture (`toEvent` qui lève, `id` qui n'est pas un UUID, champ requis manquant, `version` qui n'est pas un entier
  ≥ 1, `occurredAt` invalide, type différent de celui annoncé) est vérifié avant l'envoi : l'erreur remonte et donne une
  500 journalisée, **alors que l'écriture est faite** : un client qui réessaie tombe sur le contrôle de l'écriture
  elle-même (par exemple `ALREADY_BOOKED` pour une réservation). Choix assumé : ce cas est un bug, à attraper par le test
  de chaque écriture, alors qu'une panne Redis est un incident normal.
- **Redis en panne ou trop lent** : l'envoi est refusé tout de suite si le client n'est pas prêt (pas de file d'attente
  qui grossit pendant une coupure), et borné à 500 ms (constante `REDIS_TIMEOUT_MS`, comme `withRedis`, et non une
  variable d'environnement). Au-delà, ou sur une erreur Redis, la requête reste un succès (Cassandra est la référence ;
  une erreur ferait réessayer une écriture déjà faite) et l'échec est journalisé. Un événement en retard est écarté par
  sa `version` ; un événement perdu est rattrapé par le script de reconstruction (issue #19). Cette exception à
  `backend/AGENTS.md` §3 (comme `forgetUser`) reste à inscrire dans §3 avec l'accord du pôle API.

**Lecture** : groupe de consommateurs `trip-indexer`, créé une fois au démarrage du consommateur.

```text
XGROUP CREATE events:trips trip-indexer $ MKSTREAM
XREADGROUP GROUP trip-indexer trip-indexer-<nom de la machine> COUNT 100 BLOCK 5000 STREAMS events:trips >
XACK events:trips trip-indexer <id de l'entrée>
```

Un événement n'est acquitté (`XACK`) qu'une fois la copie mise à jour. Au redémarrage, le consommateur retraite d'abord
ses entrées en attente (`XPENDING`, puis `XREADGROUP … 0`). Un événement perdu (API arrêtée entre l'écriture Cassandra et
`XADD`) se rattrape avec le script de reconstruction de MongoDB (issue #19).

- **Entrée retirée par `MAXLEN`** avant d'être lue : Redis la renvoie sans contenu, le consommateur la rejette en
  journal ([mongodb.md](mongodb.md)).
- **Groupe perdu** (Redis redémarré sans ses données) : le groupe n'est créé qu'au démarrage du consommateur ; en cours
  de route, `XREADGROUP` répond `NOGROUP` à chaque tour et rien ne le recrée. Relancer le consommateur recrée le groupe,
  à la fin du Stream : les événements entre-temps se rattrapent par la reconstruction.

## Si Redis est en panne

Principe du code : `withRedis` (`backend/utils/withRedis.js`) borne chaque appel à 500 ms et transforme toute erreur
Redis en **503**, journalisée `Redis: <message>` (jamais `REDIS_URL`). Chaque fonction choisit d'échouer **fermée**
(refus 503, jamais d'accès accordé par défaut) ou **ouverte** (la requête réussit sans Redis).

| Fonction | Redis coupé ou plus lent que 500 ms | Choix |
| --- | --- | --- |
| Connexion | 503 **avant** de lire le compte (les compteurs de tentatives sont inaccessibles) ; 503 aussi si Redis tombe entre le mot de passe valide et la remise à zéro du compteur | Fermée |
| Renouvellement, déconnexion | 503. Cas limite : l'ancien refresh est déjà consommé (`GETDEL`) quand Redis tombe : la session est perdue, il faut se reconnecter | Fermée |
| Routes derrière `authenticate` | 503 : la révocation d'un jeton ne peut pas être lue, il n'est jamais accepté par défaut ([securite/jwt.md](../securite/jwt.md)) | Fermée |
| Enregistrer une position | 503, y compris avant l'écriture Cassandra (la progression précédente se lit dans Redis) : aucun point n'est gardé pendant la coupure | Fermée |
| Position actuelle | 503 ; clé expirée (10 min sans point) : 404 `POSITION_NOT_FOUND`. **Pas de repli** sur la dernière ligne de `positions_by_trip` (prévu) | Fermée |
| Flux de suivi (SSE) | 503 à l'ouverture. Coupure en cours de flux : il reste ouvert (seuls les `: ping` passent), les positions publiées pendant la coupure sont perdues, et node-redis se réabonne tout seul au retour | Fermée, puis silencieuse |
| Cache de recherche | Lecture comptée comme absente, écriture sautée, journal `Search cache: … skipped` ; jamais de 503 pour le cache. Jusqu'à 500 ms perdues en lecture et 500 ms en écriture par recherche | Ouverte |
| Publication d'un événement | Écriture Cassandra réussie, échec journalisé, événement perdu jusqu'à la reconstruction (voir plus haut) | Ouverte |
| Consommateur `trip-indexer` | Journal `trip-indexer: …; pending entries read again in 5000 ms`, pause de 5 s, reprise ; rien n'est acquitté tant que la copie n'est pas à jour | Reprend seul |
| Mémoire pleine | `noeviction` : les écritures échouent (503), les lectures continuent | Fermée |
| Perte des données (redémarrage sans persistance) | Les clés `jwt:*` disparaissent (tout le monde est déconnecté, les jetons révoqués redeviennent valides jusqu'à leur expiration), les autres se reconstruisent ([securite.md](securite.md)) | |

- **Redis absent au démarrage de l'API** : l'API démarre quand même, mais le client ne retente jamais la première
  connexion (`backend/config/redis.js`) : tout reste en 503 jusqu'au redémarrage de l'API. Cela ne vaut que pour la
  première connexion : une coupure ensuite se rattrape seule (reconnexion toutes les 200 ms, jusqu'à 5 s).
- **Limite de flux** : les 5 flux par personne sont comptés dans la mémoire du processus (`streamGuard.js`), pas dans
  Redis : chaque instance de l'API a son propre compte.
