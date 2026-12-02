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
| users | user_id | | email, role, name, created_at |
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
| users | role | text | Copie d'affichage du rôle |
| users | name | text | |
| users | created_at | timestamp | |
| users_by_email | email | text | Clé de partition, normalisée (trim + minuscules) |
| users_by_email | user_id | uuid | |
| users_by_email | password_hash | text | Mot de passe haché, jamais en clair |
| users_by_email | role | text | Rôle JWT, fait foi (voir [securite/jwt.md](../securite/jwt.md)) |

- **Deux tables pour deux requêtes** : le profil se lit par `user_id`, la connexion par `email`. Sans la seconde table,
  la connexion demanderait un index secondaire ou `ALLOW FILTERING`.
- **Clé de partition simple, sans clustering** : une ligne par partition, donc des partitions bornées et un accès direct
  par clé.
- **`users_by_email` porte `password_hash` et `role`** : la connexion se fait en une seule lecture, sans relire `users`.
- **Le mot de passe n'existe qu'à un endroit** : `password_hash` est dans `users_by_email` seulement. Q2 n'en a pas
  besoin, et une seule copie ne peut pas diverger.
- **`role` est en double, `users_by_email` fait foi** : c'est la table lue à la connexion, donc celle dont le JWT tire
  le rôle. `users.role` est une copie pour l'affichage du profil.
- **Email normalisé** : l'API applique `trim` puis minuscules à l'email **avant toute écriture et toute lecture**.
  L'email est la clé de partition : sans cela, `Alice@x.fr` et `alice@x.fr` seraient deux comptes, et la connexion
  échouerait dès que la casse saisie change.
- **Compaction `LeveledCompactionStrategy`** : tables lues bien plus souvent qu'écrites.

#### Écritures (à appliquer par le pôle API)

Règle : **toute écriture sur `users_by_email` est une transaction légère** (`IF NOT EXISTS`, `IF user_id = ?`), jamais
une écriture simple. Mélanger les deux sur une même ligne donne des résultats imprévisibles (les horodatages de Paxos
et ceux des écritures classiques ne se comparent pas) : par exemple, une suppression simple pourrait effacer une
réinscription faite au même moment.

> **Écart à signaler.** [database/AGENTS.md](../../database/AGENTS.md) §1 demande un `BATCH` logué quand une donnée est
> écrite dans plusieurs tables. Il ne s'applique pas à ce couple de tables : une transaction légère ne peut pas entrer
> dans un `BATCH` qui touche plusieurs partitions. Les écritures se suivent donc, dans un ordre choisi pour qu'un échec
> au milieu ne laisse rien de bloquant. La règle de `database/AGENTS.md` reste à compléter par le responsable du pôle.

| Opération | Ordre des écritures | Si la suite échoue |
|---|---|---|
| Inscription | 1. `INSERT INTO users` avec un `user_id` neuf. 2. `INSERT INTO users_by_email … IF NOT EXISTS` | Étape 2 refusée (email pris) ou en erreur : supprimer la ligne de `users`. Si l'API plante entre les deux, il reste une ligne `users` que personne ne peut atteindre (la connexion passe par l'email) : l'email reste libre, l'utilisateur se réinscrit. |
| Changement de mot de passe | `UPDATE users_by_email SET password_hash = ? WHERE email = ? IF user_id = ?` | Une seule écriture : rien à reprendre. |
| Changement de rôle | 1. `UPDATE users_by_email SET role = ? … IF user_id = ?`. 2. `UPDATE users SET role = ?` | Rejouer l'étape 2 (idempotente). En attendant, seul l'affichage du profil est en retard : le JWT suit déjà le nouveau rôle. |
| Changement d'email | 1. `INSERT` du nouvel email `IF NOT EXISTS`. 2. `UPDATE users SET email = ?`. 3. `DELETE` de l'ancien email `IF user_id = ?` | Rejouer les étapes 2 et 3 (idempotentes). En attendant, les deux emails ouvrent le même compte. |
| Suppression du compte | 1. `DELETE FROM users_by_email … IF user_id = ?`. 2. `DELETE FROM users` | Rejouer l'étape 2 (idempotente). La connexion est déjà impossible. |

L'inscription écrit `users` **avant** la transaction légère : ainsi, c'est la dernière écriture qui valide le compte,
et un échec ne peut jamais laisser un email réservé sans profil.

#### Cohérence

- **Lectures et écritures simples** : `LOCAL_QUORUM` (authentification).
- **Transactions légères** : niveau sériel **`SERIAL`** (la valeur par défaut du driver, à ne pas passer en
  `LOCAL_SERIAL`). Avec `LOCAL_SERIAL` et deux datacenters, deux inscriptions simultanées du même email dans deux DC
  pourraient réussir toutes les deux. Contrepartie assumée : avec deux DC, une inscription a besoin d'une majorité de
  réplicas tous DC confondus, donc elle est refusée si le lien entre DC est coupé. L'unicité de l'email prime, et les
  inscriptions sont rares. Sur un seul DC, les deux niveaux sont équivalents.

## Choix à documenter

- Positions : la partition `(trip_id, day)` borne la taille des partitions ; TTL éventuel pour limiter l'historique.
- Places restantes : `seats_left` mis à jour avec une transaction légère (`IF seats_left > 0`) ou compteur séparé. Décision à prendre.
- Recherche multicritère (prix, note, rayon) : servie par la copie MongoDB `trips_search` (voir [architecture/analyse-bdd.md](../architecture/analyse-bdd.md)) ; `trips_by_route_date` reste la recherche de repli si MongoDB est indisponible.
- Cohérence : `LOCAL_QUORUM` pour réservations et utilisateurs, `ONE` pour positions.
- Volumétrie cible et jeu de données : à renseigner (source open data / génération), script d'import dans `scripts/`, seed dans `database/`.
