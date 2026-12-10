# Base principale : Cassandra

Règle de modélisation : une table par requête, la clé de partition se déduit de la requête. Pas de jointure, la
dénormalisation est assumée.

Ce document décrit le modèle **livré** (v1.0, issue #26) : les 12 tables de
[database/schema.cql](../../database/schema.cql), les requêtes qu'elles servent, les niveaux de cohérence et les choix
CAP (« Cohérence et CAP »), et la volumétrie des jeux de données (« Volumétrie »).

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

## Requêtes servies

La numérotation est celle de [requetes.md](requetes.md), qui liste toutes les requêtes.

### Lectures

| # | Requête | Table |
|---|---|---|
| Q2 | Connexion par email | users_by_email |
| Q3 | Profil par id | users |
| Q7 | Détail d'un trajet | trips |
| Q9 | Trajets d'un conducteur | trips_by_driver |
| Q10 | Recherche de trajets par départ, destination, date | trips_by_route_date |
| Q15 | Réservations d'un passager | bookings_by_user |
| Q16 | Passagers d'un trajet | bookings_by_trip |
| Q18 | Avis reçus par un utilisateur | reviews_by_user |
| Q19 | Note moyenne d'un utilisateur, par rôle | user_rating (compteurs) |
| Q21 | Position actuelle d'un trajet | Redis seul ; **repli sur `positions_by_trip` non livré** : une fois la clé Redis expirée, l'API répond 404 `POSITION_NOT_FOUND` (`position.service.js`, raccourci assumé) |
| Q22 | Historique des positions pour le rejeu | positions_by_trip |
| Q27 | Itinéraire d'un trajet (lu à chaque position, Q20) | **non livrée** : pas de table `trip_routes` ; la progression est calculée en ligne droite départ-arrivée (`position.service.js`, raccourci assumé) |

### Écritures

Décrites pas à pas avec leurs tables, plus bas, et dans [requetes.md](requetes.md). **Q13, Q14 et Q17** se terminent par
la publication d'un événement dans le Stream Redis `events:trips` (`writeThenPublish`, [redis.md](redis.md)), qui
met à jour la copie MongoDB. Les autres :

- **Q1** ne publie rien : les comptes n'ont pas de copie ;
- **Q20** publie la position sur un canal Redis (diffusion en direct), pas dans le Stream ;
- **Q6** ne publie pas encore `trip.created` (`tripService.publish` n'appelle pas `writeThenPublish`, pôle API) :
  un trajet publié par l'API n'arrive dans `trips_search` qu'au prochain `npm run reindex:mongo`.

| # | Écriture | Tables | Mécanisme |
|---|---|---|---|
| Q1 | Inscription | users_by_email, users | `IF NOT EXISTS` sur l'email (unicité), puis le profil |
| Q6 | Publier un trajet | trips, trips_by_route_date, trips_by_driver | API : un `BATCH` logué des trois tables (trajet neuf, aucune réservation possible) ; scripts de chargement : `IF NOT EXISTS`, relecture, puis les copies |
| Q8 | Modifier ou supprimer un trajet | trips et ses deux copies | `IF version = ?` sur `trips`, puis les copies depuis la ligne écrite ; **décrite, pas encore dans l'API** |
| Q13 | Réserver | bookings_by_trip, trips, bookings, bookings_by_user | transactions légères en étapes, place rendue si une étape échoue |
| Q14 | Annuler | bookings, trips, bookings_by_trip, bookings_by_user | `IF status = 'confirmed'`, puis la place rendue (`IF version = ?`) |
| Q17 | Noter | reviews_by_trip, reviews_by_user, user_rating | `IF NOT EXISTS` (un avis par auteur, cible et trajet), copie, compteurs |
| Q20 | Enregistrer une position | positions_by_trip | écriture simple en `ONE`, puis la clé Redis |

## Tables livrées

| Table | Requêtes | Clé de partition | Clustering | Colonnes principales |
|---|---|---|---|---|
| users | Q1, Q3 | user_id | | email, pending_email, role, first_name, last_name, created_at |
| users_by_email | Q1, Q2 | email | | user_id, password_hash, role, status |
| trips | Q6 à Q8, Q13, Q14 | trip_id | | driver_id, villes, clés et coordonnées de départ et d'arrivée, departure_time, price, seats_total, seats_left, status, version, options |
| trips_by_route_date | Q10 | (origin_key, destination_key, day) | departure_time ASC, trip_id | origin_city, destination_city, driver_id, price, seats_left |
| trips_by_driver | Q9 | driver_id | departure_time DESC, trip_id | origin_city, destination_city, price, seats_total, seats_left, status |
| bookings | Q13, Q14 | booking_id | | trip_id, user_id, seats, status, created_at |
| bookings_by_trip | Q13, Q16, Q17 | trip_id | user_id | booking_id, first_name, last_name, seats, status, created_at |
| bookings_by_user | Q15 | user_id | created_at DESC, booking_id | trip_id, seats, status |
| reviews_by_trip | Q17 | trip_id | author_id, target_id | review_id, author_role, rating, comment, created_at |
| reviews_by_user | Q18 | target_user_id | created_at DESC, review_id | author_id, trip_id, rating, comment, author_role |
| user_rating | Q17, Q19 | user_id | role (rôle de la personne notée) | rating_sum, rating_count (compteurs) |
| positions_by_trip | Q20 à Q22 | (trip_id, day), day en UTC | ts ASC | lat, lon, speed |

Toutes les tables sont sans TTL : rien ne s'efface seul (historique des positions conservé, avis supprimés seulement
par `seed:trips --reset` sur les trajets de démo).
Compaction : `LeveledCompactionStrategy` pour les tables lues par clé et souvent réécrites (`users`,
`users_by_email`, `trips`, `bookings`), `TimeWindowCompactionStrategy` par jour pour `positions_by_trip`
(données datées, jamais modifiées), la stratégie par défaut ailleurs.

## Détail des tables

Colonnes, choix du modèle et écritures, par domaine.

### `users` (Q3) et `users_by_email` (Q1, Q2)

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
- **Le mot de passe n'existe qu'à un endroit** : `password_hash` est dans `users_by_email` seulement. Q3 n'en a pas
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
| Changement de rôle (non prévu en v0.x : voir [securite/jwt.md](../securite/jwt.md), cette procédure sert si on l'ajoute) | 1. `UPDATE users_by_email SET role = ? … IF user_id = ?`. 2. `UPDATE users SET role = ? … IF EXISTS` | Relancer le changement de rôle (idempotent). En attendant, seul l'affichage du profil est en retard : le JWT suit déjà le nouveau rôle. |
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

### Trajets et réservations

Tables de la v0.3, prêtes pour l'API. Les numéros de requête sont ceux de [requetes.md](requetes.md).

| Table | Requête servie | Clé de partition | Clustering |
|---|---|---|---|
| `trips` | Q7 détail d'un trajet ; référence des places (Q13, Q14) | `trip_id` | |
| `trips_by_route_date` | Q10 recherche par départ, arrivée et date (repli si MongoDB est indisponible) | `(origin_key, destination_key, day)` | `departure_time ASC, trip_id` |
| `trips_by_driver` | Q9 mes trajets publiés | `driver_id` | `departure_time DESC, trip_id` |
| `bookings` | Q14 annuler par identifiant | `booking_id` | |
| `bookings_by_trip` | Q16 passagers d'un trajet ; Q13 une seule réservation par passager | `trip_id` | `user_id` |
| `bookings_by_user` | Q15 mes réservations | `user_id` | `created_at DESC, booking_id` |

Aucune de ces requêtes n'a besoin d'`ALLOW FILTERING` ni d'index secondaire : chacune lit une seule partition, désignée
par sa clé complète. Q16 ne renvoie que les réservations `confirmed`, mais `status` n'est pas dans la clé de
`bookings_by_trip` : elle lit toute la partition du trajet et l'API filtre `status` (un `WHERE … AND status = ?` serait
refusé sans `ALLOW FILTERING`).

#### Colonnes

| Table | Colonne | Type | Rôle |
|---|---|---|---|
| trips | trip_id | uuid | Clé de partition |
| trips | driver_id | uuid | Conducteur (`isOwner`) |
| trips | origin_city, destination_city | text | Nom affiché (« Saint-Étienne ») |
| trips | origin_key, destination_key | text | Nom normalisé, pour retrouver les lignes de `trips_by_route_date` |
| trips | origin_lat, origin_lon, destination_lat, destination_lon | double | Coordonnées (WGS 84) : recherche autour d'un point (MongoDB), progression du trajet |
| trips | departure_time | timestamp | Départ, en UTC |
| trips | price | decimal | Prix par place, en euros. Le driver le renvoie en `BigDecimal` : l'API le convertit en nombre avant MongoDB (`trips_search`) et avant la réponse JSON |
| trips | seats_total | int | Places proposées |
| trips | seats_left | int | Places restantes, **modifié seulement par transaction légère** |
| trips | status | text | `planned`, `in_progress`, `done` ou `cancelled` (valeurs proposées au pôle API) |
| trips | version | int | 1 à la publication, augmentée de 1 par **chaque** transaction légère sur le trajet ; portée par les événements du trajet pour les appliquer dans l'ordre ([redis.md](redis.md)) |
| trips | pets, smoking | boolean | Options du trajet |
| trips | luggage | text | `small`, `medium` ou `large` |
| trips | created_at | timestamp | |
| trips_by_route_date | origin_key, destination_key | text | Partition, avec `day` |
| trips_by_route_date | day | date | Jour du départ **à l'heure de Paris** (`Europe/Paris`), celui que l'utilisateur cherche |
| trips_by_route_date | departure_time, trip_id | timestamp, uuid | Tri par heure de départ ; `trip_id` départage deux départs à la même heure |
| trips_by_route_date | origin_city, destination_city, driver_id, price, seats_left | | Copie pour la liste de résultats |
| trips_by_driver | driver_id | uuid | Partition |
| trips_by_driver | departure_time, trip_id | timestamp, uuid | Du plus récent au plus ancien |
| trips_by_driver | origin_city, destination_city, price, seats_total, seats_left, status | | Copie pour la liste |
| bookings | booking_id | uuid | Clé de partition |
| bookings | trip_id, user_id | uuid | Trajet et passager (propriétaire de la réservation) |
| bookings | seats | int | Places réservées (1 ou plus) |
| bookings | status | text | `confirmed` ou `cancelled`, **modifié seulement par transaction légère** |
| bookings | created_at | timestamp | |
| bookings_by_trip | trip_id, user_id | uuid | Partition et clustering : une ligne par passager et par trajet |
| bookings_by_trip | booking_id | uuid | Réservation en cours de ce passager |
| bookings_by_trip | first_name, last_name | text | Prénom et nom du passager, copiés de `users` (même format), affichés au conducteur (Q16 ne renvoie pas l'e-mail) |
| bookings_by_trip | seats | int | |
| bookings_by_trip | status | text | `pending`, `confirmed` ou `cancelled`, **modifié seulement par transaction légère** |
| bookings_by_trip | created_at | timestamp | |
| bookings_by_user | user_id | uuid | Partition |
| bookings_by_user | created_at, booking_id | timestamp, uuid | De la plus récente à la plus ancienne |
| bookings_by_user | trip_id, seats, status | | |

#### Choix du modèle

- **Places restantes : transaction légère** sur `trips.seats_left` (décision du 04/12/2026). Une réservation de `n`
  places fait `UPDATE trips SET seats_left = ?, version = ? IF seats_left = ? AND status = 'planned' AND version = ?`
  avec la valeur lue moins `n` et la version lue plus 1, refusée (409) si la valeur lue est inférieure à `n` ou si le
  trajet n'est plus `planned` (annulé, en cours, terminé), et un nouvel essai si une autre écriture est passée
  entre-temps. Un compteur Cassandra a été écarté : il ne peut pas être conditionnel (pas de `IF seats_left >= ?`),
  donc deux réservations simultanées de la dernière place passeraient toutes les deux. La transaction légère ne
  verrouille que la ligne du trajet : la contention se limite aux passagers d'un même trajet.
- **Plusieurs places par réservation** (`seats`, 1 par défaut), mais **une seule réservation active par passager et par
  trajet** : c'est la clé `(trip_id, user_id)` de `bookings_by_trip`, réclamée par `IF NOT EXISTS` (Q13, étape 1).
- **`bookings`, partition `booking_id`** : `DELETE /bookings/:id` ne connaît que l'identifiant ; sans cette table, il
  faudrait parcourir les partitions.
- **Villes normalisées dans la clé** : `origin_key` et `destination_key` sont calculées par l'API, sur le nom affiché :
  suppression des espaces au début et à la fin, minuscules, accents retirés, lettres latines sans décomposition
  écrites en lettres simples (« Œ » donne `oe`, « ß » `ss`, « Ł » `l`, « Ø » `o`), puis chaque suite de caractères
  autres que lettres et chiffres remplacée par un tiret (« Saint-Étienne » et « saint etienne » donnent
  `saint-etienne`). Sans cela, une recherche qui n'a pas la même casse ou les mêmes accents que la publication tomberait
  sur une autre partition. Les autres alphabets (grec, cyrillique…) ne sont pas translittérés. Un nom sans lettre
  latine ni chiffre donnerait une clé vide : `cityKey` lève une erreur, et l'API refuse ce nom (400) avant de l'appeler.
  La même fonction sert à la publication et à la recherche : `cityKey` de
  [backend/utils/tripKeys.js](../../backend/utils/tripKeys.js), avec `parisDay` pour le jour ci-dessous.
- **`day` à l'heure de Paris** : un départ le 18/12 à 0 h 30 (heure de Paris) est le 17/12 à 23 h 30 en UTC ; il doit
  sortir dans la recherche du 18/12.
- **Partitions bornées** : `trips_by_route_date` ne garde qu'un axe et un jour. Un axe très demandé (Paris → Lyon un
  vendredi) donne une partition chaude mais de taille raisonnable ; si besoin, découper encore par tranche horaire.
  `trips_by_driver`, `bookings_by_user` et `bookings_by_trip` grandissent avec l'activité d'une personne ou d'un trajet,
  soit quelques centaines à quelques milliers de lignes : elles sont lues par page (`pageState` du driver).
- **Pas de note du conducteur dans `trips_by_route_date`** : il faudrait la réécrire dans tous ses trajets à chaque
  avis. La note et les filtres secondaires (prix, places, note) sont servis par la copie MongoDB `trips_search` ; la
  table Cassandra n'est que la recherche de repli.
- **Coordonnées et options dans `trips`** : la copie MongoDB (recherche autour d'un point, filtres sur les options) doit
  pouvoir se reconstruire entièrement depuis Cassandra (script de réindexation à créer dans `scripts/`).
- **`bookings_by_user` ne recopie pas le trajet** (villes, date) : la liste « Mes réservations » lit ensuite `trips` par
  `trip_id`, une lecture par partition, en parallèle, pour une page de résultats. Recopier le trajet obligerait à
  réécrire chaque réservation à chaque modification du trajet.
- **Compaction** : `LeveledCompactionStrategy` pour `trips` et `bookings`, lues bien plus souvent qu'écrites ; stratégie
  par défaut pour les autres.

#### Écritures (à appliquer par le pôle API)

Le détail pas à pas de Q13 (réserver) et Q14 (annuler) est dans [requetes.md](requetes.md). Ce qui s'y ajoute :

- **Règle de [requetes.md](requetes.md)** : une colonne modifiée par transaction légère l'est toujours par transaction
  légère. Ici : `bookings.status`, `bookings_by_trip.status`, et **toute écriture sur `trips` après sa création**
  (`seats_left` et `status` entrent dans les conditions de Q13, et une écriture simple pourrait recréer un trajet
  supprimé, voir Q8).
- **`trips.version`** : chaque transaction légère sur `trips` écrit `version = v + 1` et ajoute `AND version = ?` (la
  valeur lue) à sa condition ; refusée parce que la version a changé : relire et recommencer (5 essais au plus, puis
  503). Cassandra ordonne donc les versions d'un trajet comme ses écritures, et un événement de version `v` décrit
  l'état après l'écriture `v` : le consommateur (`trip-indexer`) ignore une version strictement plus petite que celle
  de sa copie et applique une version égale, que peut porter aussi une étape qui relit `v` ([redis.md](redis.md)).
  Une ligne écrite avant la colonne a `version` à `null` : 0 sert seulement à calculer `v + 1`, la condition garde la
  valeur lue (`IF version = null`), sinon elle serait refusée sans fin. Une étape qui n'écrit pas `trips` (annulation
  rejouée, trajet supprimé) publie la version relue en `SERIAL`, ou rien si le trajet n'existe plus : détail dans
  [requetes.md](requetes.md), « Événements quand aucune version n'est écrite ».
- **Q13 avec plusieurs places** : l'étape 2 retire `seats` places, avec la condition `status = 'planned'` ; l'étape 1
  écrit `seats`, `first_name` et `last_name` dans `bookings_by_trip`. La reprise d'une ligne `cancelled` réécrit aussi
  `booking_id`, `seats`, `first_name`, `last_name` et `created_at`, pour que Q16 montre le nom actuel et la date de la
  nouvelle réservation.
- **Q13, étape 3** : `bookings` est écrite par `INSERT … IF NOT EXISTS`, pas dans un `BATCH` avec `bookings_by_user`
  (une transaction légère ne peut pas entrer dans un `BATCH` sur plusieurs partitions) : un renvoi après un délai
  dépassé ne peut pas remettre `confirmed` une réservation annulée entre-temps. `bookings_by_user` est écrite ensuite,
  avec le `created_at` et le `status` de `bookings` ; le nettoyage des lignes `pending` la réécrit si un arrêt l'a
  sautée.
- **Lecture complète de `trips`** : seul `scripts/reindex-mongo.js` lit toute la table (pages de 500, `LOCAL_QUORUM`, sans
  `WHERE` donc sans `ALLOW FILTERING`) pour reconstruire MongoDB ([mongodb.md](mongodb.md#reconstruire-la-copie)). Réservée
  à la maintenance : aucune route de l'API ne la fait.

> **Écart à signaler.** Comme pour `users` et `users_by_email`, `bookings` et `bookings_by_user` ne sont pas écrites
> dans un `BATCH` logué, contrairement à [database/AGENTS.md](../../database/AGENTS.md) §1 : `bookings.status` est
> modifié par transaction légère. Ne pas les remettre dans un `BATCH` : un renvoi pourrait annuler une annulation. La
> règle de `database/AGENTS.md` reste à compléter par le responsable du pôle.

- **Q6, publier** : `BATCH` logué sur `trips` (avec `seats_left = seats_total` et `version = 1`),
  `trips_by_route_date` et `trips_by_driver`. Écrire `seats_left` sans condition est sans risque ici : le trajet
  n'existe pas encore, aucune réservation ne peut viser sa ligne. Les requêtes sont dans
  `backend/models/tripStatements.js`, partagées par le model et le chargeur des trajets de démo
  (`scripts/lib/tripSeeder.js`), qui écrit `trips` avec `IF NOT EXISTS` pour se rejouer sans écraser un trajet déjà là
  (issue #94).
- **Q8, modifier** : un `BATCH` ne peut pas mélanger une transaction légère et plusieurs partitions. Donc :
  1. d'abord **une seule transaction légère sur `trips`** pour toutes ses colonnes modifiées :
     `UPDATE trips SET …, version = ? IF version = ? AND origin_key = ? AND destination_key = ? AND
     departure_time = ?` (valeurs lues par Q7, version lue plus 1),
     complétée par `AND seats_left = ? AND seats_total = ?` quand le nombre de places change (`seats_total` et
     `seats_left` bougent alors de la même différence ; refus si des places déjà réservées n'y tiennent plus). Les
     conditions sur les clés lues sont toujours là : deux modifications simultanées de la ville ou de l'heure lisent la
     même ancienne clé, et avec `IF EXISTS` seul les copies garderaient deux lignes. Elles réduisent ce risque sans le
     fermer : les `BATCH` des copies ne suivent pas l'ordre des transactions légères (voir « Copies et Q8
     rapprochées »). Sur les places, la condition porte
     sur les deux valeurs lues : avec `seats_left` seul, deux modifications concurrentes appliqueraient chacune leur
     différence à partir du même `seats_total`, et une place réservée entre les deux ne serait plus comptée. Non
     appliquée parce qu'une valeur a changé : relire (Q7) et recommencer ; ligne absente : 404. L'API distingue les
     deux cas dans la réponse de la transaction : `[applied] = false` sans `origin_key` ni `seats_left` (le driver les
     lit `undefined`) veut dire que la ligne n'existe plus (jamais `version` seule : elle est vide sur un trajet de démo
     qui existe), et il ne faut pas recommencer (une suppression passée
     entre la lecture et l'écriture ne peut donc pas être annulée par une modification) ;
  2. puis un `BATCH` logué pour **les copies seulement**. `departure_time` est une colonne de clustering de
     `trips_by_route_date` et de `trips_by_driver` : si l'heure de départ, une ville ou le jour changent, supprimer
     l'ancienne ligne et écrire la nouvelle dans le même `BATCH`, **pour les deux copies** (un `UPDATE` laisserait
     l'ancienne ligne, et le trajet apparaîtrait deux fois).
- **Q8, supprimer** : `DELETE FROM trips WHERE trip_id = ? IF version = ? AND origin_key = ? AND destination_key = ?
  AND departure_time = ?` d'abord, avec les valeurs lues (une réservation qui arrive après est refusée par sa condition
  sur `seats_left`) ; l'événement `trip.deleted` porte la version lue plus 1. Refusée parce qu'une modification est
  passée entre-temps : relire et recommencer, pour que le `BATCH` logué qui suit efface les copies à la clé en place,
  et non à l'ancienne. Les réservations du trajet restent pour l'historique ; leur statut est géré par l'API.
- **Q14, ordre des étapes** : `bookings_by_trip` passe de `confirmed` à `cancelled` (`IF … AND booking_id = ?`)
  **avant** que les places soient rendues, et seule cette transaction décide de les rendre : une annulation rejouée
  après un arrêt de l'API ne les rend pas deux fois.
- **Q14 sur un trajet supprimé** : l'annulation de la réservation est appliquée, puis l'étape qui rend les places
  (`UPDATE trips … IF seats_left = ? AND version = ?`) ne l'est pas, car la ligne `trips` n'existe plus (aucune valeur
  à lire). L'API passe alors cette étape **sans nouvel essai** et termine l'annulation, sans événement
  `booking.cancelled` (`trip.deleted` a déjà retiré la copie) : il n'y a plus de places à rendre.
- **Copies de `seats_left`** (`trips_by_route_date`, `trips_by_driver`) : écrites simplement après chaque transaction
  légère sur `trips`, avec la valeur qu'elle a fixée. Deux écritures simultanées (réservations de plusieurs places,
  annulations, Q8) peuvent écrire leurs copies dans le désordre : l'écart avec `trips` peut alors dépasser une place, et
  il reste jusqu'à la prochaine écriture sur ce trajet (par exemple 2 places affichées sur un trajet complet). C'est
  accepté : ces tables servent l'affichage (Q10 est lue en `LOCAL_ONE`), la réservation revérifie toujours
  `trips.seats_left` (409 si le trajet est complet), et le script de réindexation à créer peut recopier les valeurs de
  `trips`. Après un refus, la réservation qui réessaie n'écrit pas les copies (clés lues pour une autre version, voir
  « Copies de `seats_left` » dans [requetes.md](requetes.md)) : elles gardent la valeur de la dernière écriture qui a
  abouti sans refus, ce qui rend l'écart systématique sur la dernière place disputée. Même traitement.
- **Copies et Q8 rapprochées** : les transactions légères sur `trips` passent dans l'ordre, mais pas les `BATCH` des
  copies. Deux modifications à quelques millisecondes, dont au moins une change la ville ou l'heure, peuvent laisser
  l'ancienne ligne dans une copie (un `BATCH` en retard la réécrit après qu'un autre l'a supprimée) : le trajet apparaît
  alors deux fois. De même, une modification suivie d'une suppression peut laisser dans les copies un trajet supprimé,
  qui mène à une 404. Même traitement que l'écart sur `seats_left` : accepté (Q7 fait foi), corrigé par le script de
  réindexation. `trips.version` ne suffit pas : en `USING TIMESTAMP`, elle serait bien plus petite que l'horodatage
  des copies écrites par Q6 ; il faudrait dater aussi Q6 avec la même échelle. Une copie de `seats_left` écrite en
  retard (Q13, Q14) juste après une suppression Q8 peut aussi recréer une **ligne partielle** (`UPDATE` est un upsert :
  seulement les clés et `seats_left`), sur laquelle la liste de Q9 ou de Q10 échouerait (500), jusqu'à la réindexation
  qui la supprime. Fenêtre très courte ; un mapper qui ignore une ligne sans `price` réglerait l'effet (à voir avec le
  pôle API).
- **Cohérence** : `LOCAL_QUORUM` pour les écritures et les lectures, niveau sériel `SERIAL` pour les transactions
  légères (comme pour les comptes), sauf Q10 en `LOCAL_ONE`.

### Historique des positions (`positions_by_trip`)

Table de la v0.4 (issue #21), prête pour l'API. Elle garde **toutes** les positions d'un trajet, pour le rejeu ; la
position courante, la carte et le direct sont dans Redis ([redis.md](redis.md)). Code : `backend/models/positionHistory.model.js`.

| Table | Requête servie | Clé de partition | Clustering |
|---|---|---|---|
| `positions_by_trip` | Q20 enregistrer une position (partie Cassandra) ; Q22 rejeu par plage horaire ; Q21 repli quand la clé Redis a expiré (prévu, non livré) | `(trip_id, day)` | `ts ASC` |

| Colonne | Type | Rôle |
|---|---|---|
| trip_id | uuid | Partition, avec `day` |
| day | date | Jour de `ts` **en UTC**, calculé par l'API |
| ts | timestamp | Heure du point, en UTC ; deux points d'un trajet ne peuvent pas avoir le même `ts` (le second remplace le premier) |
| lat, lon | double | Coordonnées (WGS 84) |
| speed | double | Vitesse en km/h ; vide si le simulateur ne l'a pas envoyée |

#### Choix du modèle

- **Partition `(trip_id, day)`** : une partition par trajet et par jour, donc bornée. Un point toutes les 5 secondes
  donne au plus 17 280 lignes par jour, loin des limites de Cassandra. Une partition `trip_id` seule grandirait sans
  limite pour un trajet très long ou un simulateur qui ne s'arrête pas (interdit par `database/AGENTS.md`).
- **`day` en UTC**, et non à l'heure de Paris comme `trips_by_route_date` : ici, personne ne cherche « le jour » ; il
  faut seulement que toutes les instances de l'API rangent un point dans la même partition, sans dépendre de leur
  fuseau ni du changement d'heure.
- **`ts ASC`** : le rejeu, lecture principale de la table, lit dans l'ordre du clustering. La dernière position (repli
  de Q21, Redis la sert d'habitude) se lit à rebours, avec `ORDER BY ts DESC LIMIT 1` : une seule ligne. L'ordre ne
  peut plus changer une fois la table créée (il faudrait une nouvelle table) : il est choisi pour la lecture fréquente.
- **Pas de TTL** : le sujet demande de conserver l'historique ([analyse-bdd.md](../architecture/analyse-bdd.md)).
- **Compaction `TimeWindowCompactionStrategy`** par fenêtre d'un jour : série temporelle écrite une fois et jamais
  modifiée, chaque fenêtre est compactée une seule fois. Sans TTL, rien ne retire les fenêtres : un fichier par jour
  s'accumule, sans gêne pour une lecture, qui ne vise qu'un jour. La fenêtre dépend de l'**heure d'écriture**, pas de
  `ts` : un lot renvoyé le lendemain, ou un jeu de démo daté du passé, tombe dans la fenêtre du jour d'écriture.
  Cela ne change rien aux résultats, seulement au rangement des fichiers.
- **Aucun index ni `ALLOW FILTERING`** : chaque requête désigne une partition complète et borne `ts`.

#### Écritures et lectures (à appliquer par le pôle API)

| Requête | Méthode du model | CQL | Cohérence |
|---|---|---|---|
| Q20 | `positionHistoryModel.saveMany(tripId, positions)` | Un `INSERT INTO positions_by_trip … VALUES (?, ?, ?, ?, ?, ?)` par point, tous en parallèle, sans lecture | `ONE` |
| Q22 | `positionHistoryModel.findRange(tripId, from, to)` | Par jour UTC couvert : `SELECT ts, lat, lon, speed … WHERE trip_id = ? AND day = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC` | `ONE` |

- **Q20, ordre** : Cassandra d'abord (`saveMany`), puis Redis (`positionModel.save`). Si Cassandra échoue, l'API
  répond 503 et le simulateur saute ce point, que le suivant remplace. Un point renvoyé serait réécrit à l'identique
  (même clé), sans doublon.
- **Q20, pas de `BATCH`** : les points d'un même lot peuvent tomber sur deux partitions (autour de minuit UTC), et un
  `BATCH` multi-partitions coûterait plus cher que des écritures séparées. `executeConcurrent` du driver n'est pas
  utilisé : il ne laisse choisir la cohérence que par un profil d'exécution, et le client partagé n'en a pas.
- **Q20, taille du lot** : au plus `MAX_POSITIONS_PER_BATCH` (100) points par appel. Le contrat d'API et le
  simulateur (`scripts/simulate-positions.js`) n'envoient qu'un point par requête, alors que
  [analyse-bdd.md](../architecture/analyse-bdd.md) prévoit un envoi par lots : à trancher avec le pôle API. Si la route
  accepte un lot, son middleware refuse en 400 un lot plus grand.
- **Q22, bornes** : `from` et `to` sont **inclus**. Si le contrat les laisse vides, le service choisit les bornes :
  par exemple `from` = départ du trajet (`trips.departure_time`) et `to` = maintenant, ou `from` + 2 jours si le
  trajet est fini. `from` après `to` : le middleware répond 400 avant l'appel (le model renvoie une liste vide).
- **Q22, durée** : au plus `MAX_REPLAY_DAYS` (7) **jours UTC couverts**, soit au plus 7 requêtes. Ce n'est pas une
  durée de 7 × 24 h : du 1er à midi au 8 à minuit, la plage dure 6,5 jours mais touche 8 jours UTC. Le middleware de
  `GET /trips/:id/positions` compte avec `countReplayDays(from, to)`, exportée par le model, et répond 400 au-delà de
  7 : c'est la même fonction que le model, donc la même règle. Le model la refuse aussi, par une erreur non typée
  (500), sans lire la base ni lister les jours. Ce cas 400 est à ajouter au [contrat d'API](../api/api-rest.md).
- **Heures** : `ts`, `from` et `to` sont des chaînes ISO 8601 **avec fuseau** (`Z` ou `+01:00`), vérifiées par
  `isIsoDateTime` (`backend/utils/isIsoDateTime.js`). Une heure sans fuseau serait lue à l'heure du serveur, et le point
  partirait dans une autre partition sur une instance d'un autre fuseau : le model la refuse.
- **Points** : `lat` (-90 à 90) et `lon` (-180 à 180) sont obligatoires, `speed` est absente ou ≥ 0, comme dans le
  contrat. Le model refuse un lot dont un point sort de ces bornes, avant toute écriture.
- **Q22, volume** : toutes les pages d'un jour sont lues (le driver suit le `pageState`). La réponse n'est pas paginée,
  comme le prévoit le contrat ; à revoir avec le choix « Pagination » ([AGENTS.md](../../AGENTS.md) §7) si les
  plages deviennent longues.
- **Q21, repli** : pas encore de méthode. Elle lira `ORDER BY ts DESC LIMIT 1` dans la partition du jour, puis de la
  veille.
- **Droits (pôle API)** : le model n'en vérifie aucun. Avant `findRange`, la route vérifie que l'utilisateur participe
  au trajet de l'`id` de l'URL (contrat : « participant »). Un passager voit alors tout l'historique du trajet, y
  compris avant sa montée : à confirmer avec le pôle API.
- **Ordre de Q20** : Cassandra d'abord, la donnée durable ([analyse-bdd.md](../architecture/analyse-bdd.md)). Si
  Cassandra est indisponible, Redis n'est pas écrit et le suivi en direct s'arrête aussi (503). Choix à confirmer avec
  le pôle API.
- **Cohérence `ONE`** : un point perdu ou lu en retard est remplacé par le suivant quelques secondes après ; la
  disponibilité de l'écriture compte plus que l'exactitude d'un point ([architecture.md](../architecture/architecture.md)).
  Si le cluster à deux datacenters est retenu, passer à `LOCAL_ONE`, qui ne sort pas du datacenter local (point
  « Périmètre du cluster », [AGENTS.md](../../AGENTS.md) §7). Sur un seul nœud, les deux sont équivalents.

### Avis et note moyenne (`reviews_by_trip`, `reviews_by_user`, `user_rating`)

Tables de la v0.4 (issue #34), prêtes pour l'API. Code : `backend/models/review.model.js` et
`backend/services/review.service.js` ; routes, validation et controller restent au pôle API.

| Table | Requête servie | Clé de partition | Clustering |
|---|---|---|---|
| `reviews_by_trip` | Q17 un seul avis par auteur, cible et trajet | `trip_id` | `author_id, target_id` |
| `reviews_by_user` | Q18 avis reçus par un utilisateur | `target_user_id` | `created_at DESC, review_id` |
| `user_rating` | Q19 note moyenne, par rôle | `user_id` | `role` |

#### Colonnes

| Table | Colonne | Type | Rôle |
|---|---|---|---|
| reviews_by_trip | trip_id | uuid | Clé de partition |
| reviews_by_trip | author_id, target_id | uuid | Clustering : auteur et personne notée |
| reviews_by_trip | review_id | uuid | Identifiant de l'avis, le même dans `reviews_by_user` |
| reviews_by_trip | author_role | text | `driver` ou `passenger` : rôle de l'auteur **dans ce trajet** |
| reviews_by_trip | rating | int | Note, de 1 à 5 |
| reviews_by_trip | comment | text | Absent (lu `null`) si l'auteur n'en a pas écrit : colonne non écrite, sans tombstone |
| reviews_by_trip | created_at | timestamp | |
| reviews_by_user | target_user_id | uuid | Partition : la personne notée |
| reviews_by_user | created_at, review_id | timestamp, uuid | Du plus récent au plus ancien |
| reviews_by_user | trip_id, author_id, author_role, rating, comment | | Copie de l'avis |
| user_rating | user_id | uuid | Clé de partition |
| user_rating | role | text | Clustering : `driver` ou `passenger`, rôle de la **personne notée** dans le trajet |
| user_rating | rating_sum | counter | Somme des notes reçues dans ce rôle |
| user_rating | rating_count | counter | Nombre d'avis reçus dans ce rôle |

#### Choix du modèle

- **Un seul avis par auteur, cible et trajet** : c'est la clé `(trip_id, author_id, target_id)` de `reviews_by_trip`,
  réclamée par `INSERT … IF NOT EXISTS`. Déjà prise : 409 `ALREADY_REVIEWED`.
- **Note moyenne par compteurs** (décision du 09/12/2026) : `user_rating` reçoit `rating_sum + rating` et
  `rating_count + 1`, sans lecture préalable. La moyenne est calculée à la lecture (somme / nombre, 2 décimales), `null`
  sans avis. Écarté : calculer la moyenne depuis `reviews_by_user` à chaque lecture, mise en cache (l'issue demande des
  compteurs).
- **Une note par rôle** (décision du 09/12/2026) : clé `(user_id, role)`, `role` étant le rôle de la personne notée
  dans le trajet. Une note reçue comme passager ne fait donc plus baisser la note de conducteur, la seule affichée dans
  la recherche.
- **Compteurs envoyés une seule fois, jamais réessayés** : un incrément rejoué compte deux fois, et Cassandra ne permet
  pas de le détecter. Si l'incrément échoue (erreur ou délai dépassé), l'avis reste (201), l'échec est journalisé et
  l'événement `review.created` n'est pas publié : `trips_search.driver.rating` ([mongodb.md](mongodb.md)) reste alors
  en retard jusqu'au prochain avis sur ce conducteur, ou jusqu'à la reconstruction (`npm run reindex:mongo`), qui relit
  la note de conducteur. La note se corrige par le recalcul décrit plus bas (« Recalculer une note »).
- **Avis seulement sur un trajet `done`** (décision du 09/12/2026) : sinon 409 `TRIP_NOT_DONE`.
- **Qui note qui** (décision du 09/12/2026, la même que la PR #113 et le front, #104) : seulement le conducteur et un
  passager, l'un sur l'autre. Le conducteur (`trips.driver_id`, Q7) note un passager `confirmed` du trajet
  (`bookings_by_trip`, Q16) ; un passager `confirmed` note le conducteur. Un passager ne note pas un autre passager.
  Auteur qui n'a pas participé : 403 ; cible qui n'est pas sa contrepartie (passager vers passager, conducteur vers
  non-passager) : 403 ; se noter soi-même : 400.
- **`user_rating` est une table à part** : une table de compteurs ne peut contenir que des compteurs (en plus de la
  clé), d'où une table distincte de `users`.
- **Partitions bornées** : `reviews_by_trip` grandit avec le nombre de participants d'un trajet ; `reviews_by_user`
  avec l'activité d'une personne, lue par page (`pageState` du driver).

#### Écritures (Q17, à appliquer par le pôle API)

1. Lire `trips` (Q7) : absent, 404 `TRIP_NOT_FOUND` ; pas `done`, 409 `TRIP_NOT_DONE`. Vérifier la participation de
   l'auteur et que la cible est sa contrepartie (403, voir « Qui note qui »).
2. `INSERT INTO reviews_by_trip … IF NOT EXISTS`. Issue inconnue (délai dépassé) : relire la ligne en `SERIAL` ; si
   elle porte notre `review_id`, continuer ; si elle est absente, renvoyer l'`INSERT` ; 3 envois au plus, puis 503.
   Une ligne portant un autre `review_id` : 409 `ALREADY_REVIEWED`, après avoir réécrit `reviews_by_user` depuis cette
   ligne (voir l'étape 3).
3. `INSERT INTO reviews_by_user …`, avec le même `review_id` et le même `created_at`. Pas dans un `BATCH` avec l'étape
   2 : une transaction légère ne peut pas entrer dans un `BATCH` sur plusieurs partitions. Écriture idempotente (même
   clé, mêmes valeurs), envoyée avec `isIdempotent: true` : le driver la réessaie. Si elle échoue encore : 503, **sans
   compensation** (l'avis n'est pas supprimé). Au nouvel essai du client, l'avis existe déjà (même auteur, cible et
   trajet : c'est la clé) ; le service réécrit `reviews_by_user` depuis la ligne lue (même `review_id`, même
   `created_at` : la liste est réparée sans doublon) et répond 409 `ALREADY_REVIEWED`.
4. `UPDATE user_rating SET rating_sum = rating_sum + ?, rating_count = rating_count + 1 WHERE user_id = ? AND role = ?`
   (`role` de la personne notée), **une seule fois** (voir « Choix du modèle »). Les compteurs ne peuvent pas non plus
   entrer dans un `BATCH` avec les autres tables.
5. Seulement si la personne notée est le conducteur (la seule note lue par `trips_search` et `drivers:rating`) : relire
   `user_rating` du rôle `driver` en `LOCAL_QUORUM`, puis publier `review.created` avec
   `{ targetUserId, rating, ratingCount }` (note de conducteur après l'avis, [redis.md](redis.md)). Un avis sur un
   passager ne publie rien.

- **Limite connue** : après un 503 de l'étape 3, l'étape 4 n'a pas eu lieu. Le nouvel essai répond 409 sans
  incrémenter (un incrément ne se rejoue pas), donc le compteur peut manquer cet avis. Corrigé par le recalcul
  ci-dessous.

- **Cohérence** : `LOCAL_QUORUM` pour les écritures, la lecture du trajet et des réservations, et la relecture de
  `user_rating` qui suit l'incrément (l'événement doit compter ce nouvel avis) ; `SERIAL` pour la transaction légère
  et sa relecture ; `LOCAL_ONE` pour les lectures publiques Q18 et Q19, comme le prévoit [requetes.md](requetes.md).

#### Recalculer une note

Script `scripts/reconcile-ratings.js` (issue #122), code dans `scripts/lib/ratingReconciler.js` :

```bash
# Depuis scripts/, base démarrée
npm run reconcile:ratings -- --user <user_id>     # une personne, ses deux rôles : affiche les écarts
npm run reconcile:ratings -- --all                # toutes les personnes qui ont des avis ou des compteurs
npm run reconcile:ratings -- --all --yes          # ajoute les écarts aux compteurs
```

Procédure, pour une personne (les deux rôles à la fois, une seule partition lue) :

1. Lire `user_rating` de la personne (ses deux lignes `driver` et `passenger`).
2. Lire toute la partition `reviews_by_user` de la personne, par pages de 500. Un avis écrit par un `passenger` compte
   pour le rôle `driver`, et inversement (la personne notée a le rôle opposé à celui de l'auteur). Un autre
   `author_role` est ignoré (le model n'en écrit pas).
3. Relire `user_rating`. S'il a changé depuis l'étape 1, un avis était en cours d'écriture : la personne est **sautée**.
4. Si le dernier avis (première ligne, `created_at DESC`) a moins de 60 s, la personne est aussi **sautée** : l'API
   écrit `reviews_by_user` (étape 3 de Q17) avant l'incrément (étape 4), donc un avis aussi récent peut ne pas encore
   être compté, et l'ajouter comme écart le compterait deux fois.
5. Pour chaque rôle, écart = somme et nombre des avis moins les compteurs. Avec `--yes` seulement :
   `UPDATE user_rating SET rating_sum = rating_sum + ?, rating_count = rating_count + ? WHERE user_id = ? AND role = ?`
   (écart négatif possible) : un compteur ne peut pas recevoir une valeur, seulement être incrémenté.

- **Sans `--yes`, rien n'est écrit** : les écarts sont seulement affichés (`compteurs somme/nombre, avis somme/nombre,
  écart`). Avec `--yes`, une personne corrigée est comptée dans `fixed`.
- **L'incrément de l'écart n'est jamais renvoyé** (`isIdempotent: false`), comme celui de Q17. S'il échoue, la
  personne est comptée dans `failed` et le script passe à la suivante. Le relancer est sans risque : il relit les
  compteurs, donc l'écart restant, que l'incrément en échec ait été appliqué ou non.
- **Code de sortie 1** si une personne a été sautée ou en échec : relancer plus tard.
- **`--all`** : les partitions de `reviews_by_user` (`SELECT DISTINCT target_user_id`), puis celles de `user_rating`
  pas encore vues (`SELECT DISTINCT user_id` : des compteurs sans aucun avis reviennent à zéro). `DISTINCT` sur la clé
  de partition seulement, par pages, sans `ALLOW FILTERING`. Lecture complète acceptable pour un script de
  maintenance, jamais pour une requête de l'API ; les personnes sont traitées l'une après l'autre.
- **Cohérence** : `LOCAL_QUORUM` pour les lectures (elles doivent voir les avis et les incréments déjà écrits) et
  pour l'incrément.
- **Limite** : un avis qui arrive entre la relecture de l'étape 3 et l'incrément de l'étape 5 (quelques millisecondes)
  n'est pas détecté. Les deux garde-fous ci-dessus rendent ce cas très rare ; à lancer de préférence hors activité.
  Le relancer ensuite montre l'écart éventuel.
- **Compte** : le compte applicatif de `.env` (`CASSANDRA_*`), comme l'API (`SELECT` et `MODIFY` sur le keyspace).
- **Après une note de conducteur corrigée** : la copie MongoDB (`trips_search.driver.rating`) suit au prochain avis
  sur ce conducteur, ou tout de suite avec `npm run reindex:mongo -- --yes`, qui relit la note de conducteur
  ([mongodb.md](mongodb.md), « Reconstruire la copie »). Le script ne publie pas `review.created`.

## Données de démo

### Comptes

Comptes de démonstration, un par rôle, plus un compte banni et deux conducteurs pour les trajets de démo, chargés par
[database/seed-users.cql](../../database/seed-users.cql). Ce sont des données générées : aucune personne réelle, des
adresses du domaine réservé `example.test`. Les mots de passe sont des valeurs de démo publiques, hachées en `bcrypt`
(coût 12) comme en production : **ne jamais les réutiliser ailleurs**.

| Rôle | E-mail | Mot de passe | Statut | `user_id` |
|---|---|---|---|---|
| `passager` | `passager@example.test` | `Demo-Passager-2026` | `active` | `d0000000-0000-4000-8000-000000000001` |
| `conducteur` | `conducteur@example.test` | `Demo-Conducteur-2026` | `active` | `d0000000-0000-4000-8000-000000000002` |
| `admin` | `admin@example.test` | `Demo-Admin-2026` | `active` | `d0000000-0000-4000-8000-000000000003` |
| `passager` | `banni@example.test` | `Demo-Banni-2026` | `banned` | `d0000000-0000-4000-8000-000000000004` |
| `conducteur` | `charlie@example.test` | `Demo-Charlie-2026` | `active` | `d0000000-0000-4000-8000-000000000005` |
| `conducteur` | `morgan@example.test` | `Demo-Morgan-2026` | `active` | `d0000000-0000-4000-8000-000000000006` |

Le compte banni sert à la recette : le bon mot de passe doit donner 403 à la connexion. Le compte `admin` n'existe que
par ce script, l'inscription ne permet pas de le créer ([securite/jwt.md](../securite/jwt.md)).

Chargement, après `schema.cql` (rejouable : les identifiants sont fixes et chaque écriture est un `IF NOT EXISTS`) :

```bash
docker compose exec cassandra sh -c 'cqlsh -u "$CASSANDRA_ADMIN_USER" -p "$CASSANDRA_ADMIN_PASSWORD" -f /database/seed-users.cql'
```

Le script n'écrase rien : un compte de démo modifié pendant les essais (mot de passe, rôle) le reste. Pour revenir à
l'état de départ, supprimer ce compte (voir « Écritures ») puis relancer le script.

### Trajets

16 trajets de démonstration (issue #33), chargés par [scripts/seed-trips.js](../../scripts/seed-trips.js) dans `trips`,
`trips_by_route_date`, `trips_by_driver` et la copie MongoDB `trips_search`. Données générées, conducteurs pris parmi les
comptes de démo ; coordonnées des centres-villes (WGS 84, arrondies). Ils servent la recette de v0.3 :

- **Recherche par départ, arrivée et date** : 8 axes entre 8 villes (Limoges, Bordeaux, Paris, Lyon, Marseille,
  Saint-Étienne, Toulouse, Nantes). Paris → Lyon a 3 trajets le lendemain du chargement, à des prix (22,50 à 29 €) et des
  places (2 à 4) différents ; Limoges → Bordeaux en a 2. De quoi essayer les filtres « prix maximum » et « places libres ».
- **Dates calculées au chargement** : du lendemain à J + 6, à l'heure de Paris, pour que les trajets soient à venir le
  jour de la recette. Un départ à 0 h 30 (Saint-Étienne → Lyon) vérifie que `day` est bien le jour de Paris.
- **Aucune réservation** : toutes les places sont libres ; la recette réserve elle-même.

Liste des trajets (`NN` = fin de l'identifiant `d1000000-0000-4000-8000-0000000000NN` ; J = jour du chargement, J + 1
le lendemain ; départ à l'heure de Paris) :

| NN | Conducteur | Trajet | Jour | Départ | Prix | Places | Options |
| -- | ---------- | ------ | ---- | ------ | ---- | ------ | ------- |
| 01 | Dominique | Limoges → Bordeaux | J + 1 | 08:00 | 18,50 € | 3 | bagage moyen |
| 02 | Charlie | Limoges → Bordeaux | J + 1 | 17:30 | 15,00 € | 2 | animaux, petit bagage |
| 03 | Dominique | Limoges → Bordeaux | J + 3 | 09:15 | 20,00 € | 4 | grand bagage |
| 04 | Dominique | Bordeaux → Limoges | J + 2 | 18:00 | 18,50 € | 3 | bagage moyen |
| 05 | Morgan | Limoges → Paris | J + 1 | 06:30 | 35,00 € | 4 | grand bagage |
| 06 | Charlie | Limoges → Paris | J + 2 | 14:00 | 32,00 € | 1 | petit bagage |
| 07 | Morgan | Paris → Lyon | J + 1 | 07:45 | 29,00 € | 3 | bagage moyen |
| 08 | Charlie | Paris → Lyon | J + 1 | 12:00 | 24,00 € | 2 | fumeur, petit bagage |
| 09 | Dominique | Paris → Lyon | J + 1 | 19:00 | 22,50 € | 4 | animaux, bagage moyen |
| 10 | Morgan | Paris → Lyon | J + 4 | 08:30 | 27,00 € | 3 | grand bagage |
| 11 | Charlie | Lyon → Marseille | J + 2 | 10:00 | 25,00 € | 3 | bagage moyen |
| 12 | Morgan | Lyon → Marseille | J + 5 | 16:45 | 23,00 € | 2 | petit bagage |
| 13 | Dominique | Saint-Étienne → Lyon | J + 1 | 07:15 | 6,00 € | 3 | petit bagage |
| 14 | Charlie | Saint-Étienne → Lyon | J + 1 | 00:30 | 5,00 € | 2 | petit bagage |
| 15 | Morgan | Toulouse → Bordeaux | J + 3 | 11:00 | 19,00 € | 4 | animaux, grand bagage |
| 16 | Dominique | Nantes → Paris | J + 6 | 08:00 | 30,00 € | 3 | bagage moyen |

Chargement, après `schema.cql`, `seed-users.cql` et `database/mongodb/trips-search.js` :

```bash
cd scripts && npm ci && npm run seed:trips
```

Le script lit la connexion dans `.env` (comptes de l'API : `CASSANDRA_*`, `MONGODB_URI`, `MONGODB_DB`). Pour chaque
trajet :

1. `INSERT INTO trips … IF NOT EXISTS`, avec un identifiant fixe (`d1000000-0000-4000-8000-0000000000NN`) ;
2. relecture de la ligne en `SERIAL` ;
3. document `trips_search` écrit depuis la même ligne **par la reconstruction** (`writeTrips` de
   `scripts/lib/mongoReindexer.js`, [mongodb.md](mongodb.md#reconstruire-la-copie), issue #94) : même document, même
   écriture conditionnelle, et la note du conducteur lue dans `user_rating` ; un conducteur sans prénom arrête le
   chargement ;
4. `BATCH` logué des deux copies, écrites **depuis la ligne lue** (comme Q6).

**Rejouable sans doublon** : un trajet déjà présent garde ses dates et ses places restantes (réservations faites pendant
un essai) ; seules ses copies et son document MongoDB sont réécrits depuis `trips`, ce qui termine aussi un chargement
interrompu. Rejouer le script un autre jour ne déplace donc pas les dates.

**Repartir de dates fraîches** (trajets passés après la recette) : `npm run seed:trips -- --reset` supprime d'abord les
16 trajets de démo, leurs copies, leur document MongoDB, **leurs avis** (`reviews_by_trip`, `reviews_by_user`, avec
la note des personnes notées recalculée dans `user_rating`) **et leurs réservations** (dans `bookings`,
`bookings_by_trip`, `bookings_by_user`), puis les recharge datés du jour. Il ne touche qu'aux identifiants fixes des trajets de démo : à
réserver aux bases de développement et de recette. Pour chaque trajet, dans cet ordre :

| Étape | Requête                                                                                                      |
| ----- | ------------------------------------------------------------------------------------------------------------ |
| 1     | `SELECT … FROM trips WHERE trip_id = ?` (`SERIAL`) : clés des copies                                         |
| 2     | `SELECT author_id, target_id, review_id, created_at FROM reviews_by_trip WHERE trip_id = ?` (`SERIAL`) ; aucun avis : étape 6 |
| 3     | Par avis : `DELETE FROM reviews_by_user WHERE target_user_id = ? AND created_at = ? AND review_id = ?`         |
| 4     | Par personne notée : recalcul de sa note (« Recalculer une note », `reconcileUser` avec écriture de l'écart) ; une note non recalculée (`skipped`, `failed`) arrête le `--reset`, à relancer |
| 5     | Par avis : `DELETE FROM reviews_by_trip WHERE trip_id = ? AND author_id = ? AND target_id = ? IF EXISTS` (transaction légère) |
| 6     | `SELECT user_id, booking_id FROM bookings_by_trip WHERE trip_id = ?`                                          |
| 7     | Par passager : `SELECT created_at, booking_id, trip_id FROM bookings_by_user WHERE user_id = ?`, lignes du trajet gardées |
| 8     | Par réservation trouvée, dans cet ordre : `DELETE FROM bookings WHERE booking_id = ? IF EXISTS` (transaction légère), puis `DELETE FROM bookings_by_user WHERE user_id = ? AND created_at = ? AND booking_id = ?` ; puis, si la réservation de `bookings_by_trip` n'y était pas : `DELETE FROM bookings WHERE booking_id = ? IF EXISTS` |
| 9     | `DELETE FROM bookings_by_trip WHERE trip_id = ?`                                                             |
| 10    | `BATCH` logué : suppression des deux copies (`trips_by_route_date`, `trips_by_driver`) avec les clés lues      |
| 11    | Document MongoDB supprimé (`deleteOne` par `_id`)                                                            |
| 12    | `DELETE FROM trips WHERE trip_id = ? IF EXISTS` (transaction légère), **en dernier**                         |

**Notes des personnes notées (issue #121)** : un compteur ne reçoit pas de valeur, il ne peut qu'être incrémenté. Deux
méthodes ont été écartées :

- supprimer la ligne `user_rating` : elle efface aussi les avis reçus sur d'autres trajets, et Cassandra ne garantit
  pas les incréments d'un compteur supprimé puis réutilisé ;
- soustraire les notes des avis supprimés : un `--reset` arrêté entre la soustraction et la suppression de l'avis
  soustrairait une seconde fois à la relance, sans moyen de le détecter.

`--reset` **recalcule** donc la note depuis les avis qui restent (étape 4, le même code que `npm run reconcile:ratings`,
issue #122) : le résultat ne dépend pas du nombre de relances, et une note déjà faussée par un incrément perdu est
corrigée au passage. Le recalcul est lancé sans délai d'attente (`quietMs: 0`) : les avis viennent d'être supprimés et
une base de développement ne reçoit pas d'avis pendant un `--reset`. Si la note des compteurs change pendant la lecture,
le recalcul est sauté et le `--reset` s'arrête : il suffit de le relancer.

- Les réservations sont retrouvées par `bookings_by_user` : un passager qui a réservé, annulé puis réservé de nouveau
  n'a plus qu'une ligne dans `bookings_by_trip` (Q13 la reprend), mais ses deux réservations restent dans `bookings` et
  `bookings_by_user`. Leur `created_at` est lu dans `bookings_by_user`, jamais supposé égal à celui de
  `bookings_by_trip`.
- La réservation nommée dans `bookings_by_trip` peut manquer à `bookings_by_user` si Q13 s'est arrêtée avant de
  l'écrire : l'étape 3 écrit `bookings` seule, par transaction légère, puis `bookings_by_user` à part. Elle est alors
  supprimée de `bookings` par `IF EXISTS`, qui dit si la ligne existait : elle n'est comptée que dans ce cas.
- `bookings` est toujours supprimée par transaction légère, jamais dans un `BATCH` : `bookings.status` est écrit par
  transaction légère (Q13, Q14, [requetes.md](requetes.md)). `bookings_by_user` part après : un `--reset` interrompu
  entre les deux retrouve encore la réservation par `bookings_by_user`.
- La ligne `trips` part en dernier parce qu'elle porte les clés des copies : un `--reset` interrompu peut être relancé
  et retrouve encore les copies.
- Les avis partent avant les réservations, et `reviews_by_trip` en dernier parmi eux : c'est la seule table qui donne
  les personnes notées d'un trajet. Un `--reset` interrompu avant l'étape 5 retrouve donc les avis et refait le
  recalcul, qui donne le même résultat.
- **Note du conducteur dans MongoDB** : les trajets de démo rechargés portent la note de `user_rating`, recalculée
  juste avant (issue #94). Mais `--reset` ne recopie pas la note recalculée dans les **autres** trajets du conducteur
  (aucun événement `review.created` n'est publié). La commande rappelle donc après chaque `--reset` de lancer
  `npm run reindex:mongo -- --yes`, qui recopie la note depuis `user_rating`.
  **Limite** : `reindex:mongo` garde la note d'un document qui compte plus d'avis que `user_rating` (elle est jugée plus
  récente). Les trajets rechargés sont donc justes, mais les autres trajets d'un conducteur dont la note a
  baissé au `--reset` gardent l'ancienne note jusqu'à ce que de nouveaux avis la dépassent.
- **Base sans trafic** : un avis posté pendant le `--reset` (Q17 trouve encore la participation dans
  `bookings_by_trip`) lui survivrait et resterait compté. Le `--reset` est réservé aux bases de développement et de
  recette, sans utilisateur.
- **Table pas encore nettoyée** : les positions (Q20 à Q22, clés Redis `{trip:<id>}:pos`) devront être ajoutées au
  `--reset`, sinon un trajet rechargé garderait les positions de l'essai précédent.

## Cohérence et CAP

### Choix CAP

Cassandra est un système **AP** : sans maître, chaque réplica accepte lectures et écritures, et une coupure réseau
n'arrête pas le service (disponibilité et tolérance au partitionnement). La cohérence se règle **requête par requête**
par le niveau de cohérence : on paie la cohérence (une majorité de réplicas) seulement là où une erreur coûte cher.

- **Là où une erreur coûte cher, on choisit C** : l'unicité d'un email, une place vendue deux fois, un avis compté deux
  fois. Ces écritures passent par des **transactions légères** (`IF NOT EXISTS`, `IF … = ?`, protocole Paxos) : elles
  refusent d'écrire plutôt que d'écrire faux, et répondent 503 si la majorité des réplicas est injoignable.
- **Ailleurs, on choisit A** : une position GPS, une note moyenne ou une liste d'avis lue avec quelques secondes de
  retard ne trompe personne. Ces lectures et écritures demandent un seul réplica (`ONE`, `LOCAL_ONE`) et restent
  servies même si d'autres réplicas sont en panne.
- **Règle `R + W > N`** : une lecture en `LOCAL_QUORUM` après une écriture en `LOCAL_QUORUM` (2 réplicas sur 3, dans le
  même datacenter) voit toujours cette écriture. C'est le niveau le plus
  utilisé par les models, passé requête par requête (le client n'en fixe pas par défaut).
- **Copies dans les autres bases** : MongoDB (`trips_search`) et Redis ne reçoivent que des copies reconstructibles,
  mises à jour après l'écriture dans Cassandra, par les événements du Stream `events:trips` (Q13, Q14, Q17) ou, pour
  un trajet publié (Q6, qui ne publie pas encore d'événement), par la reconstruction. Elles sont **cohérentes à
  terme** : quelques millisecondes de retard en temps normal, et une reconstruction (`npm run reindex:mongo`) si un
  événement est perdu ([architecture/analyse-bdd.md](../architecture/analyse-bdd.md)).
- **Un seul nœud en local** : facteur de réplication 1, donc tous les niveaux sont équivalents sur la machine de
  développement. Les choix ci-dessous valent pour la cible à 3 réplicas par datacenter (voir « Keyspace »).

### Niveau par usage

Niveaux réellement passés au driver par les models (`backend/models/`) et les scripts (`scripts/lib/`).

| Usage | Requêtes | Niveau | Pourquoi |
|---|---|---|---|
| Inscription : réserver l'email | Q1 | `LOCAL_QUORUM` + sériel `SERIAL` (`IF NOT EXISTS`) | Deux comptes sur le même email seraient irréparables. `SERIAL` et non `LOCAL_SERIAL` : avec deux datacenters, deux inscriptions simultanées dans deux DC pourraient réussir |
| Connexion, profil | Q2, Q3 | `LOCAL_QUORUM` | Un mot de passe ou un rôle qui vient de changer doit être pris en compte tout de suite (bannissement) |
| Publier un trajet | Q6 | `LOCAL_QUORUM` (`BATCH` logué) | Le trajet et ses deux copies arrivent ensemble ou se rejouent ensemble |
| Modifier, supprimer un trajet (prévu) | Q8 | `LOCAL_QUORUM` + `SERIAL` (`IF version = ?`) | Deux modifications simultanées ne doivent pas s'écraser ; `version` ordonne les événements |
| Détail d'un trajet | Q7 | `LOCAL_QUORUM` | Les places restantes affichées doivent être celles qu'on va réserver |
| Recherche de repli | Q10 | `LOCAL_ONE` | Liste indicative ; la réservation relit le trajet en `SERIAL` avant d'écrire. Même choix prévu pour Q9 (`trips_by_driver`, écrite mais pas encore lue par l'API) |
| Réserver, annuler | Q13, Q14 | `LOCAL_QUORUM` + `SERIAL` (`IF seats_left = ? AND version = ?`, `IF status = ?`) | Jamais deux passagers sur la dernière place, jamais une place rendue deux fois |
| Relecture après un délai dépassé | Q1, Q13, Q14, Q17 et les scripts de chargement | `SERIAL` | Une transaction légère en doute (*timeout*) a peut-être été appliquée : seule une lecture `SERIAL` le dit sûrement |
| Réservations d'un passager, passagers d'un trajet | Q15, Q16 | `LOCAL_QUORUM` | Le droit de noter et la liste des passagers dépendent du statut `confirmed` |
| Noter | Q17 | `LOCAL_QUORUM` + `SERIAL` (`IF NOT EXISTS`) ; compteurs en `LOCAL_QUORUM`, jamais renvoyés | Un avis par auteur, cible et trajet ; un incrément rejoué compterait deux fois |
| Avis reçus, note moyenne | Q18, Q19 | `LOCAL_ONE` (relecture de sa propre note en `LOCAL_QUORUM` pour l'événement) | Lecture publique : quelques secondes de retard sans conséquence |
| Positions : écriture et historique | Q20, Q22 | `ONE` | Une position toutes les 5 s par trajet : la suivante remplace une position perdue ; le débit prime |
| Position actuelle | Q21 | Redis seul (repli `ONE` sur la dernière ligne prévu, non livré) | Donnée de temps réel, périmée en quelques secondes |
| Santé de l'API | `/api/health` | `ONE` | Dire si au moins un nœud répond |

## Volumétrie

### Jeux de données

| Jeu | Chargement | Comptes | Trajets | Réservations | Autres tables |
|---|---|---|---|---|---|
| Démo (recette) | `database/seed-users.cql`, `npm run seed:trips` | 6 (un par rôle, un banni, deux conducteurs) | 16, à venir (J + 1 à J + 6) | aucune | aucun avis, aucune position |
| Open data (issue #12) | `npm run import:open-data` ([database/open-data.md](../../database/open-data.md)) | jusqu'à 1 000 conducteurs et 4 000 passagers générés | 20 000 par défaut, 200 000 au plus, trajets passés (`done`) du registre de preuve de covoiturage | une `confirmed` par passager du trajet | aucun avis (à poster sur ces trajets `done`) |
| Charge (issue #40) | `npm run load:users` ([charge-utilisateurs.md](charge-utilisateurs.md)) | 1 000 utilisateurs simultanés | ceux de la base | créées par le test | — |
| Charge des positions | `npm run load:positions -- --cassandra` ([charge-positions.md](charge-positions.md)) | — | 2 000 trajets suivis | — | jusqu'à 10 000 positions/s, supprimées après le test |

Le fichier source du registre fait environ 337 Mo et 996 000 trajets par mois (novembre 2026) : l'import n'en garde
qu'un échantillon, le même à chaque relance.

### Taille des partitions

Une table par requête multiplie les écritures (une réservation écrit 6 tables, copies `seats_left` comprises) mais garde chaque lecture sur **une
seule partition**, de taille bornée :

| Table | Une partition contient | Ordre de grandeur |
|---|---|---|
| users, users_by_email, trips, bookings | une ligne | quelques centaines d'octets |
| trips_by_route_date | les trajets d'un axe et d'un jour | quelques dizaines de lignes, même sur Paris → Lyon |
| trips_by_driver, bookings_by_user | l'historique d'une personne | quelques centaines de lignes en plusieurs années, lu par page |
| bookings_by_trip, reviews_by_trip | un trajet | une ligne par passager ayant réservé (annulations comprises), et 2 avis par passager |
| reviews_by_user | les avis reçus par une personne | grandit avec l'activité, sans borne dure ; lu par page |
| user_rating | une personne | 2 lignes (conducteur, passager) |
| positions_by_trip | un trajet et un jour UTC | une position toutes les 5 s : 720 lignes par heure de route, environ 17 000 pour une journée entière (cas limite), d'où la partition par jour |

**Débit mesuré** (09/12/2026, un nœud, [charge-positions.md](charge-positions.md)) : Cassandra tient 10 000
positions/s en `ONE` sans erreur, 2 ms au p95, soit 25 fois les 400 positions/s estimées pour 2 000 trajets en cours.
