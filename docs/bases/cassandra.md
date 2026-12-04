# Base principale : Cassandra

Règle de modélisation : une table par requête, la clé de partition se déduit de la requête. Pas de jointure, la dénormalisation est assumée.
Propositions de départ, à valider par l'Architecte NoSQL et le Responsable base principale.

## Keyspace

Le keyspace est créé par le service `cassandra-init` de `docker-compose.yml`
([database/docker/cassandra-init.sh](../../database/docker/cassandra-init.sh)), qui y rattache aussi les droits du
compte de l'API. Les tables sont dans [database/schema.cql](../../database/schema.cql), rejouable (`IF NOT EXISTS`
partout), à lancer avec le compte d'administration : le compte de l'API n'a pas le droit de créer de tables.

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
| users | user_id | | email, pending_email, role, first_name, last_name, created_at |
| users_by_email | email | | user_id, password_hash, role, status |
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
| users | pending_email | text | Nouvel email pendant un changement d'email, vide sinon |
| users | role | text | Copie d'affichage du rôle |
| users | first_name | text | Prénom |
| users | last_name | text | Nom |
| users | created_at | timestamp | |
| users | name | text | **Bases créées avant les colonnes `first_name` / `last_name` seulement** : ancien nom complet, plus lu ni écrit, à retirer à la main (voir « Prénom et nom ») |
| users_by_email | email | text | Clé de partition, normalisée (trim + minuscules) |
| users_by_email | user_id | uuid | |
| users_by_email | password_hash | text | Mot de passe haché, jamais en clair |
| users_by_email | role | text | Rôle JWT, fait foi (voir [securite/jwt.md](../securite/jwt.md)) |
| users_by_email | status | text | `active` ou `banned`, lu à la connexion |

- **Deux tables pour deux requêtes** : le profil se lit par `user_id`, la connexion par `email`. Sans la seconde table,
  la connexion demanderait un index secondaire ou `ALLOW FILTERING`.
- **Clé de partition simple, sans clustering** : une ligne par partition, donc des partitions bornées et un accès direct
  par clé.
- **`users_by_email` porte `password_hash`, `role` et `status`** : la connexion se fait en une seule lecture, sans relire
  `users`.
- **Le mot de passe n'existe qu'à un endroit** : `password_hash` est dans `users_by_email` seulement. Q2 n'en a pas
  besoin, et une seule copie ne peut pas diverger.
- **`status` n'existe qu'à un endroit, `users_by_email`** : `active` ou `banned`. La connexion le lit après la
  vérification du mot de passe : `banned` donne 403 ([securite/jwt.md](../securite/jwt.md)). Il est dans
  `users_by_email` et non dans `users` (comme le prévoyait `jwt.md`) pour garder la connexion en une seule lecture.
  Toute valeur autre que `active`, y compris une valeur vide, est traitée comme un refus : l'inscription écrit toujours
  `active`.
- **`role` est en double, `users_by_email` fait foi** : c'est la table lue à la connexion, donc celle dont le JWT tire
  le rôle. `users.role` est une copie pour l'affichage du profil.
- **Prénom et nom en deux colonnes** (`first_name`, `last_name`, à la place de `name`) : le front les envoie et les
  affiche séparément. Ils ne servent qu'au profil, donc ils ne sont que dans `users`. Une base créée avant se met à jour
  en rejouant `schema.cql` (`ALTER TABLE … ADD IF NOT EXISTS`), puis `seed-users.cql` pour les comptes de démo. La
  colonne `name` n'est pas supprimée par le script, qui reste rejouable sans perte. **Seuls les 4 comptes de démo
  reçoivent un prénom et un nom** ; les comptes inscrits avant gardent `first_name` et `last_name` vides. Pour retirer
  `name` sans perdre de nom :
  1. lister les comptes : `SELECT user_id, name, first_name, last_name FROM blablanosql.users;` (lecture de toute la
     table, acceptable sur une base de développement) et relever ceux dont `first_name` est vide ;
  2. pour chacun, découper `name` à la main :
     `UPDATE blablanosql.users SET first_name = '…', last_name = '…' WHERE user_id = … IF first_name = null;` ;
  3. quand la requête de l'étape 1 ne montre plus de `first_name` vide, faire un instantané (`nodetool snapshot`,
     [database/AGENTS.md](../../database/AGENTS.md) §3), puis `ALTER TABLE blablanosql.users DROP name;`.
- **Email normalisé** : l'API applique `trim` puis minuscules à l'email **avant toute écriture et toute lecture**.
  L'email est la clé de partition : sans cela, `Alice@x.fr` et `alice@x.fr` seraient deux comptes, et la connexion
  échouerait dès que la casse saisie change.
- **Compaction `LeveledCompactionStrategy`** : tables lues bien plus souvent qu'écrites.

#### Écritures (à appliquer par le pôle API)

Règle : **toute écriture sur `users` et sur `users_by_email` est une transaction légère** (`IF NOT EXISTS`, `IF EXISTS`,
`IF colonne = ?`), jamais une écriture simple. Les lectures restent des lectures simples. Mélanger les deux sur une même ligne donne des résultats imprévisibles (les horodatages de Paxos
et ceux des écritures classiques ne se comparent pas) : par exemple, une suppression simple pourrait effacer une
réinscription faite au même moment. Les conditions servent aussi de garde-fou quand **deux opérations visent le même
compte en même temps** (double clic, réessai du client, suppression pendant une modification) : une seule passe,
l'autre est refusée. Le coût (une transaction légère est plus lente qu'une écriture simple) est accepté : les
écritures sur un compte sont rares, et la garantie tient dans Cassandra seul, même si Redis est indisponible.

> **Écart à signaler.** [database/AGENTS.md](../../database/AGENTS.md) §1 demande un `BATCH` logué quand une donnée est
> écrite dans plusieurs tables. Il ne s'applique pas à ce couple de tables : une transaction légère ne peut pas entrer
> dans un `BATCH` qui touche plusieurs partitions. Les écritures se suivent donc, dans un ordre choisi pour qu'un échec
> au milieu ne laisse rien de bloquant. La règle de `database/AGENTS.md` reste à compléter par le responsable du pôle.

**Toute opération sur un compte existant commence par lire `users`** (par `user_id`, en `LOCAL_QUORUM`) : c'est là
qu'on trouve l'email du compte, y compris pour un admin qui ne connaît que le `user_id`. Si `pending_email` n'est pas
vide, un changement d'email a été interrompu : l'opération **le termine d'abord** (elle reprend le changement d'email à
l'étape 2), puis fait son propre travail. Personne d'autre n'est chargé de la reprise, et aucune tâche de fond n'est
nécessaire.

**Une écriture refusée sans que le tableau le prévoie** veut dire qu'une autre opération a modifié le compte entre-temps :
relire `users` et recommencer l'opération depuis le début (ou répondre que le compte n'existe plus).

| Opération | Ordre des écritures | Si la suite échoue |
|---|---|---|
| Inscription | 1. `INSERT INTO users … IF NOT EXISTS` avec un `user_id` neuf. 2. `INSERT INTO users_by_email … IF NOT EXISTS`, avec `status = 'active'` | Voir « Issue de la transaction légère » ci-dessous. Si l'API plante entre les deux, il reste une ligne `users` que personne ne peut atteindre (la connexion passe par l'email) : l'email reste libre, l'utilisateur se réinscrit. |
| Changement de mot de passe | `UPDATE users_by_email SET password_hash = ? WHERE email = ? IF user_id = ?` | Une seule écriture : rien à reprendre. |
| Changement de rôle | 1. `UPDATE users_by_email SET role = ? … IF user_id = ?`. 2. `UPDATE users SET role = ? … IF EXISTS` | Relancer le changement de rôle (idempotent). En attendant, seul l'affichage du profil est en retard : le JWT suit déjà le nouveau rôle. |
| Changement d'email | 1. `UPDATE users SET pending_email = ? … IF email = ? AND pending_email = null` (le nouvel email ; l'email actuel en condition). 2. `INSERT` du nouvel email dans `users_by_email` `IF NOT EXISTS`, avec `password_hash`, `role` et `status` recopiés de l'ancienne ligne. 3. `DELETE` de l'ancien email `IF user_id = ? AND password_hash = ? AND role = ? AND status = ?` (les valeurs recopiées). 4. `UPDATE users SET email = ?, pending_email = null … IF pending_email = ?` (le nouvel email) | `users` connaît les deux emails du début à la fin : la prochaine opération sur le compte reprend à l'étape 2. Étape 1 refusée : un autre changement d'email est en cours (ou le compte est supprimé), on relit `users` ; un second changement lancé en même temps ne peut donc pas créer une ligne que `users` ignore. Étape 2 refusée : si la ligne porte notre `user_id`, c'est une reprise, on continue ; sinon l'email est pris, on vide `pending_email` et on s'arrête. Étape 3 refusée : si l'ancienne ligne n'existe plus, c'est une reprise, on continue ; si le mot de passe, le rôle ou le statut a changé entre-temps, on recopie les nouvelles valeurs sur la nouvelle ligne (`UPDATE … IF user_id = ?`) et on refait l'étape 3. En attendant, les deux emails ouvrent le même compte. |
| Bannir ou réactiver un compte (admin) | `UPDATE users_by_email SET status = ? … IF user_id = ?` pour `email` **et** pour `pending_email` s'il n'est pas vide | Relancer (idempotent). Au bannissement, l'API révoque ensuite les jetons de l'utilisateur (`jwt:revoked-before`, [securite/jwt.md](../securite/jwt.md)). |
| Suppression du compte | 1. `DELETE FROM users_by_email … IF user_id = ?` pour `email` **et** pour `pending_email` s'il n'est pas vide. 2. `DELETE FROM users … IF email = ? AND pending_email = ?` (les valeurs lues au début, `null` si vide) | Relancer la suppression (idempotente) : tant que la ligne `users` existe, elle dit quels emails nettoyer. La connexion est déjà impossible. Étape 2 refusée : un changement d'email a démarré entre-temps, on relit `users` et on recommence, pour nettoyer aussi le nouvel email. Une modification qui arrive après la suppression est refusée par sa condition : elle ne peut pas recréer la ligne. |

`users` est toujours écrit **avant** la ligne de `users_by_email` qu'il annonce, et supprimé **après** : il n'existe
donc jamais de ligne `users_by_email` que `users` ne connaît pas, ni d'email réservé sans profil.

**Issue de la transaction légère.** Une transaction légère a trois issues, à ne pas confondre :

- **appliquée** (`[applied] = true`) : l'écriture est faite ;
- **refusée** (`[applied] = false`) : la condition n'est pas remplie. À l'inscription, l'email est pris : supprimer la
  ligne de `users` ;
- **en erreur ou en timeout** : l'issue est **inconnue**, l'écriture a pu être appliquée quand même. Relire la ligne de
  `users_by_email` en `SERIAL` (ce qui termine aussi une transaction restée en suspens). À l'inscription : si la ligne
  porte notre `user_id`, le compte est créé ; sinon, supprimer la ligne de `users`. Ne jamais supprimer `users` sur un
  simple timeout.

#### Cohérence

- **Lectures et écritures simples** : `LOCAL_QUORUM` (authentification).
- **Transactions légères** : niveau sériel **`SERIAL`** (la valeur par défaut du driver, à ne pas passer en
  `LOCAL_SERIAL`), y compris pour la relecture après un timeout. Avec `LOCAL_SERIAL` et deux datacenters, deux inscriptions simultanées du même email dans deux DC
  pourraient réussir toutes les deux. Contrepartie assumée : avec deux DC, une inscription a besoin d'une majorité de
  réplicas tous DC confondus, donc elle est refusée si le lien entre DC est coupé. L'unicité de l'email prime, et les
  inscriptions sont rares. Sur un seul DC, les deux niveaux sont équivalents.

## Données de démo

Comptes de démonstration, un par rôle, plus un compte banni, chargés par
[database/seed-users.cql](../../database/seed-users.cql). Ce sont des données générées : aucune personne réelle, des
adresses du domaine réservé `example.test`. Les mots de passe sont des valeurs de démo publiques, hachées en `bcrypt`
(coût 12) comme en production : **ne jamais les réutiliser ailleurs**.

| Rôle | E-mail | Mot de passe | Statut | `user_id` |
|---|---|---|---|---|
| `passager` | `passager@example.test` | `Demo-Passager-2026` | `active` | `d0000000-0000-4000-8000-000000000001` |
| `conducteur` | `conducteur@example.test` | `Demo-Conducteur-2026` | `active` | `d0000000-0000-4000-8000-000000000002` |
| `admin` | `admin@example.test` | `Demo-Admin-2026` | `active` | `d0000000-0000-4000-8000-000000000003` |
| `passager` | `banni@example.test` | `Demo-Banni-2026` | `banned` | `d0000000-0000-4000-8000-000000000004` |

Le compte banni sert à la recette : le bon mot de passe doit donner 403 à la connexion. Le compte `admin` n'existe que
par ce script, l'inscription ne permet pas de le créer ([securite/jwt.md](../securite/jwt.md)).

Chargement, après `schema.cql` (rejouable : les identifiants sont fixes et chaque écriture est un `IF NOT EXISTS`) :

```bash
docker compose exec cassandra sh -c 'cqlsh -u "$CASSANDRA_ADMIN_USER" -p "$CASSANDRA_ADMIN_PASSWORD" -f /database/seed-users.cql'
```

Le script n'écrase rien : un compte de démo modifié pendant les essais (mot de passe, rôle) le reste. Pour revenir à
l'état de départ, supprimer ce compte (voir « Écritures ») puis relancer le script.

## Choix à documenter

- Positions : la partition `(trip_id, day)` borne la taille des partitions ; TTL éventuel pour limiter l'historique.
- Places restantes : `seats_left` mis à jour avec une transaction légère (`IF seats_left > 0`) ou compteur séparé. Décision à prendre.
- Recherche multicritère (prix, note, rayon) : servie par la copie MongoDB `trips_search` (voir [architecture/analyse-bdd.md](../architecture/analyse-bdd.md)) ; `trips_by_route_date` reste la recherche de repli si MongoDB est indisponible.
- Cohérence : `LOCAL_QUORUM` pour réservations et utilisateurs, `ONE` pour positions.
- Volumétrie cible et jeu de données : à renseigner (source open data / génération), script d'import dans `scripts/`, seed dans `database/`.
