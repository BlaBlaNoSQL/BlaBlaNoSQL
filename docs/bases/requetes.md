# Requêtes de l'application (modélisation *query-first*)

La liste de toutes les requêtes que l'application fait aux bases, écrite **avant** les tables : en NoSQL, on modélise pour
les requêtes, pas pour les données. Chaque ligne dit quelle base et quelle structure la servent, avec quelle clé et quel
niveau de cohérence. Tenue par l'Architecte NoSQL ; une route ajoutée au [contrat d'API](../api/api-rest.md) ajoute sa
ligne ici dans la même PR.

Références : [architecture/analyse-bdd.md](../architecture/analyse-bdd.md) (pourquoi trois bases),
[cassandra.md](cassandra.md) (tables Cassandra), [redis.md](redis.md) (clés Redis et événements),
[seconde-base.md](seconde-base.md) (Redis et MongoDB). Versions : [equipe/versions.md](../equipe/versions.md).

## Règles

- **Cassandra est la seule référence.** Toute écriture métier va d'abord dans Cassandra ; Redis et MongoDB n'en gardent
  que des copies ou des états dérivés, reconstructibles.
- **Une requête Cassandra lit une seule partition**, désignée par sa clé complète. Jamais d'`ALLOW FILTERING`.
- **Une même donnée écrite dans plusieurs tables** : `BATCH` logué. Puis, si une copie en dépend, un événement dans le
  Stream `events:trips` ([redis.md](redis.md)). **Exception** : une table écrite par transaction légère n'entre pas
  dans ce `BATCH`, qui toucherait plusieurs partitions ; elle est écrite seule, puis ses copies (`users` et
  `users_by_email`, `trips` dans Q8, `bookings` dans Q13). Ne pas la remettre dans un `BATCH`.
- Cohérence : `LOCAL_QUORUM` pour les comptes, les trajets et les réservations ; `ONE` pour les positions
  ([architecture.md](../architecture/architecture.md)). Exceptions voulues, en `LOCAL_ONE` : les lectures publiques où une
  donnée en retard de quelques secondes ne trompe personne (Q10 recherche de repli, Q18 avis, Q19 note moyenne).
- **Une colonne modifiée par une transaction légère (`IF …`) l'est toujours par une transaction légère.** Cassandra ne
  garantit rien quand une écriture simple et une transaction légère touchent la même ligne en même temps.
- **Transaction légère puis `BATCH` ne forment pas une seule opération.** Si le `BATCH` échoue, l'API défait la première
  étape (compensation) avant de répondre une erreur ; Q13 et Q14 le précisent. Q17 ne défait rien : sa seconde
  écriture est idempotente et réparée au nouvel essai ([cassandra.md](cassandra.md), « Avis et note moyenne »), et Q8 non
  plus (« Copies de Q8 »).

## Socle (v0.1)

| #   | Besoin                         | Route                | Base et structure                          | Accès                                      | Cohérence |
| --- | ------------------------------ | -------------------- | ------------------------------------------ | ------------------------------------------ | --------- |
| Q0  | État des bases                 | `GET /health`        | Cassandra, Redis, MongoDB                  | `SELECT release_version FROM system.local`, `PING`, `db.runCommand({ ping: 1 })` ; résultat gardé quelques secondes | `ONE`     |

## Comptes (v0.2)

| #   | Besoin                              | Route                    | Base et structure                        | Accès                                         | Cohérence            |
| --- | ----------------------------------- | ------------------------ | ---------------------------------------- | --------------------------------------------- | -------------------- |
| Q1  | Inscription, e-mail unique          | `POST /auth/register`    | Cassandra `users`, puis `users_by_email` | `INSERT INTO users … IF NOT EXISTS` (`user_id` neuf), puis `INSERT INTO users_by_email … IF NOT EXISTS` ; e-mail pris : `DELETE FROM users … IF EXISTS` ; issue inconnue : relecture en `SERIAL` ([cassandra.md](cassandra.md), « Écritures ») | `SERIAL` + `LOCAL_QUORUM` |
| Q2  | Connexion par e-mail                | `POST /auth/login`       | Cassandra `users_by_email`               | Partition `email`                             | `LOCAL_QUORUM`       |
| Q3  | Profil par identifiant              | `GET /auth/me`           | Cassandra `users`                        | Partition `user_id`                           | `LOCAL_QUORUM`       |
| Q4  | Tentatives de connexion par IP et par e-mail | `POST /auth/login` | Redis `login:attempts:<ip>`, `login:attempts:email:<email_hmac>` | `INCR` + `EXPIRE … NX` sur chaque compteur, **avant** Q2, que le compte existe ou non | — |
| Q5  | Jeton révoqué avant expiration      | toute route protégée     | Redis `jwt:revoked:<jti>`, `jwt:revoked-before:<user_id>` | `MGET` des deux clés en un aller-retour ; Redis injoignable : refus 503 | — |
| Q5b | Renouvellement du jeton             | `POST /auth/refresh`     | Redis `jwt:refresh:<jti>`, `jwt:refresh-used:<jti>` | `GETDEL`, puis `SET … EX 604800` ; l'ancien `jti` gardé dans `jwt:refresh-used` ([securite/jwt.md](../securite/jwt.md)) | — |

## Trajets et réservations (v0.3)

| #   | Besoin                                  | Route                          | Base et structure                                                    | Accès                                                         | Cohérence      |
| --- | --------------------------------------- | ------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------- | -------------- |
| Q6  | Publier un trajet                       | `POST /trips`                  | Cassandra `trips` + `trips_by_route_date` + `trips_by_driver`        | `BATCH` logué (`trips.version = 1`), puis événement `trip.created` (`version` 1) | `LOCAL_QUORUM` |
| Q7  | Détail d'un trajet                      | `GET /trips/:id`               | Cassandra `trips`                                                    | Partition `trip_id`                                           | `LOCAL_QUORUM` |
| Q8  | Modifier ou supprimer un trajet         | `PUT`, `DELETE /trips/:id`     | Les trois tables de Q6                                               | Lecture Q7 (propriétaire), puis de la ligne en `SERIAL` (version, anciennes clés) ; une transaction légère sur `trips` qui augmente `version` de 1, conditionnée par la version et les clés lues (`IF version = ? AND origin_key = ? AND destination_key = ? AND departure_time = ?`, plus `AND seats_left = ? AND seats_total = ?` si le nombre de places change ; refusée : relire et recommencer ; ligne absente, reconnue à `[applied] = false` sans `origin_key` ni `seats_left` dans la réponse (le driver les lit `undefined` ; jamais sur `version` seule, vide sur un trajet de démo qui existe) : 404, sans nouvel essai) ; suppression conditionnée de même (`DELETE FROM trips … IF version = ? AND origin_key = ? AND destination_key = ? AND departure_time = ?`), pour que son `BATCH` efface bien les copies en place ; puis `BATCH` logué sur les deux copies seulement ([cassandra.md](cassandra.md), « Écritures ») ; événement `trip.updated` ou `trip.deleted` ; départ ou arrivée changé : itinéraire redemandé et `trip_routes` réécrite (Q27) | `SERIAL` + `LOCAL_QUORUM` |
| Q9  | Mes trajets publiés                     | `GET /users/me/trips`          | Cassandra `trips_by_driver`                                          | Partition `driver_id`, tri `departure_time DESC`, paginé      | `LOCAL_QUORUM` |
| Q10 | Recherche par départ, arrivée et date   | `GET /trips/search`            | Cassandra `trips_by_route_date` (recherche de repli)                 | Partition `(origin_key, destination_key, day)` : villes normalisées, jour à l'heure de Paris ([cassandra.md](cassandra.md)) ; tri `departure_time` | `LOCAL_ONE`    |
| Q11 | Recherche multicritère                  | `GET /trips/search`            | MongoDB `trips_search`, résultat mis en cache dans Redis             | Index composé axe + date + prix ; filtres places, note, options ; cache `search:<hash>` 60 s | lecture sur le primaire |
| Q12 | Départs autour d'un point               | `GET /trips/nearby`            | MongoDB `trips_search`                                               | `$geoNear` sur l'index `2dsphere` de `origin.location`        | lecture sur le primaire |
| Q13 | Réserver des places, une seule fois par passager | `POST /trips/:id/bookings` | Cassandra `bookings_by_trip`, `trips`, puis `bookings` + `bookings_by_user` | Quatre transactions légères et une écriture simple : détail sous ce tableau ; événement `booking.created` | `SERIAL` + `LOCAL_QUORUM` |
| Q14 | Annuler une réservation, une seule fois | `DELETE /bookings/:id`         | Cassandra `bookings`, `trips`, `bookings_by_trip`, `bookings_by_user` | Annulation par transaction légère **avant** de rendre les places : détail sous ce tableau ; événement `booking.cancelled` | `SERIAL` + `LOCAL_QUORUM` |
| Q15 | Mes réservations                        | `GET /users/me/bookings`       | Cassandra `bookings_by_user`                                         | Partition `user_id`, tri `created_at DESC`, paginé            | `LOCAL_QUORUM` |
| Q16 | Passagers d'un trajet                   | `GET /trips/:id/bookings`      | Cassandra `bookings_by_trip`                                         | Partition `trip_id` entière ; l'API ne garde que les lignes `confirmed` (`status` n'est pas dans la clé) | `LOCAL_QUORUM` |

### Réserver et annuler, étape par étape

Deux demandes identiques peuvent arriver en même temps (double clic, nouvel essai du réseau). Chaque étape qui ne doit
compter qu'une fois est donc une transaction légère ; une étape non appliquée arrête la requête, sauf mention
contraire.

**Version du trajet.** `trips.version` vaut 1 à la publication (Q6) et **chaque transaction légère sur `trips`** (Q8,
étape 2 de Q13 et sa compensation, étape 4 de Q14) écrit `version = v + 1` et ajoute `AND version = ?` (la valeur `v`
lue) à sa condition. Refusée parce que la version a changé : relire et recommencer, comme quand `seats_left` a changé,
**5 essais au plus**, puis 503 (toute écriture sur le trajet relance les autres). Une réservation peut donc aussi être
réessayée après une modification du trajet (prix changé, par exemple), plus seulement après une autre réservation.
Les versions d'un trajet suivent l'ordre de ses écritures, et un événement de version `v` décrit l'état du trajet après
l'écriture `v` : le consommateur **ignore une version strictement plus petite** que celle de sa copie et **applique une
version égale** (sans effet si la copie a déjà cet état, [redis.md](redis.md)). Deux événements peuvent en effet porter
la même version : celui de l'écriture `v` et celui d'une étape qui relit `v` (paragraphe suivant) ; ignorer l'égalité
perdrait le second arrivé, par exemple le nouveau prix d'un `trip.updated` doublé par une annulation rejouée.
La suppression (Q8, `DELETE … IF version = ?`) n'écrit pas de version : l'événement `trip.deleted` porte la **version
lue plus 1**, que rien d'autre ne porte ([cassandra.md](cassandra.md)). La copie d'un trajet supprimé n'est de toute
façon plus jamais réécrite ([mongodb.md](mongodb.md), « Le consommateur trip-indexer »).
Un trajet écrit avant cette colonne a `version` à `null`. Le 0 ne sert qu'à calculer la nouvelle version (`null` + 1 =
1) : la condition reçoit la valeur lue, `IF version = null`. Mettre 0 dans la condition la ferait refuser à chaque
nouvel essai, sans fin. Une version vide ne veut pas dire que la ligne est absente : l'absence se lit sur `origin_key`
ou `seats_left`.

**Rendre des places** (étape 4 de Q14, compensation de Q13) fait **20 essais au plus**, avec une courte pause aléatoire
entre deux : un refus veut seulement dire qu'une autre écriture est passée, et abandonner perdrait les places pour de
bon (la ligne du passager est déjà `cancelled`). Après le dernier, l'API journalise la réservation, le trajet et le
nombre de places à rendre à la main, puis répond 503. Si le dernier essai a dépassé son délai, les places ont pu être
rendues : le journal le dit, et il faut relire `seats_left` avant de corriger.

**Copies de `seats_left`.** Après chaque écriture de `seats_left` appliquée, l'API met à jour `trips_by_driver` et
`trips_by_route_date` (écritures simples ; un échec est journalisé sans faire échouer la requête), avec les clés lues
pour cette même version. Si le trajet a changé entre la lecture et l'écriture, les copies ne sont pas touchées : Q8 a pu
déplacer le trajet, et une écriture simple recréerait une copie sous ses anciennes clés. Conséquence : après un refus
(une autre réservation est passée avant), la copie n'est pas écrite et garde la valeur de la dernière écriture qui a
abouti du premier coup (par exemple 1 place affichée sur un trajet devenu complet), jusqu'à la prochaine écriture ou la
réindexation. Elles sont écrites juste après l'étape 2 (et l'étape 4 de Q14), avant `bookings`.

**Copies de Q8.** Le `BATCH` des deux copies efface les lignes à toutes les clés lues pendant la requête, sauf celle que
le trajet garde, puis écrit les nouvelles. Dans un même `BATCH`, effacer et écrire la même ligne la perdrait (même
horodatage, l'effacement gagne). Il est idempotent, donc réessayé par le driver. S'il échoue encore, l'API journalise les
anciennes clés, publie l'événement et répond un **succès**, sans compensation : le trajet est écrit et Q7 fait foi. Une
erreur ferait réessayer une écriture déjà faite, sans rien réparer (anciennes clés perdues pour un `PUT`, 404 pour un
`DELETE`).

**Délai dépassé sur Q8.** L'API relit la ligne en `SERIAL`. Modification : si `version` a changé et que la ligne porte
toutes les valeurs demandées, elle est faite ; sinon, nouvel essai à partir de la ligne relue (la différence de places
est recalculée, donc jamais appliquée deux fois). Suppression : ligne absente, elle est faite (204, pas 404) ; sinon,
nouvel essai. Ces essais comptent dans les 5. Si la relecture échoue : 503, doute journalisé avec les clés lues ; les
copies et l'événement peuvent alors manquer.

**Événements quand aucune version n'est écrite.** L'événement qui suit une transaction légère sur `trips` porte la
version qu'elle a écrite. Quand une étape n'écrit pas `trips` (annulation rejouée, trajet supprimé entre-temps), l'API
relit `trips` en `SERIAL` : ligne présente, l'événement porte la version et `seats_left` lus (le consommateur l'ignore
s'il les a déjà) ; ligne absente, **pas d'événement** (`trip.deleted` a déjà marqué la copie supprimée). Ligne
présente mais `version` vide (trajet écrit avant la colonne) : pas d'événement non plus, la version d'un événement est
un entier ≥ 1 ; la copie de ce trajet se rattrape avec le script de reconstruction (issue #19).

**Q13, réserver** :

1. **Réclamer la ligne du passager** : `INSERT INTO bookings_by_trip (trip_id, user_id, booking_id, seats, first_name,
   last_name, status, …) VALUES (…, 'pending', …) IF NOT EXISTS`. Non appliquée : si la ligne existante est
   `cancelled`, la reprendre avec `UPDATE … SET status = 'pending', booking_id = ?, seats = ?, first_name = ?,
   last_name = ?, created_at = ? IF status = 'cancelled'` (nom actuel du profil, date de cette réservation) ; sinon le
   passager a déjà réservé : 409. Délai dépassé sur l'une ou l'autre : relire la ligne en `SERIAL` ; `pending` avec notre
   `booking_id`, continuer ; absente, ou encore `cancelled` après une reprise, renvoyer (**trois fois au plus**, puis
   503) ; à un autre `booking_id` : 409.
2. **Prendre les places** : `UPDATE trips SET seats_left = ?, version = ? IF seats_left = ? AND status = 'planned'
   AND version = ?`, avec la valeur lue moins `seats` et la version lue plus 1 ; nouvel essai si `seats_left` ou
   `version` a changé. Moins de `seats` places restantes, ou trajet qui n'est plus `planned` (annulé, en cours, terminé,
   supprimé) : défaire l'étape 1 (`UPDATE bookings_by_trip SET status = 'cancelled' … IF status = 'pending'`), puis 409.
3. **Écrire la réservation** : `INSERT INTO bookings (…, status) VALUES (…, 'confirmed') IF NOT EXISTS`, une
   transaction légère comme toute écriture de `bookings.status` (Q14 la change aussi) ; elle ne peut pas entrer dans
   un `BATCH` avec `bookings_by_user`, qui est sur une autre partition. Délai dépassé : relire la ligne
   en `SERIAL` ; absente, renvoyer l'`INSERT` (**trois fois au plus**, puis 503 : la ligne de l'étape 1 reste `pending`
   et relève du nettoyage des « Limites connues ») ; présente, continuer avec son `status`. Un renvoi ne peut donc
   jamais remettre `confirmed` une réservation que le passager vient d'annuler. Ne compenser que sur un échec certain
   (requête refusée, aucun nœud joignable). Une relecture qui trouve la ligne lève le doute : un échec qui suit (sur
   `bookings_by_user`, par exemple) se compense normalement.
   Dans les deux cas (ligne écrite, ou trouvée présente à la relecture), écrire ensuite `bookings_by_user` (écriture
   simple, idempotente) avec le `created_at` et le `status` de la ligne `bookings`. Après une reprise, c'est une
   nouvelle ligne (nouveau `booking_id`, nouveau `created_at`) : l'ancienne reste, `cancelled`, comme historique de
   l'ancienne réservation.
4. **Confirmer** : `UPDATE bookings_by_trip SET status = 'confirmed' … IF status = 'pending' AND booking_id = ?`, puis
   relire `bookings` en `SERIAL` : si le passager a annulé entre-temps (`cancelled`), terminer son annulation (étapes 3
   à 5 de Q14) et répondre 409 `BOOKING_CANCELLED` (le 201 annonce toujours une réservation `confirmed`), sinon
   événement `booking.created`. Même relecture quand la compensation découvre que l'étape 4 est passée malgré l'erreur.
   Relecture en échec : **trois essais**, puis 201 et `booking.created` quand même (la réservation est confirmée ; une
   annulation faite entre-temps trouve la ligne `confirmed` à l'étape 3 de Q14 et rend elle-même les places). Le
   nettoyage des lignes `pending` fait la même relecture après avoir confirmé une ligne.

Si l'étape 3 ou 4 échoue, compenser dans le même ordre que Q14 :

1. `UPDATE bookings_by_trip SET status = 'cancelled' … IF status = 'pending' AND booking_id = ?`. Non appliquée parce
   que la ligne est `confirmed` : l'étape 4 est passée malgré l'erreur, la réservation est faite, réponse 201 sans rien
   défaire. Issue inconnue (délai dépassé) : relire la ligne en `SERIAL` ; `cancelled` avec notre `booking_id` veut
   dire que la transaction est passée, continuer aux étapes 2 et 3 ; `pending` : la renvoyer.
2. Seulement si l'étape 1 de la compensation est appliquée : rendre les places comme à l'étape 4 de Q14
   (`IF seats_left = ? AND version = ?`, **sans** condition sur `status` : le trajet a pu démarrer ou être annulé
   entre-temps), puis événement `booking.cancelled` avec la version écrite et `seats_left`, pour que la copie de
   recherche récupère ces places.
3. Si l'étape 3 était passée : `UPDATE bookings SET status = 'cancelled' … IF status = 'confirmed'`, puis
   `bookings_by_user` en `cancelled`, **même si l'étape 2 a échoué** (sinon « Mes réservations » montrerait une
   réservation qu'aucune place ne couvre). Puis répondre une erreur (celle de l'étape 2 si elle a échoué).

**Q14, annuler** :

1. Lire `bookings` par `booking_id` : la réservation appartient-elle à l'utilisateur ? Sinon 403 (404 si elle n'existe
   pas).
2. **Annuler la réservation** : `UPDATE bookings SET status = 'cancelled' WHERE booking_id = ? IF status =
   'confirmed'`. Non appliquée (déjà annulée) : continuer quand même à l'étape 3, pour terminer une annulation
   interrompue par un arrêt de l'API.
3. **Libérer la ligne du passager** : `UPDATE bookings_by_trip SET status = 'cancelled' WHERE trip_id = ? AND
   user_id = ? IF status = 'confirmed' AND booking_id = ?`. Non appliquée : la ligne est déjà `cancelled` (places déjà
   rendues), ou encore `pending` parce que Q13 n'a pas fini (ses places seront rendues par Q13, qui relit `bookings`
   après son étape 4, ou par le nettoyage des « Limites connues ») ; dans les deux cas, faire quand même l'étape 5
   (écriture simple, idempotente), qu'un arrêt de l'API a pu sauter, puis réponse 204.
4. **Rendre les places**, seulement si l'étape 3 a été appliquée : `UPDATE trips SET seats_left = ?, version = ?
   IF seats_left = ? AND version = ?`, avec la valeur lue plus `seats` et la version lue plus 1 ; nouvel essai si une
   valeur a changé. Trajet supprimé entre-temps (ligne absente) : étape passée **sans nouvel essai**, il n'y a plus de
   places à rendre.
5. Mettre à jour `bookings_by_user`, puis événement `booking.cancelled` (version écrite à l'étape 4 ; sans étape 4, voir
   « Événements quand aucune version n'est écrite »).

Seule l'étape 3 décide si des places sont rendues : deux annulations simultanées, ou une annulation reprise après un
arrêt, ne les rendent qu'une fois.

**Limites connues** (à traiter si le temps le permet) :

- API arrêtée pendant Q13, ou 503 après les trois envois de l'étape 3 : la ligne de l'étape 1 reste `pending`, et le
  passager reçoit 409 s'il réserve à nouveau ; si l'étape 2 était passée, les places restent prises. Piste : un
  nettoyage des lignes `pending` plus anciennes qu'une minute, selon la ligne `bookings` de leur `booking_id` :
  `confirmed` (l'étape 3 est passée), écrire `bookings_by_user` avec le `created_at` et le `status` lus (un arrêt entre
  `bookings` et `bookings_by_user` l'a peut-être sauté ; sans elle, le passager ne voit ni ne peut annuler sa
  réservation), puis terminer l'étape 4 ; absente ou `cancelled` (passager qui a annulé
  entre-temps), repasser la ligne en `cancelled` (`IF status = 'pending' AND booking_id = ?`) et, si c'est appliqué,
  rendre ses places.
- Q13, relecture finale en échec trois fois (réponse 201) alors que le passager a annulé entre les étapes 3 et 4 :
  son annulation a déjà répondu 204 (son étape 3 refusée sur une ligne encore `pending`), puis l'étape 4 confirme la
  ligne. `bookings` et `bookings_by_user` sont `cancelled`, `bookings_by_trip` est `confirmed` et les places restent
  prises. Très rare (annulation à quelques millisecondes et trois lectures en échec) : l'API journalise la réservation
  et le trajet à vérifier.
- API arrêtée entre les étapes 3 et 4 de Q14, ou étape 4 qui épuise ses 20 essais : la réservation est annulée mais ses
  places ne sont pas rendues. Le second cas est journalisé (réservation, trajet, places) pour une correction à la main.
- Délai dépassé sur l'étape 3 de Q14 alors qu'elle est appliquée : 503, et au nouvel essai la ligne est déjà
  `cancelled`, donc les places ne sont pas rendues. Une relecture `SERIAL` ne distingue pas notre transaction d'une
  annulation simultanée (qui rendrait elle-même les places) : l'API journalise le doute. Correction possible : une
  colonne qui dit quelle annulation a libéré la ligne.
- Q13 : après un délai dépassé à l'étape 3, toute erreur qui suit (relecture comprise) est un doute : rien n'est
  défait, la ligne reste `pending` comme après les trois envois.
- Q8, deux modifications du même trajet à quelques millisecondes, ou une modification suivie d'une suppression : les
  transactions légères passent dans l'ordre, mais pas les `BATCH` des copies, qui sont des écritures simples. Les copies
  peuvent alors garder l'ancienne ville en plus de la nouvelle, ou un trajet supprimé qui mène à une 404. Accepté, comme
  l'écart des copies de `seats_left` ([cassandra.md](cassandra.md)) : les copies ne servent qu'à l'affichage, Q7 fait
  foi. `trips.version` ne suffit pas à corriger ce cas : utilisée en `USING TIMESTAMP`, elle serait bien plus petite
  que l'horodatage réel des copies écrites par Q6, et chaque modification serait ignorée. Il faudrait dater aussi Q6
  avec la même échelle ; à voir avec le pôle API si le cas gêne.

## Évaluations et géolocalisation (v0.4)

| #   | Besoin                                       | Route                              | Base et structure                                         | Accès                                                         | Cohérence      |
| --- | -------------------------------------------- | ---------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------- | -------------- |
| Q17 | Noter un participant, une seule fois         | `POST /trips/:id/reviews`          | Cassandra `bookings_by_trip` et `trips` (participation), `reviews_by_trip`, `reviews_by_user`, `user_rating` | Trajet `done` seulement (sinon 409 `TRIP_NOT_DONE`) ; seulement le conducteur et un passager, l'un sur l'autre : le conducteur (`trips.driver_id`, Q7) note un passager `confirmed` (Q16), un passager `confirmed` note le conducteur ; auteur non participant ou cible qui n'est pas sa contrepartie (passager vers passager, conducteur vers non-passager) : 403 ; `INSERT … IF NOT EXISTS` sur `(trip_id, author_id, target_id)` (déjà là : `reviews_by_user` réécrit depuis la ligne lue, puis 409 `ALREADY_REVIEWED` ; délai dépassé : relecture `SERIAL`, trois envois au plus puis 503) ; puis `reviews_by_user`, écriture idempotente envoyée avec `isIdempotent: true` (réessayée par le driver ; échec : 503 sans compensation, réparée au nouvel essai du client) ; puis compteurs de Q19 pour le rôle de la personne notée, **une seule fois, sans nouvel essai automatique** (un échec est journalisé, l'avis reste et la réponse est 201, sans événement : `trips_search.driver.rating` reste en retard jusqu'au prochain avis sur ce conducteur ou la reconstruction, qui relit `user_rating`, issue #122) ; puis, seulement si la personne notée est le conducteur, relecture de sa note de conducteur en `LOCAL_QUORUM` et événement `review.created` ([cassandra.md](cassandra.md), « Avis et note moyenne ») | `SERIAL` + `LOCAL_QUORUM` |
| Q18 | Avis reçus par un utilisateur                | `GET /users/:id/reviews`           | Cassandra `reviews_by_user`                               | Partition `target_user_id`, tri `created_at DESC`, paginé     | `LOCAL_ONE`    |
| Q19 | Note moyenne                                 | `GET /users/:id/rating`            | Cassandra `user_rating` (compteurs)                       | Partition `user_id`, ligne `role` (`driver` par défaut, ou `passenger` : rôle de la personne notée) ; moyenne = somme / nombre, à la lecture | `LOCAL_ONE`    |
| Q20 | Enregistrer une position                     | `POST /trips/:id/positions`        | Cassandra `positions_by_trip`, puis Redis                 | `INSERT` par lot, sans lecture ; progression calculée le long de l'itinéraire (Q27) ; puis un script Redis en un aller-retour, ignoré si une position plus récente est déjà enregistrée ([redis.md](redis.md)) | `ONE`          |
| Q21 | Position actuelle                            | `GET /trips/:id/positions/current` | Redis `{trip:<id>}:pos`                                   | `HGETALL` ; si la clé a expiré : dernière ligne de Q22        | —              |
| Q22 | Historique des positions (rejeu)             | `GET /trips/:id/positions`         | Cassandra `positions_by_trip`                             | Partition `(trip_id, day)` (`day` en UTC), plage sur `ts` (`from`, `to` inclus) ; une requête par jour couvert, 7 jours au plus ([cassandra.md](cassandra.md)) | `ONE`          |
| Q23 | Progression du trajet                        | `GET /trips/:id/progress`          | Redis `{trip:<id>}:pos`                                   | `HGET … progress`, calculée à l'écriture (Q20)                | —              |
| Q24 | Suivi en direct                              | `GET /trips/:id/positions/stream`  | Redis, canal `trip:<id>`                                  | `positionModel.subscribe` sur la connexion d'abonnement partagée, un écouteur par client (Server-Sent Events) ; méthode encore à confirmer ([AGENTS.md](../../AGENTS.md) §7) | —              |
| Q25 | Véhicules en circulation autour d'un point   | `GET /trips/live`                  | Redis `trips:live`                                        | `GEOSEARCH … BYRADIUS` ; les trajets muets depuis 10 min sont retirés chaque minute (`purgeStale`) | —              |
| Q26 | Statistiques : axes demandés, prix moyen, remplissage | `GET /stats/routes` | MongoDB `trips_search`                                    | Pipeline d'agrégation : `$match` sur la période de départ (index `departure_seats`), `$group` par axe, tri par nombre de trajets ([mongodb.md](mongodb.md), « Statistiques ») | secondaire possible |
| Q27 | Itinéraire d'un trajet                       | interne (Q6, Q20)                  | Cassandra `trip_routes`                                   | Écrit une fois à la publication (Q6) ; lu à la première position reçue, puis gardé en mémoire par l'API jusqu'à la fin du trajet | `LOCAL_QUORUM` |
| Q28 | Statistiques d'un conducteur : trajets, prix moyen, remplissage, note | aucune pour l'instant (à proposer au pôle API) | MongoDB `trips_search` | Pipeline d'agrégation : `$match` sur `driver.id` (index `driver_id`), un `$group` ([mongodb.md](mongodb.md), « Statistiques ») | secondaire possible |

## Ce que cette liste change pour les tables

À valider par les responsables de la base principale, puis à reporter dans [cassandra.md](cassandra.md) avant d'être codé.
`bookings` et `bookings_by_trip` y sont depuis la #70 (tables des trajets et des réservations), `reviews_by_trip`,
`reviews_by_user` et `user_rating` depuis la #34 ; reste :

| Table proposée     | Clé de partition | Clustering                 | Pourquoi                                                                                              |
| ------------------ | ---------------- | -------------------------- | ----------------------------------------------------------------------------------------------------- |
| `trip_routes`      | `trip_id`        |                            | Q27 : itinéraire routier du trajet, `points` (`frozen<list<frozen<tuple<double, double>>>>`, latitude puis longitude : écrit une fois, lu d'un bloc), `distance_m`, `source` (service qui l'a calculé), `created_at`. Une seule ligne par trajet : écrite à la publication (Q6), réécrite si Q8 change le départ ou l'arrivée ; écrite avec `IF NOT EXISTS` quand elle est demandée à la première position, pour qu'un seul appel l'emporte |

Limite des compteurs de `user_rating` : un incrément rejoué (nouvel essai après un délai dépassé) compte deux fois, et
Cassandra ne permet pas de le détecter. D'où la règle de Q17 : pas de nouvel essai automatique. Le compteur peut aussi
manquer un avis (incrément en échec, ou 503 sur `reviews_by_user` puis 409 au nouvel essai). Si la note s'écarte des
avis, on la recalcule depuis `reviews_by_user` (une partition par utilisateur) : procédure dans
[cassandra.md](cassandra.md), « Recalculer une note », script `npm run reconcile:ratings` (issue #122). Option écartée
le 09/12/2026 (issue #34) : ne pas avoir de compteurs et calculer la moyenne depuis `reviews_by_user` à la lecture, mise
en cache ; l'issue demande des compteurs, lus sans calcul.

À noter aussi pour [cassandra.md](cassandra.md) : le keyspace donné en exemple (`'dc1': 3`) ne fonctionne pas en local. Le
datacenter s'appelle `datacenter1` et n'a qu'un nœud. Le keyspace est donc créé par le service `cassandra-init` de
`docker-compose.yml`, avec `{'datacenter1': 1}` ; les scripts `.cql` créent seulement les tables
([securite.md](securite.md), §2).

## Pour le pôle API

- Q0, Q12, Q25 et Q26 ont ajouté quatre routes au [contrat d'API](../api/api-rest.md) : `GET /health`,
  `GET /trips/nearby`, `GET /trips/live` et `GET /stats/routes`.
- **Statistiques (Q26, Q28)** : `tripStatsService.routeStats({ from, to, limit })` et
  `tripStatsService.driverStats(driverId)` (`backend/services/tripStats.service.js`) sont prêts ; reste la route
  `GET /stats/routes` (validation, controller) et, si l'équipe la veut, une route pour Q28. Règles des paramètres :
  [mongodb.md](mongodb.md), « Statistiques ».
- Toutes ces requêtes passent par les **comptes applicatifs** de `.env`, jamais par les comptes d'administration
  ([securite.md](securite.md)).
- Q24 : le flux est codé (`backend/controllers/positionStream.controller.js`), sa route sera montée avec `authenticate`
  et le contrôle « participant ». Le choix « Suivi de position » reste à écrire ([AGENTS.md](../../AGENTS.md) §7).
- **Progression (Q20, Q27)** : elle se mesure le long de l'itinéraire routier, pas à vol d'oiseau. À la publication
  (Q6), l'API demande cet itinéraire à un service de routage (OSRM, sans clé, avec `overview=simplified` pour garder
  quelques centaines de points) et l'écrit dans `trip_routes`. Pendant le trajet, elle le lit une fois, le prépare
  avec `buildRoute` et calcule chaque progression avec `computeProgress(route, point, précédente)`
  (`backend/services/position.service.js`). Elle garde en mémoire, avec l'itinéraire, la dernière progression du
  trajet : sans elle, un aller-retour reviendrait à 0 %. Après un redémarrage, elle la relit une fois dans
  `{trip:<id>}:pos` (`findCurrent`). Puis elle enregistre la position avec `positionModel.save`
  (`backend/models/position.model.js`). Si le service de routage ne répond pas, le trajet est publié quand même :
  l'itinéraire est redemandé à la première position et écrit avec `INSERT … IF NOT EXISTS` : si plusieurs positions
  arrivent en même temps, une seule écriture l'emporte et les autres relisent la ligne. Si Q8 change le départ ou
  l'arrivée, l'itinéraire est redemandé et réécrit, et l'API oublie celui qu'elle avait en mémoire.
- **Historique (Q20, Q22)** : `positionHistoryModel.saveMany` écrit les points dans `positions_by_trip` avant
  `positionModel.save` ; `positionHistoryModel.findRange` sert le rejeu (`backend/models/positionHistory.model.js`).
  Bornes, taille des lots et durée maximale : [cassandra.md](cassandra.md), « Historique des positions ».
- **Positions (Q20, Q25)** : `positionModel.save` renvoie `false` quand la position est plus ancienne que celle déjà
  enregistrée ; elle est alors ignorée côté Redis (elle reste dans `positions_by_trip`). L'API appelle
  `positionModel.purgeStale()` chaque minute, pour retirer de la carte les trajets qui n'envoient plus rien.
- **Places restantes** : transaction légère sur `trips.seats_left`, décidée le 04/12/2026 ([decisions.md](../decisions.md)).
  Après sa création, toute écriture sur `trips` est une transaction légère ([cassandra.md](cassandra.md), « Écritures »).
