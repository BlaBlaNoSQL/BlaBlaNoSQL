# API REST

Endpoints prévus (préfixe `/api`). Format JSON. Authentification : `Authorization: Bearer <JWT>`.
Rôles : `passager`, `conducteur`, `admin` (voir [securite/jwt.md](../securite/jwt.md)).
Statut : tous à implémenter.

## État du service

| Méthode | Route | Accès | Description |
|---|---|---|---|
| GET | /health | public | État de l'API et des trois bases (Cassandra, Redis, MongoDB), sans détail technique |

- Chemin complet `GET /api/health`, comme prévu dans [equipe/versions.md](../equipe/versions.md). La PR #43 sert pour
  l'instant `/health` hors préfixe et sans interroger les bases : la première des deux PR fusionnée fixe le chemin, la
  seconde s'aligne et garde une seule section pour cette route.
- La route est publique et interroge les trois bases : son résultat est gardé en mémoire quelques secondes, pour qu'un
  appel répété ne charge pas les bases.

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
| GET | /trips/nearby | public | Trajets au départ d'un point : `lat`, `lon`, `radiusKm` (borné), `date`, filtres de `/trips/search` |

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
| GET | /trips/live | connecté | Véhicules en circulation autour d'un point : `lat`, `lon`, `radiusKm` (borné) |

## Statistiques

| Méthode | Route | Accès | Description |
|---|---|---|---|
| GET | /stats/routes | admin | Axes les plus demandés : nombre de trajets, prix moyen, taux de remplissage |

## Conventions

- Codes : 200, 201, 204, 400 (validation), 401 (non authentifié), 403 (rôle insuffisant), 404, 409 (conflit, ex. plus de places).
- Erreurs : `{ "error": { "code": "...", "message": "..." } }`.
- Pagination des listes : `?limit=` et `?page=` (ou curseur, à décider).
- Les routes fixes sous `/trips` (`/trips/search`, `/trips/nearby`, `/trips/live`) sont déclarées **avant**
  `/trips/:id`, sinon Express les prend pour un identifiant.
- Requête faite aux bases par chaque route : [bases/requetes.md](../bases/requetes.md).
