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

| Script                 | Rôle                                   |
| ---------------------- | -------------------------------------- |
| `npm test`             | Tests (`node:test`), sans vraie base   |
| `npm run lint`         | ESLint                                 |
| `npm run format:check` | Vérifie le formatage Prettier          |
| `npm run format`       | Corrige le formatage                   |

## Structure

```
backend/
├── app.js            Point d'entrée Express : CORS, JSON, routes, gestion d'erreurs
├── config/           Variables d'environnement, connexions Cassandra, Redis et MongoDB
├── routes/           Déclaration des endpoints (auth, trips, bookings, search, reviews, positions)
├── controllers/      Lecture de la requête, appel des services, réponse HTTP
├── services/         Logique métier
├── middlewares/      JWT, contrôle des rôles, validation, gestion d'erreurs
├── models/           Requêtes par table / collection (trip.model.js : données factices en attendant Cassandra)
├── utils/            AppError
└── tests/            Tests de l'API, en miroir des dossiers
```

Les couches et leur sens de dépendance sont décrits dans [AGENTS.md](AGENTS.md).

## Règles

- Un controller n'accède jamais directement à une base : il passe par un service, qui passe par un model.
- Les endpoints sont décrits dans [../docs/api/api-rest.md](../docs/api/api-rest.md).
- La configuration vient exclusivement de `.env` (voir `../.env.example`).
- Responsables : pôle API et, pour le JWT, pôle Sécurité JWT ([équipe](../README.md#équipe-et-rôles)).
