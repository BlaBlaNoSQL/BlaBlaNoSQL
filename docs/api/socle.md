# Socle de l'API

Ce document décrit le code de base de `backend/`. Il ne contient encore aucune route métier, seulement ce dont les routes
auront besoin : configuration, connexion aux trois bases, CORS, format des erreurs, un model factice pour les trajets, et
les outils de test et de style.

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
| `CASSANDRA_USER`           | `config/cassandra.js` | Échec de la connexion à Cassandra                      |
| `CASSANDRA_PASSWORD`       | `config/cassandra.js` | Échec de la connexion à Cassandra                      |
| `REDIS_URL`                | `config/redis.js`     | Échec de la connexion à Redis                          |
| `MONGODB_URI`              | `config/mongodb.js`   | Échec de la connexion à MongoDB                        |
| `MONGODB_DB`               | `config/mongodb.js`   | Échec de la connexion à MongoDB                        |

`CASSANDRA_CONTACT_POINTS` accepte plusieurs adresses séparées par des virgules. `JWT_SECRET` et `JWT_EXPIRES_IN` sont
dans `.env.example` mais aucun code ne les lit encore.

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

Express 5 transmet aussi les erreurs des fonctions `async` : un `throw` ou une promesse rejetée dans un controller arrive
au gestionnaire d'erreurs, sans `try/catch` ni `next(err)`.

### Ce que renvoie `errorHandler`

`middlewares/errorHandler.js` est le dernier middleware et le seul endroit qui écrit une réponse d'erreur.

| Erreur reçue                                              | Statut            | `code`            |
| --------------------------------------------------------- | ----------------- | ----------------- |
| `AppError`                                                | celui de l'erreur | celui de l'erreur |
| Erreur d'Express en 4xx : JSON mal formé, corps trop gros | celui d'Express   | `BAD_REQUEST`     |
| Toute autre erreur (bug, base injoignable…)               | 500               | `INTERNAL_ERROR`  |

Pour une erreur 500, le message envoyé est toujours `Internal server error`. L'erreur complète n'est affichée que dans la
console du serveur.

Une route inconnue renvoie 404, `NOT_FOUND`, `Route not found`.

## Ajouter une ressource

Les dossiers `routes/`, `controllers/` et `services/` sont vides pour l'instant. Une ressource s'ajoute en suivant les
couches de [backend/AGENTS.md](../../backend/AGENTS.md), puis son routeur se monte dans `app.js`, **avant** le 404 :

```js
app.use("/api/trips", tripRoutes);
```

Monté après le 404, il ne serait jamais atteint.

## Model des trajets (données factices)

`models/trip.model.js` sert deux trajets écrits en dur, pour pouvoir construire les routes de trajets avant que les tables
Cassandra existent. Il sera remplacé par de vraies requêtes CQL en v0.3. Tant que les fonctions gardent le même nom et le
même retour, le reste du code n'aura pas à changer.

| Fonction       | Renvoie                                  |
| -------------- | ---------------------------------------- |
| `findAll()`    | La liste des trajets                     |
| `findById(id)` | Le trajet, ou `null` si l'id est inconnu |

Les deux fonctions sont `async` et renvoient des copies : modifier un trajet reçu ne change pas les données du model.

Champs d'un trajet :

| Champ         | Exemple                                      |
| ------------- | -------------------------------------------- |
| `id`          | `"11111111-1111-4111-8111-111111111111"`     |
| `driverId`    | `"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"`     |
| `from`, `to`  | `"Limoges"`, `"Bordeaux"`                    |
| `departureAt` | `"2026-12-15T08:00:00.000Z"` (ISO 8601, UTC) |
| `price`       | `18` (en euros)                              |
| `seatsTotal`  | `3`                                          |
| `seatsLeft`   | `2`                                          |

Le second trajet (Limoges → Paris) a `seatsLeft: 0`, pour tester le cas d'un trajet complet.

Les champs sont en camelCase, comme le contrat actuel. La casse définitive reste à décider (voir [AGENTS.md](../../AGENTS.md)).

## Tests

`npm test` lance le runner natif `node:test` sur `backend/tests/`, rangé comme le reste du code. Aucun test ne se connecte
à une vraie base.

| Fichier                           | Ce qui est vérifié                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------- |
| `tests/app.test.js`               | 404 et 400 au bon format, pas d'`X-Powered-By`, CORS limité au front, 204 sur `OPTIONS`  |
| `tests/config/database.test.js`   | Une base en échec n'empêche pas les autres de se connecter, et l'échec est affiché       |
| `tests/config/cassandra.test.js`  | La connexion à Cassandra exige le compte et le mot de passe de l'API                     |
| `tests/config/env.test.js`        | `requireEnv` renvoie la valeur, ou lève une erreur si elle manque ou est vide            |
| `tests/models/trip.model.test.js` | Recherche par id, id inconnu, copies des données                                         |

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
| `eslint`, `@eslint/js`, `globals` | Lint (développement)      |
| `prettier`                        | Formatage (développement) |
