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
| POST /auth/register | `{ firstName, lastName, email, password, role }` | 201 : le profil (comme `/auth/me`) | 400 (champ invalide, détail par champ dans `error.details`), 409 `EMAIL_TAKEN`, 503 |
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

Contrat détaillé (v0.3 ; requêtes Q6 à Q9 de [bases/requetes.md](../bases/requetes.md)) :

| Route | Corps envoyé / paramètres | Réponse | Erreurs |
|---|---|---|---|
| POST /trips | `{ origin: { city, lat, lon }, destination: { city, lat, lon }, departureTime, price, seatsTotal, options?: { pets, smoking, luggage } }` | 201 : `{ id, driverId, origin, destination, departureTime, price, seatsTotal, seatsLeft, status, options, createdAt }` | 400 (`VALIDATION_ERROR`, détail par champ dans `error.details`), 401, 403, 503 |
| GET /trips/:id | Paramètre d'URL `id` (UUID) | 200 : détail du trajet (mêmes champs que `POST /trips`) | 400 (UUID invalide), 404 `TRIP_NOT_FOUND`, 503 |
| PUT /trips/:id | Paramètre d'URL `id` (UUID) ; corps partiel ou complet parmi `origin`, `destination`, `departureTime`, `price`, `seatsTotal`, `status`, `options` | 200 : trajet mis à jour | 400, 401, 403 (non propriétaire), 404 `TRIP_NOT_FOUND`, 409 (ex. `seatsTotal` inférieur aux places déjà réservées), 503 |
| DELETE /trips/:id | Paramètre d'URL `id` (UUID) | 204 (aucun corps) | 400, 401, 403 (ni propriétaire ni admin), 404 `TRIP_NOT_FOUND`, 503 |
| GET /users/me/trips | Paramètres de pagination (voir Conventions) | 200 : `{ items: [{ id, originCity, destinationCity, departureTime, price, seatsTotal, seatsLeft, status }], pagination }` triés par `departureTime DESC` | 400, 401, 403, 503 |

- Validation : `city` (1 à 100 caractères, au moins une lettre latine ou un chiffre), ville d'arrivée différente de la
  ville de départ (comparées sur leur clé normalisée), `lat` entre -90 et 90, `lon` entre -180 et 180 (WGS 84),
  `departureTime` en ISO 8601 UTC, date et heure qui existent (`2099-02-30` refusé), dans le futur à la publication,
  `price` nombre de 0 à 1000 avec au plus 2 décimales (converti depuis `BigDecimal` Cassandra), `seatsTotal` entier de 1
  à 8 (`seatsLeft` initialisé à `seatsTotal`), `options.pets` et `options.smoking` booléens, `options.luggage` parmi
  `small`, `medium`, `large`. Les champs inconnus sont ignorés.
- Valeurs proposées pour `status` : `planned`, `in_progress`, `done`, `cancelled` (voir
  [bases/cassandra.md](../bases/cassandra.md) et [bases/mongodb.md](../bases/mongodb.md), liste définitive à confirmer
  entre le pôle API et le pôle BDD).
- Implémentées : `POST /trips` (Q6, conducteur seulement : passager et admin reçoivent 403) et `GET /trips/:id` (Q7).
  Les options absentes à la publication sont renvoyées à `null` (non renseignées). `PUT`, `DELETE` et
  `GET /users/me/trips` restent à faire.

## Réservations

| Méthode | Route | Accès | Description |
|---|---|---|---|
| POST | /trips/:id/bookings | passager, conducteur | Réserver une place |
| DELETE | /bookings/:id | connecté (propriétaire) | Annuler une réservation |
| GET | /users/me/bookings | connecté | Mes réservations |
| GET | /trips/:id/bookings | conducteur (propriétaire) | Passagers d'un trajet |

Contrat détaillé (à implémenter en v0.3 ; requêtes Q13 à Q16 de [bases/requetes.md](../bases/requetes.md)) :

| Route | Corps envoyé / paramètres | Réponse | Erreurs |
|---|---|---|---|
| POST /trips/:id/bookings | Paramètre d'URL `id` (UUID du trajet) ; corps optionnel `{ seats }` (entier ≥ 1, `1` par défaut) | 201 : `{ id, tripId, userId, seats, status, createdAt }` (`status: "confirmed"`) | 400, 401, 403 (réservation de son propre trajet), 404 `TRIP_NOT_FOUND`, 409 (`ALREADY_BOOKED`, `NO_SEATS_LEFT` ou trajet non `planned`), 503 |
| DELETE /bookings/:id | Paramètre d'URL `id` (UUID de la réservation) | 204 (annulation idempotente : renvoie aussi 204 si déjà `cancelled`) | 400, 401, 403 (non propriétaire), 404 `BOOKING_NOT_FOUND`, 503 |
| GET /users/me/bookings | Paramètres de pagination (voir Conventions) | 200 : `{ items: [{ id, tripId, seats, status, createdAt, trip }], pagination }` triés par `createdAt DESC` (`trip` peut être `null` si le trajet a été supprimé) | 400, 401, 503 |
| GET /trips/:id/bookings | Paramètre d'URL `id` (UUID du trajet) | 200 : `{ items: [{ bookingId, userId, firstName, lastName, seats, createdAt }] }` (réservations `confirmed` uniquement, **sans l'e-mail**) | 400, 401, 403 (non propriétaire du trajet ; pas d'accès admin), 404 `TRIP_NOT_FOUND`, 503 |

- Une seule réservation active par passager et par trajet : si le passager annule puis réserve de nouveau, la ligne
  `bookings_by_trip` est réutilisée (Q13).
- Les places restantes sont mises à jour par transaction légère sur `trips.seats_left` (décision du 04/12/2026).

## Recherche

| Méthode | Route | Accès | Description |
|---|---|---|---|
| GET | /trips/search | public | Recherche multicritère : `from`, `to`, `date`, `priceMax`, `seatsMin`, `minRating`, `sort` |
| GET | /trips/nearby | public | Trajets au départ d'un point (points de départ seulement) : `lat`, `lon`, `radiusKm` (borné), `date`, filtres de `/trips/search` |

Contrat détaillé (v0.3 ; requêtes Q10 à Q12 de [bases/requetes.md](../bases/requetes.md)) :

| Route | Paramètres de requête (`query`) | Réponse | Erreurs |
|---|---|---|---|
| GET /trips/search | `from` (ville de départ), `to` (ville d'arrivée), `date` (`YYYY-MM-DD`, heure de Paris), `priceMax` (nombre ≥ 0), `seatsMin` (entier ≥ 1), `minRating` (nombre 0 à 5), `pets` (`true`/`false`), `smoking` (`true`/`false`), `luggage` (`small`/`medium`/`large`), `sort` (`departureTime`, `price`, `rating`), pagination | 200 : `{ items: [{ id, origin, destination, departureTime, price, seatsTotal, seatsLeft, status, driver: { id, name, rating, ratingCount }, options }], pagination }` | 400 (paramètre invalide), 503 |
| GET /trips/nearby | `lat` (obligatoire, -90 à 90), `lon` (obligatoire, -180 à 180), `radiusKm` (nombre > 0, borné côté serveur), `date` (optionnel) et mêmes filtres facultatifs que `/trips/search`, pagination | 200 : même structure que `/trips/search`, avec `distanceKm` depuis le point demandé | 400 (`lat`/`lon` manquants ou hors bornes, `radiusKm` hors bornes), 503 |

- Service nominal sur MongoDB `trips_search` (cache Redis 60 s pour `/trips/search`). Si MongoDB est indisponible,
  `/trips/search` peut basculer en mode dégradé sur Cassandra `trips_by_route_date` (Q10, sur `from` + `to` + `date`
  uniquement, sans note conducteur). `/trips/nearby` renvoie 503 si MongoDB est indisponible.
- **État actuel (v0.3, en attendant MongoDB)** : `/trips/search` est servie seulement par la recherche de repli
  Cassandra (Q10). Paramètres acceptés : `from`, `to`, `date` (obligatoires), `priceMax`, `seatsMin`, `sort`
  (`departureTime` par défaut, ou `price`). `minRating`, `pets`, `smoking`, `luggage` et `sort=rating` répondent 400
  (« Not supported yet ») au lieu d'être ignorés en silence. Chaque résultat est complété par une lecture de `trips`
  (Q7, 50 lectures au plus) : la réponse suit le contrat ci-dessus (`origin` et `destination` avec `lat` et `lon`,
  `seatsTotal`, `status`, `options`), sauf `driver`, réduit à `{ id }` (ni nom ni note pour l'instant). Seuls les
  trajets `planned` et pas encore partis sont renvoyés. Pas de `pagination` (à décider, AGENTS.md §7) : au plus
  50 trajets. `/trips/nearby` n'est pas implémentée.

## Avis

| Méthode | Route | Accès | Description |
|---|---|---|---|
| POST | /trips/:id/reviews | connecté (participant du trajet) | Noter un conducteur ou un passager |
| GET | /users/:id/reviews | public | Avis reçus par un utilisateur |
| GET | /users/:id/rating | public | Note moyenne |

Contrat détaillé (à implémenter en v0.4 ; requêtes Q17 à Q19 de [bases/requetes.md](../bases/requetes.md)) :

| Route | Corps envoyé / paramètres | Réponse | Erreurs |
|---|---|---|---|
| POST /trips/:id/reviews | Paramètre d'URL `id` (UUID du trajet) ; corps `{ targetUserId, rating, comment? }` (`rating` entier 1 à 5, `comment` texte borné) | 201 : `{ id, tripId, authorId, targetUserId, authorRole, rating, comment, createdAt }` | 400 (auto-notation ou champ invalide), 401, 403 (non participant au trajet), 404 `TRIP_NOT_FOUND`, 409 `ALREADY_REVIEWED`, 503 |
| GET /users/:id/reviews | Paramètre d'URL `id` (UUID) ; pagination | 200 : `{ items: [{ id, tripId, authorId, authorRole, rating, comment, createdAt }], pagination }` triés par `createdAt DESC` | 400, 404 `USER_NOT_FOUND`, 503 |
| GET /users/:id/rating | Paramètre d'URL `id` (UUID) | 200 : `{ userId, average, count }` (`average: null` si `count === 0`) | 400, 404 `USER_NOT_FOUND`, 503 |

Demandes du front au pôle API pour les avis (listées en tête de `frontend/src/services/reviews.service.js`, rien n'est
inventé côté front en attendant) :

- aucune route ne dit quels trajets la personne connectée a déjà notés : le front lit les avis reçus par l'autre
  personne (`GET /users/:id/reviews`, première page seulement) et cherche son `authorId` ;
- un avis donne `authorId` et `authorRole` sans le nom de l'auteur : les écrans écrivent « un passager » ou
  « un conducteur » ;
- la longueur maximale de `comment` n'est pas donnée : le formulaire s'arrête à 500 caractères ;
- à partir de quand un trajet peut être noté n'est pas dit : le front ne l'offre que pour un trajet au statut `done`
  (un trajet resté `planned` après son heure de départ n'a peut-être jamais eu lieu). Il faut donc que l'API passe les
  trajets à `done`.

## Positions (géolocalisation simulée)

| Méthode | Route | Accès | Description |
|---|---|---|---|
| POST | /trips/:id/positions | conducteur (propriétaire) | Enregistrer une position ; le simulateur utilise le jeton du conducteur du trajet |
| GET | /trips/:id/positions/current | participant | Position actuelle |
| GET | /trips/:id/positions/stream | participant | Suivi en direct (Server-Sent Events) : un événement `position` à chaque point reçu |
| GET | /trips/:id/positions | participant | Historique (rejeu), filtre `from`, `to` |
| GET | /trips/:id/progress | participant | Progression en % entre départ et arrivée |
| GET | /trips/live | admin | Véhicules en circulation autour d'un point : `lat`, `lon`, `radiusKm` (borné) |

Contrat détaillé (à implémenter en v0.4 ; requêtes Q20 à Q25 de [bases/requetes.md](../bases/requetes.md)) :

| Route | Corps envoyé / paramètres | Réponse | Erreurs |
|---|---|---|---|
| POST /trips/:id/positions | Paramètre d'URL `id` (UUID) ; corps `{ lat, lon, speed?, ts? }` (`lat` -90 à 90, `lon` -180 à 180, `speed` ≥ 0 en km/h, `ts` ISO 8601 UTC par défaut maintenant) | 201 : `{ lat, lon, speed, ts, progress }` (`progress` entre 0 et 1) | 400, 401, 403 (non propriétaire du trajet), 404 `TRIP_NOT_FOUND`, 503 |
| GET /trips/:id/positions/current | Paramètre d'URL `id` (UUID) | 200 : `{ lat, lon, speed, ts, progress }` | 400, 401, 403 (non participant), 404 (trajet ou aucune position enregistrée), 503 |
| GET /trips/:id/positions | Paramètre d'URL `id` (UUID) ; `query` optionnels `from`, `to` (ISO 8601 UTC) | 200 : `{ items: [{ lat, lon, speed, ts }] }` | 400 (`from` > `to` ou format invalide), 401, 403 (non participant), 404 `TRIP_NOT_FOUND`, 503 |
| GET /trips/:id/progress | Paramètre d'URL `id` (UUID) | 200 : `{ tripId, progress }` (`progress` entre 0 et 1, ou `0` avant la première position) | 400, 401, 403 (non participant), 404 `TRIP_NOT_FOUND`, 503 |
| GET /trips/live | `query` `lat`, `lon`, `radiusKm` (obligatoires, bornés) | 200 : `{ items: [{ tripId, lat, lon, speed, ts, progress }] }` | 400, 401, 403 (réservé `admin`), 503 |

Demandes du front au pôle API pour les positions (listées en tête de `frontend/src/services/positions.service.js`) :

- `GET /positions/current` répond 404 pour un trajet inconnu (`TRIP_NOT_FOUND`) comme pour un trajet sans position : le
  front les distingue par l'absence du code `TRIP_NOT_FOUND`. Un code propre (par exemple `NO_POSITION`) serait plus sûr ;
- le contrat ne donne que des coordonnées : pas de nom de lieu ni d'heure d'arrivée estimée (maquette 04). Les écrans
  affichent les coordonnées et la vitesse ;
- `GET /positions` : le front lit la première page et trie par `ts` ; `progress` n'y figure pas, il vient de `current` et
  du flux.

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
  **Proposition du pôle React, à valider par les pôles Sécurité JWT et API** (non inscrite dans
  [decisions.md](../decisions.md)) : lire le flux avec `fetch` et l'en-tête `Authorization: Bearer` habituel. Le front
  (`frontend/src/services/sse.js`) le fait déjà ; si l'équipe retient un autre moyen, il est à adapter.
- **Jeton de 15 minutes** : le flux est ouvert avec le jeton du moment, et chaque reconnexion relit le jeton courant.
  Tant que le front ne renouvelle pas le jeton (`POST /auth/refresh`), une reconnexion après 15 minutes reçoit 401 et
  la personne est déconnectée en plein suivi. À dire par le pôle API : le flux est-il fermé à l'expiration du jeton
  ouvert, ou laissé ouvert jusqu'à la coupure ?
- **Ce que fait le front** : si le flux se coupe (réseau, 503), il se reconnecte après le délai `retry` (1 s au moins),
  doublé à chaque échec de suite jusqu'à 60 s, puis relit la position courante. Il s'arrête sans se reconnecter sur 401,
  403 et 404, et sur une réponse qui n'est pas `text/event-stream`. Il ignore un événement `position` illisible
  et les événements d'un autre nom.

## Statistiques

| Méthode | Route | Accès | Description |
|---|---|---|---|
| GET | /stats/routes | connecté | Statistiques agrégées : axes les plus demandés, nombre de trajets, prix moyen, taux de remplissage (aucune donnée personnelle) |

Contrat détaillé (à implémenter en v0.4 ; requête Q26 de [bases/requetes.md](../bases/requetes.md)) :

| Route | Paramètres de requête (`query`) | Réponse | Erreurs |
|---|---|---|---|
| GET /stats/routes | `from`, `to` (dates ISO 8601 optionnelles), `limit` (borné côté serveur) | 200 : `{ items: [{ originCity, destinationCity, tripCount, avgPrice, occupancyRate }] }` (aucune donnée personnelle) | 400, 401, 503 |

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
