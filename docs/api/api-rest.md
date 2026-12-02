# API REST

Endpoints prévus (préfixe `/api`). Format JSON. Authentification : `Authorization: Bearer <JWT>`.
Rôles : `passager`, `conducteur`, `admin` (voir [securite/jwt.md](../securite/jwt.md)).
Statut : tous à implémenter.

## Authentification

| Méthode | Route | Accès | Description |
|---|---|---|---|
| POST | /auth/register | public | Inscription |
| POST | /auth/login | public | Connexion, retourne le JWT |
| GET | /auth/me | connecté | Profil de l'utilisateur courant |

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
| POST | /trips/:id/bookings | passager | Réserver une place |
| DELETE | /bookings/:id | passager (propriétaire) | Annuler une réservation |
| GET | /users/me/bookings | passager | Mes réservations |
| GET | /trips/:id/bookings | conducteur (propriétaire) | Passagers d'un trajet |

## Recherche

| Méthode | Route | Accès | Description |
|---|---|---|---|
| GET | /trips/search | public | Recherche multicritère : `from`, `to`, `date`, `priceMax`, `seatsMin`, `minRating`, `sort` |

## Avis

| Méthode | Route | Accès | Description |
|---|---|---|---|
| POST | /trips/:id/reviews | connecté (participant du trajet) | Noter un conducteur ou un passager |
| GET | /users/:id/reviews | public | Avis reçus par un utilisateur |
| GET | /users/:id/rating | public | Note moyenne |

## Positions (géolocalisation simulée)

| Méthode | Route | Accès | Description |
|---|---|---|---|
| POST | /trips/:id/positions | conducteur, simulateur | Enregistrer une position |
| GET | /trips/:id/positions/current | participant | Position actuelle |
| GET | /trips/:id/positions | participant | Historique (rejeu), filtre `from`, `to` |
| GET | /trips/:id/progress | participant | Progression en % entre départ et arrivée |

## Routes proposées par le pôle Bases de données

**À valider par le pôle API** : chaque route ci-dessous correspond à une requête de
[bases/requetes.md](../bases/requetes.md). Une route acceptée rejoint sa section ci-dessus ; une route refusée est
retirée ici et dans `requetes.md`.

| Méthode | Route | Accès | Description | Requête | Version |
|---|---|---|---|---|---|
| GET | /health | public | État de l'API et des trois bases (Cassandra, Redis, MongoDB), sans détail technique | Q0 | v0.1 |
| GET | /trips/nearby | public | Trajets au départ d'un point : `lat`, `lon`, `radiusKm` (borné), `date`, filtres de `/trips/search` | Q12 | v0.3 |
| GET | /trips/live | connecté | Véhicules en circulation autour d'un point : `lat`, `lon`, `radiusKm` (borné) | Q25 | v0.4 |
| GET | /stats/routes | admin | Axes les plus demandés : nombre de trajets, prix moyen, taux de remplissage | Q26 | v0.4 |

## Conventions

- Codes : 200, 201, 204, 400 (validation), 401 (non authentifié), 403 (rôle insuffisant), 404, 409 (conflit, ex. plus de places).
- Erreurs : `{ "error": { "code": "...", "message": "..." } }`.
- Pagination des listes : `?limit=` et `?page=` (ou curseur, à décider).
