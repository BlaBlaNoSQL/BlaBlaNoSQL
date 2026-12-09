# API REST

Endpoints prévus (préfixe `/api`). Format JSON. Authentification : `Authorization: Bearer <JWT>`.
Rôles : `passager`, `conducteur`, `admin` (voir [securite/jwt.md](../securite/jwt.md)).
Statut : `GET /health`, `POST /auth/register`, `POST /auth/login` et `GET /auth/me` sont implémentés ; le reste est à
implémenter.

## État du service

| Méthode | Route | Accès | Description |
|---|---|---|---|
| GET | /health | public | État de l'API et des trois bases (Cassandra, Redis, MongoDB), sans détail technique |

- Chemin complet `GET /api/health`, comme prévu dans [equipe/versions.md](../equipe/versions.md).
- Répond toujours 200 quand l'API fonctionne, même si une base est arrêtée. Chaque base vaut `"up"` ou `"down"` :

  ```json
  { "status": "ok", "services": { "cassandra": "up", "redis": "up", "mongodb": "down" } }
  ```

- La route est publique et interroge les trois bases : son résultat est gardé en mémoire 5 secondes, pour qu'un
  appel répété ne charge pas les bases. Chaque base a 2 secondes pour répondre, sinon elle vaut `"down"`.

## Authentification

| Méthode | Route | Accès | Description |
|---|---|---|---|
| POST | /auth/register | public | Inscription |
| POST | /auth/login | public | Connexion, retourne le JWT et pose le cookie de refresh |
| POST | /auth/refresh | public (cookie de refresh) | Nouveau JWT à partir du cookie de refresh ; le refresh token est remplacé à chaque appel (rotation) |
| POST | /auth/logout | connecté | Déconnexion : révoque le jeton, supprime le refresh token et efface le cookie |
| GET | /auth/me | connecté | Profil de l'utilisateur courant |

Implémentées : `register`, `login`, `refresh`, `logout` et `me`. Corps des requêtes et réponses :

| Route | Corps envoyé | Réponse | Erreurs |
|---|---|---|---|
| POST /auth/register | `{ firstName, lastName, email, password, role }` | 201 : le profil (comme `/auth/me`) | 400 (champ invalide, détail par champ dans `error.details`), 409 `EMAIL_TAKEN` |
| POST /auth/login | `{ email, password }` | 200 : `{ accessToken }` et cookie `refresh_token` | 400, 401 (même réponse pour un e-mail inconnu et un mauvais mot de passe), 403 (compte banni, bon mot de passe), 429, 503 |
| POST /auth/refresh | — (cookie `refresh_token`) | 200 : `{ accessToken }` et nouveau cookie `refresh_token` | 401 (cookie absent, inconnu, expiré, déjà utilisé ou révoqué), 503 |
| POST /auth/logout | — (en-tête `Authorization: Bearer <accessToken>` ; le cookie `refresh_token` si le navigateur l'envoie) | 204 : cookie effacé | 401, 503 |
| GET /auth/me | — (en-tête `Authorization: Bearer <accessToken>`) | 200 : `{ id, firstName, lastName, email, role }` | 401, 404 `USER_NOT_FOUND` (compte supprimé), 503 |

- Validation : e-mail au format `a@b.c` (254 caractères au plus, enregistré en minuscules sans espaces autour), mot de
  passe de 8 caractères à 72 octets (limite de bcrypt), `firstName` et `lastName` de 1 à 50 caractères, `role` égal à
  `passager` ou `conducteur`. Les champs inconnus sont ignorés.
- `firstName` et `lastName` suivent la proposition du front (`frontend/src/services/auth.service.js`). Ils sont
  stockés dans les colonnes `first_name` et `last_name` de la table `users` (PR #71).
- 429 (login) : plus de 10 tentatives en 15 minutes depuis la même adresse IP, connexions réussies comprises, ou pour
  le même e-mail (compteur remis à zéro après une connexion réussie). 503 : Redis ne répond pas en 500 ms.
- Le cookie `refresh_token` contient un jeton opaque de 43 caractères (32 octets aléatoires en base64url), jamais un JWT :
  il n'est valable qu'une fois (rotation). Un refresh déjà utilisé qui revient plus de 10 secondes après révoque tous les
  jetons de l'utilisateur ; dans les 10 secondes (deux onglets), il est refusé en 401 sans révocation. Le `role` est repris
  de celui du refresh d'origine. Le cookie est `Secure` : sur `http://localhost`, Chrome et Firefox l'acceptent, pas Safari.
- `logout` demande un jeton d'accès valide : si le jeton a expiré, le front appelle d'abord `refresh`, puis `logout`.

Décisions du 2 décembre (détail dans [securite/jwt.md](../securite/jwt.md)) :

- **Refresh token** : durée de 7 jours, rotation à chaque usage, stocké dans Redis (`jwt:refresh:<jti>`). Le cookie est
  `HttpOnly`, `Secure`, `SameSite=Strict`, avec `Path=/api/auth`. Le front et l'API sont sous le même domaine.
- **`POST /auth/logout`** : révoque le jeton d'accès (`jwt:revoked:<jti>`, claim `jti` présent), supprime le refresh
  token, efface le cookie. Réponse 204.
- **CORS et front** : `Access-Control-Allow-Credentials: true` avec une origine explicite côté API, `credentials: "include"`
  côté front. Branché dans `backend/app.js` (`credentials: true`, origine lue dans `CORS_ORIGIN`).
- **Simulateur** : fonction du serveur lancée par le conducteur du trajet, ou script externe qui se reconnecte avec le
  compte de démo quand son jeton d'accès (15 min) expire, sans refresh token.

## Trajets

| Méthode | Route | Accès | Description |
|---|---|---|---|
| POST | /trips | conducteur | Publier un trajet |
| GET | /trips/:id | public | Détail d'un trajet |
| PUT | /trips/:id | conducteur (propriétaire) | Modifier un trajet |
| DELETE | /trips/:id | conducteur (propriétaire), admin | Supprimer un trajet |
| GET | /users/me/trips | conducteur | Mes trajets publiés |

## Réservations

| Méthode | Route | Accès | Description |
|---|---|---|---|
| POST | /trips/:id/bookings | passager, conducteur | Réserver une place |
| DELETE | /bookings/:id | connecté (propriétaire) | Annuler une réservation |
| GET | /users/me/bookings | connecté | Mes réservations |
| GET | /trips/:id/bookings | conducteur (propriétaire) | Passagers d'un trajet |

## Recherche

| Méthode | Route | Accès | Description |
|---|---|---|---|
| GET | /trips/search | public | Recherche multicritère : `from`, `to`, `date`, `priceMax`, `seatsMin`, `minRating`, `sort` |
| GET | /trips/nearby | public | Trajets au départ d'un point (points de départ seulement) : `lat`, `lon`, `radiusKm` (borné), `date`, filtres de `/trips/search` |

## Avis

| Méthode | Route | Accès | Description |
|---|---|---|---|
| POST | /trips/:id/reviews | connecté (participant du trajet) | Noter un conducteur ou un passager |
| GET | /users/:id/reviews | public | Avis reçus par un utilisateur |
| GET | /users/:id/rating | public | Note moyenne |

## Positions (géolocalisation simulée)

| Méthode | Route | Accès | Description |
|---|---|---|---|
| POST | /trips/:id/positions | conducteur (propriétaire) | Enregistrer une position ; le simulateur utilise le jeton du conducteur du trajet |
| GET | /trips/:id/positions/current | participant | Position actuelle |
| GET | /trips/:id/positions/stream | participant | Suivi en direct (Server-Sent Events) : un événement `position` à chaque point reçu |
| GET | /trips/:id/positions | participant | Historique (rejeu), filtre `from`, `to` |
| GET | /trips/:id/progress | participant | Progression en % entre départ et arrivée |
| GET | /trips/live | admin | Véhicules en circulation autour d'un point : `lat`, `lon`, `radiusKm` (borné) |

Suivi en direct (`/trips/:id/positions/stream`), si le suivi par flux est retenu ([AGENTS.md](../../AGENTS.md) §7) :

- Réponse `text/event-stream`, gardée ouverte. Chaque position arrive en événement `position`, sa donnée a les mêmes
  champs que `/positions/current` :

  ```text
  event: position
  data: {"lat":45.8336,"lon":1.2611,"speed":87,"ts":"2026-12-18T17:42:05Z","progress":0.37}
  ```

- Une ligne de commentaire (`: ping`) toutes les 25 s garde la connexion ouverte ; `retry: 5000` règle le délai de
  reconnexion. Le flux ne renvoie pas la position courante à l'ouverture : la lire avec `/positions/current`.
- Redis injoignable : 503 avant l'ouverture du flux. À la fermeture côté client, l'API se désabonne.
- **Jeton** : `EventSource` du navigateur ne peut pas envoyer l'en-tête `Authorization`. À trancher avec le pôle
  Sécurité JWT : lire le flux avec `fetch` (en-tête possible), ou autre moyen d'authentifier la connexion.

## Statistiques

| Méthode | Route | Accès | Description |
|---|---|---|---|
| GET | /stats/routes | connecté | Statistiques agrégées : axes les plus demandés, nombre de trajets, prix moyen, taux de remplissage (aucune donnée personnelle) |

## Conventions

- Codes : 200, 201, 204, 400 (validation), 401 (non authentifié), 403 (rôle insuffisant), 404, 409 (conflit, ex. plus de places), 413 (corps de requête trop gros), 429 (trop de tentatives de connexion), 503 (Redis ne répond pas : la requête est refusée plutôt qu'acceptée sans vérification).
  Le 503 est à concilier avec [bases/seconde-base.md](../bases/seconde-base.md), qui prévoit un mode dégradé quand Redis
  est indisponible : préciser quelles routes refusent (vérification de révocation, limitation des tentatives).
- Droits détaillés route par route : [securite/jwt.md](../securite/jwt.md).
- Erreurs : `{ "error": { "code": "...", "message": "...", "details": ... } }`. `details` est facultatif : il liste par
  exemple les champs invalides d'une erreur de validation (400).
- Pagination des listes : `?limit=` et `?page=` (ou curseur, à décider).
- Les routes fixes sous `/trips` (`/trips/search`, `/trips/nearby`, `/trips/live`) sont déclarées **avant**
  `/trips/:id`, sinon Express les prend pour un identifiant.
- Requête faite aux bases par chaque route : [bases/requetes.md](../bases/requetes.md).
