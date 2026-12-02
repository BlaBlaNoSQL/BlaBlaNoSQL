# Backend

API REST Node.js / Express.js. Elle expose les fonctionnalités de la plateforme au front React, applique l'authentification JWT et les rôles, et dialogue avec Cassandra, Redis et MongoDB.

État actuel : squelette Express (gestion d'erreurs, route 404) et route de supervision `GET /health`. Aucune route métier ni connexion aux bases pour l'instant.

## Lancer l'API

Prérequis : Node.js 24 (version fixée dans [../.nvmrc](../.nvmrc), au moins 24.2 car `app.js` utilise `import.meta.main`).

```bash
cd backend
npm install        # première fois, ou après un changement de package.json
npm start          # lance l'API (port PORT du .env, 3000 par défaut)
npm run dev        # idem, redémarre à chaque modification
npm test           # lance les tests (node:test), se termine seul
npm run lint       # vérifie le code avec ESLint (lancé aussi par la CI)
```

Les scripts lisent `../.env` s'il existe (sinon Node affiche un avertissement et continue). Copier
[../.env.example](../.env.example) en `.env` à la racine du dépôt pour changer le port.

Vérifier que l'API répond :

```bash
curl http://localhost:3000/health
# {"status":"ok"}
```

## Structure

```
backend/
├── app.js            Point d'entrée Express : middlewares globaux, montage des routes, 404, gestion d'erreurs
├── config/           (à venir) Variables d'environnement, connexions Cassandra, Redis et MongoDB
├── routes/           Déclaration des endpoints (health ; à venir : auth, trips, bookings, search, reviews, positions)
├── controllers/      Lecture de la requête, appel des services, réponse HTTP
├── services/         (à venir) Logique métier
├── middlewares/      errorHandler ; à venir : JWT, contrôle des rôles, validation
├── models/           (à venir) Requêtes par table / collection
├── utils/            Helpers techniques (AppError)
└── tests/            Tests de l'API
```

`app.js` exporte `app` sans démarrer le serveur quand il est importé : les tests l'importent et l'écoutent sur un port
libre (`app.listen(0)`). Le serveur ne démarre que si le fichier est lancé directement (`npm start`).

## Gestion des erreurs

Toutes les réponses d'erreur ont la forme `{ "error": { "code": "...", "message": "..." } }` et sont produites à un seul
endroit : le middleware `errorHandler` de [middlewares/error.middleware.js](middlewares/error.middleware.js), monté en dernier dans `app.js`.

Pour renvoyer une erreur attendue, une couche lève une `AppError` (statut HTTP, code machine, message montrable au client)
au lieu de répondre elle-même. Express 5 transmet aussi les rejets de promesse au gestionnaire, sans `try/catch` :

```js
import { AppError } from "../utils/AppError.js";

throw new AppError(404, "TRIP_NOT_FOUND", "Trip not found");
```

| Cas                                                     | Statut | `code`           |
| ------------------------------------------------------- | ------ | ---------------- |
| `AppError` levée par le code                            | celui de l'erreur | celui de l'erreur |
| Route inconnue                                          | 404    | `NOT_FOUND`      |
| Erreur 4xx d'Express (JSON mal formé, corps trop lourd) | 4xx    | tiré du statut : `BAD_REQUEST` (400), `PAYLOAD_TOO_LARGE` (413)… |
| Toute autre erreur (bug, base indisponible, valeur non-`Error` levée…) | 500 | `INTERNAL_ERROR` |

Une erreur 500 est journalisée côté serveur ; le client ne reçoit qu'un message générique, jamais le détail.

## Ajouter une route

1. Écrire le controller dans `controllers/`, la route dans `routes/`.
2. Monter le routeur dans `app.js`, **avant** le middleware 404 : `app.use("/api/trips", tripRoutes);`.
3. Ajouter les tests dans `tests/`.
4. Décrire la route dans [../docs/api/api-rest.md](../docs/api/api-rest.md) dans la même PR.

## Règles

- Un controller n'accède jamais directement à une base : il passe par un service.
- Les endpoints sont décrits dans [../docs/api/api-rest.md](../docs/api/api-rest.md).
- La configuration vient exclusivement de `.env` (voir `../.env.example`).
- Le détail des règles (couches, nommage, tests, sécurité) est dans [AGENTS.md](AGENTS.md).
- Responsables : Développeur API 1 et 2 (JWT : Responsable sécurité).
