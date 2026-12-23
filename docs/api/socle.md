# Socle de l'API

Ce document décrit le code de base de `backend/`, celui dont toutes les routes ont besoin : configuration, connexion aux
trois bases, CORS, format des erreurs, les models, et les outils de test et de style. Les routes livrées (santé,
authentification, trajets, réservations, positions) sont listées en tête de [api-rest.md](api-rest.md) ; les droits sont
dans [securite/jwt.md](../securite/jwt.md).

Pour lancer l'API : [backend/README.md](../../backend/README.md). Pour les règles de code (couches, nommage, tests) :
[backend/AGENTS.md](../../backend/AGENTS.md). Pour les routes prévues : [api-rest.md](api-rest.md).

## Démarrage

`npm start` lance `node --env-file-if-exists=../.env app.js` : les variables viennent du `.env` à la racine du dépôt, s'il
existe. `npm run dev` fait la même chose avec `--watch`.

Au lancement, `app.js` :

1. connecte les trois bases (voir plus bas) et affiche l'état de chacune ;
2. écoute sur `PORT`, ou 3000 par défaut.

Ces deux étapes ne se font que si `app.js` est le fichier lancé (`import.meta.main`). Quand un test importe `app.js`, il
reçoit l'application Express sans connexion aux bases ni serveur démarré, et ouvre lui-même un port.

`import.meta.main` existe à partir de Node 24.2. Sur une version plus ancienne, `npm start` se termine sans erreur et
sans démarrer le serveur. Vérifiez votre version avec `node --version`.

## Variables d'environnement

Elles sont toutes dans [.env.example](../../.env.example).

| Variable                   | Lue par               | Si elle manque                                         |
| -------------------------- | --------------------- | ------------------------------------------------------ |
| `PORT`                     | `app.js`              | 3000                                                   |
| `CORS_ORIGIN`              | `app.js`              | Aucun site extérieur ne peut appeler l'API (voir CORS) |
| `CASSANDRA_CONTACT_POINTS` | `config/cassandra.js` | Échec de la connexion à Cassandra                      |
| `CASSANDRA_LOCAL_DC`       | `config/cassandra.js` | Échec de la connexion à Cassandra                      |
| `CASSANDRA_KEYSPACE`       | `config/cassandra.js` | Échec de la connexion à Cassandra                      |
| `CASSANDRA_USER`           | `config/cassandra.js` | Échec de la connexion à Cassandra (`AuthenticationError`) |
| `CASSANDRA_PASSWORD`       | `config/cassandra.js` | Échec de la connexion à Cassandra (`AuthenticationError`) |
| `REDIS_URL`                | `config/redis.js`     | Échec de la connexion à Redis                          |
| `MONGODB_URI`              | `config/mongodb.js`   | Échec de la connexion à MongoDB                        |
| `MONGODB_DB`               | `config/mongodb.js`   | Échec de la connexion à MongoDB                        |
| `JWT_SECRET`               | `services/token.service.js` | Erreur à la création ou à la vérification d'un jeton ; refusé sous 32 caractères |
| `JWT_EXPIRES_IN`           | `services/token.service.js` | `15m`                                            |
| `LOGIN_EMAIL_HMAC_SECRET`  | `services/auth.service.js`  | Erreur à la connexion (clé du HMAC de l'e-mail dans les compteurs de tentatives) |

`CASSANDRA_CONTACT_POINTS` accepte plusieurs adresses séparées par des virgules. `JWT_SECRET` et
`LOGIN_EMAIL_HMAC_SECRET` sont lues au moment de l'appel, pas au démarrage.

Une variable obligatoire se lit avec `requireEnv(name)` (`config/env.js`). Si elle est absente ou vide, la fonction lève
`missing environment variable <NAME> (see .env.example)`.

## Connexion aux bases

`connectDatabases()` (`config/database.js`) lance les trois connexions en même temps et attend qu'elles aient toutes
abouti ou échoué. Pour chaque base, elle affiche `cassandra: connected` ou `cassandra: connection failed (<raison>)`, et
renvoie un objet comme `{ cassandra: true, redis: false, mongodb: true }`.

**Une base arrêtée n'empêche pas l'API de démarrer.** L'API répond, mais les requêtes qui ont besoin de cette base
échoueront. Lisez donc les lignes affichées au démarrage.

Chaque fichier de `config/` exporte le client de sa base, qui reste `undefined` jusqu'à la connexion :

| Fichier               | Export            | Type                                    | Réglages                                      |
| --------------------- | ----------------- | --------------------------------------- | --------------------------------------------- |
| `config/cassandra.js` | `cassandraClient` | `cassandra.Client` (`cassandra-driver`) | Le keyspace est fixé à la connexion           |
| `config/redis.js`     | `redisClient`     | client `redis` (node-redis)             | Voir ci-dessous                               |
| `config/mongodb.js`   | `mongoDb`         | `Db` du driver `mongodb`                | Abandon après 5 s si le serveur ne répond pas |

Un model importe ce client et s'en sert dans ses fonctions, au moment de la requête. Il ne doit jamais l'utiliser au
chargement du fichier : à ce moment-là, le client vaut encore `undefined`.

```js
import { cassandraClient } from "../config/cassandra.js";

export async function findById(id) {
    const result = await cassandraClient.execute("SELECT ... WHERE id = ?", [id], { prepare: true });
    // ...
}
```

Les clients sont créés dans les fonctions `connect…()`, pas à l'import du fichier : les constructeurs lèvent une erreur
quand l'environnement est incomplet, ce qui casserait les tests et un clone sans `.env`.

**Redis** ne se comporte pas de la même façon à la première connexion et après une coupure :

- si la première connexion échoue, le client abandonne tout de suite au lieu de réessayer sans fin ;
- une fois connecté, si Redis tombe, il se reconnecte en attendant un peu plus à chaque essai (200 ms, 400 ms… jusqu'à
  5 s).

Les erreurs de Redis sont affichées (`Redis: <message>`). Sans ce traitement, node-redis arrêterait le processus à la
première coupure.

## CORS

`app.js` n'autorise que l'origine `CORS_ORIGIN` (en local, le front Vite sur `http://localhost:5173`). Une page servie
depuis une autre origine ne reçoit pas l'en-tête `Access-Control-Allow-Origin` : le navigateur bloque la réponse. Les
requêtes de pré-vérification (`OPTIONS`) reçoivent un 204.

Sans `CORS_ORIGIN`, aucun site extérieur n'est autorisé. CORS ne concerne que les navigateurs : `curl`, Postman et les
tests appellent l'API normalement.

`CORS_ORIGIN` est lue au chargement de `app.js` : après l'avoir changée, redémarrez l'API.

CORS est réglé avec `credentials: true` : le navigateur envoie et reçoit le cookie `refresh_token` sur les appels à
`/api/auth` (voir [securite/jwt.md](../securite/jwt.md)).

L'en-tête `X-Powered-By: Express` est désactivé, pour ne pas indiquer la technologie du serveur.

## Erreurs

Toutes les erreurs ont la forme du [contrat d'API](api-rest.md) :

```json
{ "error": { "code": "TRIP_NOT_FOUND", "message": "Trip not found" } }
```

### Lever une erreur attendue

Un controller, un service ou un middleware lève une `AppError` (`utils/AppError.js`) au lieu de répondre lui-même :

```js
import { AppError } from "../utils/AppError.js";

throw new AppError(404, "TRIP_NOT_FOUND", "Trip not found");
```

| Paramètre | Rôle                                                                    |
| --------- | ----------------------------------------------------------------------- |
| `status`  | Code HTTP : 400, 401, 403, 404, 409, 429…                               |
| `code`    | Code fixe en majuscules, lu par le front pour savoir quoi afficher      |
| `message` | Texte envoyé tel quel au client : jamais de détail interne ni de secret |

`AppError` propose des fabriques : `badRequest`, `validation`, `unauthorized`, `forbidden`, `notFound`, `conflict`,
`tooManyRequests` et `serviceUnavailable`. Les codes communs sont dans `ErrorCodes` (`BAD_REQUEST`, `VALIDATION_ERROR`,
`UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `PAYLOAD_TOO_LARGE`, `TOO_MANY_REQUESTS`, `SERVICE_UNAVAILABLE`,
`INTERNAL_ERROR`). Un quatrième paramètre facultatif, `details`, est renvoyé dans `error.details` (liste des champs
invalides, par exemple). Le 503 `SERVICE_UNAVAILABLE` est levé par `utils/withCassandra.js` (Cassandra injoignable),
`utils/withRedis.js` (Redis injoignable ou plus lent que 500 ms, pour les vérifications de sécurité) et
`utils/withMongo.js` (MongoDB injoignable).

Express 5 transmet aussi les erreurs des fonctions `async` : un `throw` ou une promesse rejetée dans un controller arrive
au gestionnaire d'erreurs, sans `try/catch` ni `next(err)`.

### Ce que renvoie `errorHandler`

`middlewares/errorHandler.js` est le dernier middleware et le seul endroit qui écrit une réponse d'erreur.

| Erreur reçue                                              | Statut            | `code`            |
| --------------------------------------------------------- | ----------------- | ----------------- |
| `AppError`                                                | celui de l'erreur | celui de l'erreur |
| Erreur d'Express en 4xx : JSON mal formé                  | celui d'Express   | `BAD_REQUEST`     |
| Corps de requête trop gros                                | 413               | `PAYLOAD_TOO_LARGE` |
| Toute autre erreur (bug, base injoignable…)               | 500               | `INTERNAL_ERROR`  |

Pour une erreur 500, le message envoyé est toujours `Internal server error`. L'erreur complète n'est affichée que dans la
console du serveur.

Une route inconnue renvoie 404, `NOT_FOUND`, `Route not found`.

## Ajouter une ressource

Les dossiers `routes/`, `controllers/` et `services/` contiennent les ressources `health`, `auth`, `trip`, `booking` et
`position` (`*.routes.js`, `*.controller.js`, `*.service.js`), plus `positionStream` (controller et service du flux en
direct) et des services sans route : `token`, `session`, `review`, `tripIndexer`, `tripSearch` et `tripStats`.
Une ressource s'ajoute en suivant ce modèle et les couches de [backend/AGENTS.md](../../backend/AGENTS.md), puis son
routeur se monte dans `app.js`, **avant** le 404 :

```js
app.use("/api/trips", tripRoutes);
```

Monté après le 404, il ne serait jamais atteint.

## Model des trajets

`models/trip.model.js` lit et écrit les trajets dans Cassandra (`trips`, `trips_by_route_date`, `trips_by_driver`, voir
[cassandra.md](../bases/cassandra.md)) :

| Fonction                                          | Rôle                                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `insert(trip, { originKey, destinationKey, day })` | Q6 : écrit les trois tables en un `BATCH` logué, `LOCAL_QUORUM`                            |
| `findById(tripId)`                                | Q7 : le trajet au format du contrat (`origin`, `destination`, `departureTime`…), ou `null` |
| `findByRouteAndDay({ originKey, destinationKey, day }, limit)` | Q10 : les trajets d'un axe et d'un jour de Paris, `LOCAL_ONE` (recherche de repli) |
| `findByDriver(driverId, { limit, cursor })`       | Q9 : une page des trajets d'un conducteur, `LOCAL_QUORUM`                                  |
| `findStored(tripId)`                              | Q8 : le trajet avec ses clés et sa `version`, lu en `SERIAL`                               |
| `update(read, next, fields)`, `remove(read)`      | Q8 : la transaction légère sur `trips` ; `applied`, `refused` ou `gone`                    |
| `replaceCopies(reads, after)`                     | Q8 : le `BATCH` logué des deux copies                                                      |

Les erreurs de Cassandra remontent telles quelles : le service les change en 503. Les champs renvoyés sont en camelCase,
comme le contrat ; la casse des champs JSON reste à décider (voir [AGENTS.md](../../AGENTS.md) §7).

## Autres models

En plus du model des trajets, `models/` contient :

| Fichier                         | Rôle                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `models/health.model.js`        | Une requête légère par base (Q0 de [requetes.md](../bases/requetes.md)), utilisée par `GET /api/health` |
| `models/user.model.js`          | Comptes dans Cassandra (`users`, `users_by_email`), utilisé par les routes `/api/auth`                 |
| `models/loginAttempt.model.js`  | Compteurs de tentatives de connexion par IP et par e-mail haché ([redis.md](../bases/redis.md))        |
| `models/tokenRevocation.model.js` | Révocation des jetons d'accès (`jwt:revoked`, `jwt:revoked-before`)                                  |
| `models/position.model.js`      | Dernière position d'un trajet, carte des trajets en circulation, canal en direct                       |
| `models/tripEvent.model.js`     | Publication des événements `events:trips` après une écriture Cassandra ([redis.md](../bases/redis.md)) |
| `models/booking.model.js`       | Une méthode par requête de Q13 (réserver), Q14 (annuler) et Q15 (mes réservations) : `trips` et ses copies de `seats_left`, `bookings_by_trip`, `bookings`, `bookings_by_user` ([requetes.md](../bases/requetes.md)) |
| `models/review.model.js`        | Une méthode par requête de Q17 (noter), Q18 (avis reçus) et Q19 (note moyenne) : `reviews_by_trip`, `reviews_by_user`, `user_rating` ([cassandra.md](../bases/cassandra.md)) |

`services/trip.service.js` enchaîne les étapes de Q8 (nouveaux essais, délai dépassé, copies, puis `trip.updated` ou
`trip.deleted`) : `update(tripId, changes)` et `remove(tripId)`. Les droits sont vérifiés avant, dans
`routes/trip.routes.js`.

`services/booking.service.js` enchaîne les étapes de Q13 et Q14 (« Réserver et annuler, étape par étape » dans
[requetes.md](../bases/requetes.md)) : nouveaux essais bornés, compensations, erreurs du contrat (`TRIP_NOT_FOUND`,
`USER_NOT_FOUND`, `BOOKING_NOT_FOUND`, `ALREADY_BOOKED`, `NO_SEATS_LEFT`, `TRIP_NOT_PLANNED`, `BOOKING_CANCELLED`, 403,
503), puis `booking.created` ou `booking.cancelled`. Il attend des entrées déjà validées (`middlewares/validateBooking.js`) :
`book({ tripId, userId, seats })` (nom et prénom lus dans le profil du passager), `cancel({ bookingId, userId })` et
`listByUser({ userId, limit, cursor })`. `controllers/booking.controller.js` et `routes/booking.routes.js` les
exposent : `POST /trips/:id/bookings`, `DELETE /bookings/:id` et `GET /users/me/bookings`.

`services/review.service.js` enchaîne les étapes de Q17 (« Avis et note moyenne » dans
[cassandra.md](../bases/cassandra.md)) : participation de l'auteur et de la personne notée, avis réclamé par transaction
légère, compteurs de `user_rating` envoyés une seule fois, puis `review.created`. Il lit le trajet par `tripModel` et le
statut des réservations par `tripParticipantModel`, au lieu de lectures dans `review.model.js`, qui ne couvre plus que
`reviews_by_trip`, `reviews_by_user` et `user_rating`. Erreurs du contrat :
`TRIP_NOT_FOUND`, `TRIP_NOT_DONE`, `ALREADY_REVIEWED`, `USER_NOT_FOUND`, 400 (se noter soi-même), 403 (non
participant, ou cible qui n'est pas sa contrepartie) et 503. Il expose `create`, `getRating({ userId, role })` et
`listByUser`, et attend des entrées déjà validées : la route, le middleware de validation et le controller restent à
écrire par le pôle API.

Deux utilitaires partagés : `utils/writeThenPublish.js` fait l'écriture Cassandra puis publie
l'événement qui la décrit (à utiliser pour toute écriture de trajet, de réservation ou d'avis), et `utils/isUuid.js`
vérifie le format UUID d'un identifiant (models et middlewares de validation des ids,
comme `middlewares/validateBooking.js`).

`services/position.service.js` calcule la progression d'un trajet le long de son itinéraire (`buildRoute`,
`computeProgress`, `distanceMeters`) : voir « Pour le pôle API » dans [requetes.md](../bases/requetes.md). Faute de
table `trip_routes`, l'itinéraire n'a pour l'instant que deux points, le départ et l'arrivée : la progression est
mesurée en ligne droite. Le client Pub/Sub de Redis (`getRedisSubscriber`, `config/redis.js`) est décrit dans
[redis.md](../bases/redis.md).

Autres models, pas encore dans le tableau ci-dessus :

| Fichier                            | Rôle                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| `models/positionHistory.model.js`  | Historique des positions dans Cassandra (`positions_by_trip`, écrit et lu en `ONE`)       |
| `models/refreshToken.model.js`     | Jetons de rafraîchissement dans Redis ([redis.md](../bases/redis.md))                     |
| `models/tripParticipant.model.js`  | Participants d'un trajet, lus dans `bookings_by_trip` (Q16), pour `isTripParticipant`     |
| `models/tripSearch.model.js`       | Copie de recherche `trips_search` dans MongoDB, écrite par le consommateur et la réindexation |
| `models/tripSearchQuery.model.js`  | Requêtes de recherche sur `trips_search` ([mongodb.md](../bases/mongodb.md))              |
| `models/searchCache.model.js`      | Cache Redis des recherches (`search:<hash>`)                                             |
| `models/tripStats.model.js`        | Agrégations de statistiques sur `trips_search` (Q26, Q28)                                |

## Tests

`npm test` lance le runner natif `node:test` sur `backend/tests/`, rangé comme le reste du code. Aucun test ne se connecte
à une vraie base.

| Fichier                           | Ce qui est vérifié                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------- |
| `tests/app.test.js`               | 404 et 400 au bon format, pas d'`X-Powered-By`, CORS limité au front, 204 sur `OPTIONS`  |
| `tests/config/database.test.js`   | Une base en échec n'empêche pas les autres de se connecter, et l'échec est affiché       |
| `tests/config/env.test.js`        | `requireEnv` renvoie la valeur, ou lève une erreur si elle manque ou est vide            |
| `tests/models/trip.model.test.js` | Écriture des trois tables en un `BATCH`, lecture par id, id inconnu, recherche Q10 (faux client Cassandra) |
| `tests/errorHandler.test.js`      | `AppError`, format des erreurs : détails, 413, 500, route inconnue                       |
| `tests/config/redis.test.js`      | Connexion Pub/Sub de Redis (`getRedisSubscriber`), avec un faux client                   |
| `tests/models/health.model.test.js` | Une requête légère par base, refus si la base n'est pas connectée                      |
| `tests/models/loginAttempt.model.test.js` | Compteurs de connexion par IP et par e-mail haché                                |
| `tests/models/position.model.test.js` | Script d'écriture de la position, lecture, retrait de la carte, purge                |
| `tests/models/tokenRevocation.model.test.js` | Révocation d'un jeton et de tous les jetons d'un utilisateur                  |
| `tests/services/health.service.test.js` | État de chaque base, base muette `down`, résultat gardé 5 s                        |
| `tests/services/position.service.test.js` | Distance, itinéraire, progression qui ne recule jamais                           |

Les tests de l'authentification (`tests/middlewares/`, `tests/services/auth.service.test.js`,
`tests/services/token.service.test.js`, `tests/models/user.model.test.js`) et de `tests/utils/` (`withCassandra`,
`withRedis`) sont arrivés avec les routes `/api/auth`.

Deux techniques à réutiliser :

- **Remplacer les connexions.** `connectDatabases(connectors)` prend en paramètre les fonctions de connexion. Un test lui
  passe de fausses fonctions, par exemple une qui lève une erreur pour simuler une base arrêtée.
- **Tester l'application sans démarrer le serveur.** Le test fixe `CORS_ORIGIN`, puis importe `app.js` avec
  `await import()`, car un `import` classique serait exécuté avant que la variable soit fixée. Il lance ensuite
  `app.listen(0)` (port libre choisi par le système) et appelle l'API avec `fetch`.

## Style du code

| Commande               | Rôle                                                    |
| ---------------------- | ------------------------------------------------------- |
| `npm run lint`         | ESLint, règles recommandées, variables globales de Node |
| `npm run format:check` | Vérifie le formatage Prettier, comme la CI              |
| `npm run format`       | Corrige le formatage                                    |

Prettier : indentation de 4 espaces, lignes de 128 caractères au plus. Il ignore `package.json` et `package-lock.json`
(écrits par npm) ainsi que les fichiers `.md`.

## Dépendances

| Paquet                            | Rôle                      |
| --------------------------------- | ------------------------- |
| `express` (v5)                    | Serveur HTTP et routes    |
| `cors`                            | En-têtes CORS             |
| `cassandra-driver`                | Client Cassandra          |
| `redis`                           | Client Redis (node-redis) |
| `mongodb`                         | Client MongoDB            |
| `bcryptjs`                        | Hachage des mots de passe |
| `jsonwebtoken`                    | Jetons d'accès JWT        |
| `eslint`, `@eslint/js`, `globals` | Lint (développement)      |
| `prettier`                        | Formatage (développement) |
