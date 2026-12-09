# Backend

API REST Node.js / Express.js. Elle expose les fonctionnalités de la plateforme au front React, applique l'authentification JWT et les rôles, et dialogue avec Cassandra, Redis et MongoDB.

## Lancer l'API

Depuis `backend/`, avec un `.env` à la racine du dépôt (copie de `../.env.example`) :

```bash
npm ci
npm run dev           # redémarre à chaque modification
npm start
```

Au démarrage, l'API se connecte à Cassandra, Redis et MongoDB et affiche l'état de chacune. Une base arrêtée est
signalée (`cassandra: connection failed (...)`) sans empêcher l'API de démarrer.

| Script                 | Rôle                                   |
| ---------------------- | -------------------------------------- |
| `npm run indexer`      | Consommateur `trip-indexer` (ci-dessous) |
| `npm test`             | Tests (`node:test`), sans vraie base   |
| `npm run lint`         | ESLint                                 |
| `npm run format:check` | Vérifie le formatage Prettier          |
| `npm run format`       | Corrige le formatage                   |

### Connexion aux bases

Chaque client est créé dans `config/` à partir de `.env`, avec les **comptes applicatifs**. Les comptes
`*_ADMIN_*` et `*_ROOT_*` servent au schéma et à la maintenance, jamais à l'API
([../docs/bases/securite.md](../docs/bases/securite.md)).

- Cassandra (`config/cassandra.js`) : `CASSANDRA_CONTACT_POINTS`, `CASSANDRA_LOCAL_DC`, `CASSANDRA_KEYSPACE`,
  `CASSANDRA_USER` et `CASSANDRA_PASSWORD`. Sans compte, Cassandra refuse la connexion (`AuthenticationError`).
- Redis (`config/redis.js`) : `REDIS_URL`, qui porte le compte.
- MongoDB (`config/mongodb.js`) : `MONGODB_URI`, qui porte le compte, et `MONGODB_DB`.

Une variable absente est signalée au démarrage comme une base arrêtée :
`cassandra: connection failed (missing environment variable CASSANDRA_USER (see .env.example))`.

### Consommateur trip-indexer

Processus à lancer à côté de l'API (`npm run indexer`, même `.env`) : il lit les événements du Stream Redis
`events:trips` et tient à jour la copie MongoDB `trips_search` qui sert la recherche. Sans lui, les trajets publiés
n'arrivent pas dans MongoDB. Il refuse de démarrer tant que `database/mongodb/trips-search.js` n'a pas été relancé
depuis l'ajout de `version` à la validation. Fonctionnement, ordre des événements et reprise après panne :
[../docs/bases/mongodb.md](../docs/bases/mongodb.md#le-consommateur-trip-indexer).

Limite actuelle : `POST /trips` ne publie pas encore `trip.created` (parmi les routes livrées, seules les réservations
publient leurs événements). Un trajet publié par l'API n'arrive donc dans MongoDB qu'avec la reconstruction
(`npm run reindex:mongo` dans `scripts/`).

### Authentification

Routes `register`, `login`, `refresh`, `logout` et `me` : contrat dans
[../docs/api/api-rest.md](../docs/api/api-rest.md), règles dans
[../docs/securite/jwt.md](../docs/securite/jwt.md). Variables de `.env` :

- `JWT_SECRET` : 32 caractères au moins, sinon toute émission ou vérification de jeton échoue (500).
- `JWT_EXPIRES_IN` : durée du jeton d'accès (`15m` par défaut).
- `LOGIN_EMAIL_HMAC_SECRET` : clé du HMAC de l'e-mail dans les compteurs de connexion, distincte de `JWT_SECRET`.
  Sans elle, `POST /api/auth/login` répond 500.

En local, toutes les requêtes viennent de la même adresse : au-delà de 10 connexions en 15 minutes, **réussies
comprises**, le login répond 429. Attendre la fin de la fenêtre, ou supprimer la clé `login:attempts:<ip>` dans Redis
(`DEL`). Redis arrêté ou trop lent (plus de 500 ms) : login et routes protégées répondent 503.

## Structure

```
backend/
├── app.js            Point d'entrée Express : CORS, JSON, routes, gestion d'erreurs
├── config/           Variables d'environnement, connexions Cassandra, Redis et MongoDB
├── routes/           Déclaration des endpoints (health, auth, trips, bookings, positions)
├── controllers/      Lecture de la requête, appel des services, réponse HTTP
├── services/         Logique métier
├── middlewares/      JWT, contrôle des rôles, validation, gestion d'erreurs
├── models/           Requêtes par table / collection (Cassandra, Redis, MongoDB)
├── utils/            AppError, validations (isUuid, isIsoDateTime), tripKeys, refreshCookie, with*, writeThenPublish
├── workers/          Processus à part de l'API : tripIndexer.js (consommateur trip-indexer)
└── tests/            Tests de l'API, en miroir des dossiers
```

Les couches et leur sens de dépendance sont décrits dans [AGENTS.md](AGENTS.md).

## Règles

- Un controller n'accède jamais directement à une base : il passe par un service, qui passe par un model.
- Les endpoints sont décrits dans [../docs/api/api-rest.md](../docs/api/api-rest.md).
- La configuration vient exclusivement de `.env` (voir `../.env.example`).
- Responsables : pôle API et, pour le JWT, pôle Sécurité JWT ([équipe](../README.md#équipe-et-rôles)).
