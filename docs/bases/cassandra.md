# Base principale : Cassandra

Règle de modélisation : une table par requête, la clé de partition se déduit de la requête. Pas de jointure, la dénormalisation est assumée.
Propositions de départ, à valider par l'Architecte NoSQL et le Responsable base principale.

## Keyspace

Le schéma vit dans [database/schema.cql](../../database/schema.cql), rejouable (`IF NOT EXISTS` partout).

```cql
CREATE KEYSPACE IF NOT EXISTS blablanosql
  WITH replication = {'class': 'NetworkTopologyStrategy', 'datacenter1': 1};
```

- **`NetworkTopologyStrategy`** dès le départ : c'est la seule stratégie qui règle la réplication par datacenter, donc
  on passe à plusieurs nœuds ou à deux DC par un simple `ALTER KEYSPACE`, sans recréer les tables.
- **En local : `datacenter1`, facteur 1.** Un seul nœud, dans le datacenter par défaut de Cassandra (le même nom que
  `CASSANDRA_LOCAL_DC` dans `.env.example`). Avec un facteur 3 sur un seul nœud, `LOCAL_QUORUM` et les transactions
  légères échoueraient faute de réplicas.
- **Cible** : 3 réplicas par datacenter (`LOCAL_QUORUM` tolère alors une panne par DC), et un second DC si le périmètre
  à deux datacenters est retenu (point encore à décider, voir [architecture](../architecture/architecture.md)).

## Requêtes à couvrir

| # | Requête | Table |
|---|---|---|
| Q1 | Connexion par email | users_by_email |
| Q2 | Profil par id | users |
| Q3 | Recherche de trajets par départ, destination, date | trips_by_route_date |
| Q4 | Détail d'un trajet | trips |
| Q5 | Trajets d'un conducteur | trips_by_driver |
| Q6 | Réservations d'un passager | bookings_by_user |
| Q7 | Passagers d'un trajet | bookings_by_trip |
| Q8 | Avis reçus par un utilisateur | reviews_by_user |
| Q9 | Position actuelle d'un trajet | positions_by_trip (dernière ligne) |
| Q10 | Historique des positions pour le rejeu | positions_by_trip |

## Tables proposées

| Table | Clé de partition | Clustering | Colonnes principales |
|---|---|---|---|
| users | user_id | | email, password_hash, role, name, created_at |
| users_by_email | email | | user_id, password_hash, role |
| trips | trip_id | | driver_id, origin, destination, departure_time, price, seats_total, seats_left, status |
| trips_by_route_date | (origin_city, destination_city, day) | departure_time ASC, trip_id | driver_id, price, seats_left, driver_rating |
| trips_by_driver | driver_id | departure_time DESC, trip_id | origin, destination, status |
| bookings_by_trip | trip_id | user_id | seats, status, created_at |
| bookings_by_user | user_id | created_at DESC, booking_id | trip_id, seats, status |
| reviews_by_user | target_user_id | created_at DESC, review_id | author_id, trip_id, rating, comment, author_role |
| positions_by_trip | (trip_id, day) | ts DESC | lat, lon, speed |

## Tables créées

Tables présentes dans `database/schema.cql`. Les autres arrivent avec les versions suivantes.

### `users` (Q2) et `users_by_email` (Q1)

| Table | Colonne | Type | Rôle |
|---|---|---|---|
| users | user_id | uuid | Clé de partition |
| users | email | text | |
| users | password_hash | text | Mot de passe haché, jamais en clair |
| users | role | text | Rôle JWT (voir [securite/jwt.md](../securite/jwt.md)) |
| users | name | text | |
| users | created_at | timestamp | |
| users_by_email | email | text | Clé de partition |
| users_by_email | user_id | uuid | |
| users_by_email | password_hash | text | |
| users_by_email | role | text | |

- **Deux tables pour deux requêtes** : le profil se lit par `user_id`, la connexion par `email`. Sans la seconde table,
  la connexion demanderait un index secondaire ou `ALLOW FILTERING`.
- **Clé de partition simple, sans clustering** : une ligne par partition, donc des partitions bornées et un accès direct
  par clé.
- **`users_by_email` porte `password_hash` et `role`** : la connexion se fait en une seule lecture, sans relire `users`.
- **Unicité de l'email** : à l'inscription, `INSERT INTO users_by_email … IF NOT EXISTS` (transaction légère), puis
  écriture de `users`. Une transaction légère ne se mélange pas à un `BATCH` sur plusieurs partitions : les deux
  écritures se suivent, la première décide.
- **Cohérence** : `LOCAL_QUORUM` en lecture et en écriture (authentification).
- **Compaction `LeveledCompactionStrategy`** : tables lues bien plus souvent qu'écrites.

## Choix à documenter

- Positions : la partition `(trip_id, day)` borne la taille des partitions ; TTL éventuel pour limiter l'historique.
- Places restantes : `seats_left` mis à jour avec une transaction légère (`IF seats_left > 0`) ou compteur séparé. Décision à prendre.
- Recherche multicritère (prix, note, rayon) : servie par la copie MongoDB `trips_search` (voir [architecture/analyse-bdd.md](../architecture/analyse-bdd.md)) ; `trips_by_route_date` reste la recherche de repli si MongoDB est indisponible.
- Cohérence : `LOCAL_QUORUM` pour réservations et utilisateurs, `ONE` pour positions.
- Volumétrie cible et jeu de données : à renseigner (source open data / génération), script d'import dans `scripts/`, seed dans `database/`.
