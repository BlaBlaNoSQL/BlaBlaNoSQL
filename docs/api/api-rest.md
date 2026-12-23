# API REST

Endpoints prévus (préfixe `/api`). Format JSON. Authentification : `Authorization: Bearer <JWT>`.
Rôles : `passager`, `conducteur`, `admin` (voir [securite/jwt.md](../securite/jwt.md)).
Statut : sont implémentés `GET /health`, les cinq routes `/auth`, `POST /trips`, `GET /trips/:id`, `GET /trips/search`
(repli Cassandra), les trois routes de réservation et quatre routes de positions (flux en direct compris). Chaque
section dit ce qui reste à faire.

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
| PUT /trips/:id | Paramètre d'URL `id` (UUID) ; corps partiel ou complet parmi `origin`, `destination`, `departureTime`, `price`, `seatsTotal`, `status`, `options` | 200 : trajet mis à jour | 400, 401, 403 (non propriétaire), 404 `TRIP_NOT_FOUND`, 409 `CONFLICT` (`seatsTotal` inférieur aux places déjà réservées), 503 |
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
- Implémentées : les cinq routes du tableau (Q6 à Q9). `POST /trips`, `PUT /trips/:id` et `GET /users/me/trips` sont
  réservées au conducteur (passager et admin reçoivent 403). Les options absentes à la publication sont renvoyées à
  `null` (non renseignées).
- `PUT /trips/:id` :
  - corps : au moins un champ parmi `origin`, `destination`, `departureTime`, `price`, `seatsTotal`, `status`,
    `options`, avec les mêmes règles qu'à la publication ; `status` parmi les valeurs proposées ci-dessus ; les champs
    inconnus et les champs absents sont écartés. Villes de départ et d'arrivée comparées seulement quand les deux sont
    envoyées : si une seule l'est, le service compare avec la ville enregistrée (même 400, sur `destination`) ;
  - une option absente garde sa valeur ; une option renseignée ne peut pas revenir à `null` ;
  - `seatsLeft` bouge de la même différence que `seatsTotal` ;
  - `status` : seule la valeur est vérifiée. **Aucune règle de passage** d'un statut à l'autre n'est définie (`done` vers
    `planned` est accepté, par exemple), et modifier ou annuler un trajet ne change pas ses réservations : à décider par
    l'équipe.
- `PUT` et `DELETE /trips/:id` : 503 aussi quand le trajet change sans arrêt (5 essais, Q8) : réessayer. Le trajet écrit,
  la réponse est un succès même si une copie n'a pas suivi ([bases/requetes.md](../bases/requetes.md), « Copies de
  Q8 ») : « Mes trajets publiés » ou la recherche peuvent alors montrer l'ancien état, `GET /trips/:id` fait foi.
- `DELETE /trips/:id` : les réservations du trajet restent ; `GET /users/me/bookings` les renvoie avec `trip` à `null`.
- `GET /users/me/trips` : une page peut contenir moins de `limit` trajets et avoir une suite : se fier à `nextCursor`.
- Entrées déjà validées par un middleware de `backend/middlewares/validateTrip.js`, pas encore branché sur une route :
  - `GET /trips/nearby` : `lat`, `lon` et `radiusKm` obligatoires, `radiusKm` supérieur à 0 et au plus 100 km ; mêmes
    filtres facultatifs que `/trips/search` (`date`, `priceMax`, `seatsMin`, `sort`), avec les mêmes refus pour `minRating`,
    `pets`, `smoking`, `luggage`. **À concilier** : le service de recherche MongoDB
    (`backend/services/tripSearch.service.js`) borne `radiusKm` à 50 km (10 km par défaut), le validateur à 100 km.

## Réservations

| Méthode | Route | Accès | Description |
|---|---|---|---|
| POST | /trips/:id/bookings | passager, conducteur | Réserver une place |
| DELETE | /bookings/:id | connecté (propriétaire) | Annuler une réservation |
| GET | /users/me/bookings | connecté | Mes réservations |
| GET | /trips/:id/bookings | conducteur (propriétaire) | Passagers d'un trajet |

Implémentées : `POST /trips/:id/bookings` (Q13), `DELETE /bookings/:id` (Q14) et `GET /users/me/bookings` (Q15) ;
`GET /trips/:id/bookings` reste à faire.
Corps des requêtes et réponses :

| Route | Corps envoyé / paramètres | Réponse | Erreurs |
|---|---|---|---|
| POST /trips/:id/bookings | Paramètre d'URL `id` (UUID du trajet) ; corps `{ seats? }` (entier ≥ 1, 1 par défaut) | 201 : `{ id, tripId, userId, seats, status: "confirmed", createdAt }` | 400 (`VALIDATION_ERROR`), 401, 403 (réserver son propre trajet, ou rôle `admin`), 404 `TRIP_NOT_FOUND` ou `USER_NOT_FOUND`, 409 `TRIP_NOT_PLANNED`, `NO_SEATS_LEFT`, `ALREADY_BOOKED` (déjà une réservation active) ou `BOOKING_CANCELLED` (annulée par le passager pendant qu'elle se faisait), 503 (dont trajet trop demandé : 5 essais épuisés, réessayer) |
| DELETE /bookings/:id | Paramètre d'URL `id` (UUID de la réservation) | 204, aussi pour une réservation déjà annulée | 400 (`VALIDATION_ERROR`), 401, 403 (réservation d'un autre), 404 `BOOKING_NOT_FOUND`, 503 |
| GET /users/me/bookings | Query `limit` (1 à 50, 20 par défaut) et `cursor` (valeur `nextCursor` de la page précédente, 512 caractères au plus) | 200 : `{ items: [{ id, tripId, seats, status, createdAt, trip }], pagination: { limit, nextCursor } }`, plus récentes d'abord ; `trip` a les champs du détail d'un trajet, ou `null` si le trajet a été supprimé | 400 (`limit` ou `cursor` invalide), 401, 503 |

- `POST /trips/:id/bookings` : le conducteur hérite des droits du passager, mais ne peut pas réserver son propre trajet.
  Les champs inconnus du corps sont ignorés. Quand une étape de Q13 échoue de façon certaine, les étapes déjà faites sont
  défaites (la ligne « en attente » de `bookings_by_trip` repasse à `cancelled`, les places sont rendues) avant la réponse
  d'erreur ; un délai dépassé ne défait rien (503), voir [bases/requetes.md](../bases/requetes.md). Un 201 annonce
  toujours une réservation `confirmed` : si le passager l'a annulée pendant qu'elle se faisait, la réponse est 409
  `BOOKING_CANCELLED`. Les copies de `seats_left` (`trips_by_route_date`, `trips_by_driver`) sont écrites juste après la
  prise des places, l'événement `booking.created` après la confirmation : un échec sur l'une ou l'autre est journalisé
  mais ne fait pas échouer la réservation.
- `DELETE /bookings/:id` : tout utilisateur connecté, mais seulement pour sa propre réservation (403 sinon, vérifié par
  le service). Annuler de nouveau répond 204 et termine une annulation coupée (places rendues une seule fois). Publie
  `booking.cancelled`.
- `cursor` est opaque pour le front : le renvoyer tel quel. `nextCursor` vaut `null` sur la dernière page.

Contrat de la route qui reste à faire (requête Q16 de [bases/requetes.md](../bases/requetes.md)) :

| Route | Corps envoyé / paramètres | Réponse | Erreurs |
|---|---|---|---|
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
| GET /trips/nearby | `lat` (obligatoire, -90 à 90), `lon` (obligatoire, -180 à 180), `radiusKm` (obligatoire, nombre > 0 et ≤ 100), `date` (optionnel) et mêmes filtres facultatifs que `/trips/search`, pagination | 200 : même structure que `/trips/search`, avec `distanceKm` depuis le point demandé | 400 (`lat`/`lon` manquants ou hors bornes, `radiusKm` hors bornes), 503 |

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

Implémentées en v0.4 : routes, controller et validation (`middlewares/validateReview.js`) du pôle API, branchés sur le
model et le service du pôle BDD ([socle.md](socle.md)). La validation vérifie les UUID, `rating` (entier de 1 à 5),
`comment` (500 caractères au plus, vide ramené à `null`), `role` (`driver` ou `passenger`) et la pagination
(`limit` de 1 à 50, `cursor`). Aucun code ne fait encore passer un trajet en `done` : d'ici là, seuls les trajets importés
peuvent recevoir des avis.

Qui note qui (décision du 09/12/2026, comme la PR #113 et le front, #104) : seulement le conducteur et un passager,
l'un sur l'autre. Le conducteur note un passager `confirmed` du trajet, un passager `confirmed` note le conducteur ; un
passager ne note pas un autre passager.

Contrat détaillé (v0.4 ; requêtes Q17 à Q19 de [bases/requetes.md](../bases/requetes.md)) :

| Route | Corps envoyé / paramètres | Réponse | Erreurs |
|---|---|---|---|
| POST /trips/:id/reviews | Paramètre d'URL `id` (UUID du trajet) ; corps `{ targetUserId, rating, comment? }` (`rating` entier 1 à 5, `comment` texte borné) | 201 : `{ id, tripId, authorId, targetUserId, authorRole, rating, comment, createdAt }` | 400 (auto-notation ou champ invalide), 401, 403 (auteur non participant au trajet, ou personne notée qui n'est pas sa contrepartie : passager vers passager, conducteur vers non-passager), 404 `TRIP_NOT_FOUND`, 409 `ALREADY_REVIEWED` ou `TRIP_NOT_DONE` (trajet pas encore terminé), 503 |
| GET /users/:id/reviews | Paramètre d'URL `id` (UUID) ; pagination | 200 : `{ items: [{ id, tripId, authorId, authorRole, rating, comment, createdAt }], pagination }` triés par `createdAt DESC` | 400, 404 `USER_NOT_FOUND`, 503 |
| GET /users/:id/rating | Paramètre d'URL `id` (UUID) ; paramètre de requête facultatif `role` (`driver` par défaut, ou `passenger` : note reçue dans ce rôle) | 200 : `{ userId, role, average, count }` (`average: null` si `count === 0` ; `average` et `count`, lus par le front, ne changent pas) | 400 (dont un autre `role`), 404 `USER_NOT_FOUND`, 503 |

Demandes du front au pôle API pour les avis (listées en tête de `frontend/src/services/reviews.service.js`, rien n'est
inventé côté front en attendant) :

- aucune route ne dit quels trajets la personne connectée a déjà notés : le front lit les avis reçus par l'autre
  personne (`GET /users/:id/reviews`, première page seulement) et cherche son `authorId` ;
- un avis donne `authorId` et `authorRole` sans le nom de l'auteur : les écrans écrivent « un passager » ou
  « un conducteur » ;
- `comment` : 500 caractères au plus, comme le formulaire ;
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

Contrat détaillé (v0.4 ; requêtes Q20 à Q25 de [bases/requetes.md](../bases/requetes.md)) :

| Route | Corps envoyé / paramètres | Réponse | Erreurs |
|---|---|---|---|
| POST /trips/:id/positions | Paramètre d'URL `id` (UUID) ; corps `{ lat, lon, speed?, ts? }` (`lat` -90 à 90, `lon` -180 à 180, `speed` ≥ 0 en km/h, `ts` ISO 8601 UTC par défaut maintenant) | 201 : `{ lat, lon, speed, ts, progress }` (`progress` entre 0 et 1) | 400, 401, 403 (non propriétaire du trajet), 404 `TRIP_NOT_FOUND`, 503 |
| GET /trips/:id/positions/current | Paramètre d'URL `id` (UUID) | 200 : `{ lat, lon, speed, ts, progress }` | 400, 401, 403 (non participant), 404 `TRIP_NOT_FOUND` (trajet inconnu) ou `POSITION_NOT_FOUND` (aucune position en direct), 503 |
| GET /trips/:id/positions | Paramètre d'URL `id` (UUID) ; `query` optionnels `from`, `to` (ISO 8601 UTC) | 200 : `{ items: [{ lat, lon, speed, ts }] }` | 400 (`from` > `to`, plage de plus de 7 jours UTC ou format invalide), 401, 403 (non participant), 404 `TRIP_NOT_FOUND`, 503 |
| GET /trips/:id/progress | Paramètre d'URL `id` (UUID) | 200 : `{ tripId, progress }` (`progress` entre 0 et 1, ou `0` avant la première position) | 400, 401, 403 (non participant), 404 `TRIP_NOT_FOUND`, 503 |
| GET /trips/live | `query` `lat`, `lon`, `radiusKm` (obligatoires, bornés) | 200 : `{ items: [{ tripId, lat, lon, speed, ts, progress }] }` | 400, 401, 403 (réservé `admin`), 503 |

- **Implémentées** : `POST /trips/:id/positions`, `GET /trips/:id/positions/current`, `GET /trips/:id/positions` et
  `GET /trips/:id/positions/stream`. `GET /trips/:id/progress` et `GET /trips/live` restent à faire (le front lit la
  progression dans chaque position).
- Participants : le conducteur du trajet et les passagers dont la réservation est `confirmed`. Pas d'accès admin.
- `POST` : `speed` de 0 à 300 km/h, `null` quand il est absent (relu `null` partout, flux compris) ; `ts` avec un
  fuseau (`Z` ou `+01:00`), au plus 1 minute dans le futur, enregistré en UTC.
- Historique sans `to` : jusqu'à maintenant. Sans `from` : depuis la publication du trajet, sur 7 jours UTC au plus.
- Progression calculée **en ligne droite** entre le départ et l'arrivée tant que l'itinéraire routier (`trip_routes`,
  Q27) n'existe pas.
- Position courante : 404 `POSITION_NOT_FOUND` dès que la clé Redis a expiré (10 min sans point), au lieu de relire la
  dernière ligne de l'historique.

Demandes du front au pôle API pour les positions (listées en tête de `frontend/src/services/positions.service.js`) :

- le contrat ne donne que des coordonnées : pas de nom de lieu ni d'heure d'arrivée estimée (maquette 04). Les écrans
  affichent les coordonnées et la vitesse ;
- `GET /positions` : le front lit la première page et trie par `ts` ; `progress` n'y figure pas, il vient de `current` et
  du flux.
- Un trajet passe à `in_progress` puis à `done` à la demande de son conducteur, par `PUT /trips/:id` (champ `status`).
  Aucun passage automatique n'est prévu : à décider avec le pôle API. Tant que le conducteur n'a rien changé, le suivi du front déduit le statut d'un trajet `planned` de ses positions :
  règle et limites dans [frontend/README.md](../../frontend/README.md), section « Règles ».
- Avant le départ (trajet `planned` sans position), le front n'ouvre pas le flux (5 flux ouverts au plus par personne) :
  il lit `/positions/current` toutes les 10 s jusqu'à la première position (détail dans
  [frontend/README.md](../../frontend/README.md), section « Règles »). Un événement, ou le passage à `in_progress`, rendrait
  cette interrogation inutile.

Suivi en direct (`/trips/:id/positions/stream`, implémenté) :

- Réponse `text/event-stream`, gardée ouverte. Chaque position arrive en événement `position`, sa donnée a les mêmes
  champs que `/positions/current` :

  ```text
  event: position
  data: {"lat":45.8336,"lon":1.2611,"speed":87,"ts":"2026-12-18T17:42:05Z","progress":0.37}
  ```

- Une ligne de commentaire (`: ping`) toutes les 25 s garde la connexion ouverte ; `retry: 5000` règle le délai de
  reconnexion. Le flux ne renvoie pas la position courante à l'ouverture : la lire avec `/positions/current`.
- Redis injoignable : 503 avant l'ouverture du flux. À la fermeture côté client, l'API se désabonne.
- Erreurs avant l'ouverture : 400 (UUID invalide), 401, 403 (non participant), 404 `TRIP_NOT_FOUND`, 429 (plus de 5 flux
  ouverts par personne), 503. Le flux se ferme de lui-même à l'expiration du jeton (voir
  [securite/jwt.md](../securite/jwt.md#flux-en-direct-sse)) : le client en rouvre un avec un jeton rafraîchi.
- **Jeton** : `EventSource` du navigateur ne peut pas envoyer l'en-tête `Authorization`. Le front lit donc le flux avec
  `fetch` et l'en-tête `Authorization: Bearer` habituel (choix du pôle React, 09/12/2026) : la route utilise
  `authenticate` comme les autres, sans jeton dans l'URL.
- **Ce que fait le front** : si le flux se coupe (réseau, 429, 503), il se reconnecte après le délai `retry` (1 s au
  moins), doublé à chaque échec de suite jusqu'à 60 s, puis relit la position courante. Il s'arrête sans se reconnecter
  sur 401, 403 et 404, et sur une réponse qui n'est pas `text/event-stream`. Il ignore un événement `position` illisible
  et les événements d'un autre nom.
- **Limite du front** : il ne rafraîchit pas encore le jeton (`POST /auth/refresh`). Quand le flux se ferme à
  l'expiration du jeton, la reconnexion repart avec le même jeton, reçoit 401, et la personne est déconnectée en plein
  suivi.

## Statistiques

| Méthode | Route | Accès | Description |
|---|---|---|---|
| GET | /stats/routes | connecté | Statistiques agrégées : axes les plus demandés, nombre de trajets, prix moyen, taux de remplissage (aucune donnée personnelle) |

Contrat détaillé (à implémenter en v0.4 ; requête Q26 de [bases/requetes.md](../bases/requetes.md)) :

| Route | Paramètres de requête (`query`) | Réponse | Erreurs |
|---|---|---|---|
| GET /stats/routes | `from`, `to` (dates ISO 8601 optionnelles), `limit` (borné côté serveur) | 200 : `{ items: [{ originCity, destinationCity, tripCount, avgPrice, occupancyRate }] }` (aucune donnée personnelle) | 400, 401, 503 |

- **Service prêt, route à faire** : `tripStatsService.routeStats({ from, to, limit })`
  (`backend/services/tripStats.service.js`) ; règles détaillées dans [bases/mongodb.md](../bases/mongodb.md),
  « Statistiques ».
- Départs dans `[from, to)`. Sans `to` : maintenant ; sans `from` : 365 jours avant `to` ; 366 jours au plus. Une date
  seule (`YYYY-MM-DD`) est un jour de Paris, `to` inclus ; une date-heure porte son fuseau. 400 si `from` n'est pas
  avant `to`, si la période est trop longue ou une date invalide.
- `limit` : 10 par défaut, ramené entre 1 et 50. Tri par `tripCount` décroissant. `avgPrice` arrondi au centime,
  `occupancyRate` (places prises / places offertes) entre 0 et 1, à 3 décimales. Trajets supprimés exclus.

## Conventions

- Codes : 200, 201, 204, 400 (validation), 401 (non authentifié), 403 (rôle insuffisant), 404, 409 (conflit, ex. plus de places), 413 (corps de requête trop gros), 429 (trop de tentatives de connexion, ou plus de 5 flux en direct ouverts par personne), 503 (Cassandra, Redis ou MongoDB ne répond pas : la requête est refusée plutôt qu'acceptée sans vérification).
  Le 503 est à concilier avec [bases/seconde-base.md](../bases/seconde-base.md), qui prévoit un mode dégradé quand Redis
  est indisponible : préciser quelles routes refusent (vérification de révocation, limitation des tentatives).
- Droits détaillés route par route : [securite/jwt.md](../securite/jwt.md).
- Erreurs : `{ "error": { "code": "...", "message": "...", "details": ... } }`. `details` est facultatif : il liste par
  exemple les champs invalides d'une erreur de validation (400).
- Pagination des listes : en l'état du code, par curseur (choix à confirmer, AGENTS.md §7). `?limit=` (entier de 1 à 50,
  20 par défaut) et `?cursor=` (valeur `nextCursor` de la page précédente, texte hexadécimal d'au plus 512 caractères) ;
  la réponse porte `pagination: { limit, nextCursor }`, `nextCursor` valant `null` sur la dernière page. Un `limit` ou un
  `cursor` invalide, ou répété (`?limit=1&limit=2`), répond 400. Un seul middleware, `validatePagination`
  (`backend/middlewares/validate.js`), sert `GET /users/me/bookings` et `GET /users/me/trips`. La recherche n'est pas
  encore paginée.
- Les routes fixes sous `/trips` (`/trips/search`, `/trips/nearby`, `/trips/live`) sont déclarées **avant**
  `/trips/:id`, sinon Express les prend pour un identifiant.
- Requête faite aux bases par chaque route : [bases/requetes.md](../bases/requetes.md).
