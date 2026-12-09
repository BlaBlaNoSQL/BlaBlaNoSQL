# MongoDB : collection `trips_search`

Le contrat de la copie MongoDB des trajets : forme des documents, validation, index et façon de les créer. Tenu par le
Responsable base secondaire. **Un champ ou un index ne change pas sans prévenir l'équipe**, dans une PR qui met à jour ce
fichier et [database/mongodb/trips-search.js](../../database/mongodb/trips-search.js).

Pourquoi MongoDB et ce qu'il porte : [seconde-base.md](seconde-base.md) et
[architecture/analyse-bdd.md](../architecture/analyse-bdd.md) (section 6). Les requêtes qui l'utilisent :
[requetes.md](requetes.md) (Q11, Q12, Q26, Q28). Comptes et droits : [securite.md](securite.md).

## Règles

- **Copie, jamais référence.** Un document de `trips_search` n'est écrit que par le consommateur des événements
  `events:trips` ([redis.md](redis.md) ; [ci-dessous](#le-consommateur-trip-indexer)), par *upsert* sur
  `_id` = `trip_id`, ou par `scripts/reindex-mongo.js` ([Reconstruire la copie](#reconstruire-la-copie)). Tout se
  reconstruit depuis Cassandra.
- **La collection, sa validation et ses index viennent du script** `database/mongodb/trips-search.js`, lancé avec le
  compte root : modifier une validation demande des droits que le compte de l'API n'a pas.
- **Replica set `rs0` d'un nœud**, initialisé par le contrôle de santé du service `mongodb`
  ([database/docker/mongo-healthcheck.js](../../database/docker/mongo-healthcheck.js)) : il permet les transactions et
  les *change streams*, avec les mêmes `writeConcern` qu'en production.
- Filtres construits champ par champ à partir de valeurs validées, jamais un objet reçu de la requête
  ([securite.md](securite.md), §3).

## Un document

Un document par trajet. Les noms de champs reprennent ceux des événements de [redis.md](redis.md) et du modèle
d'[analyse-bdd.md](../architecture/analyse-bdd.md) (`camelCase`) : la portée du `snake_case` pour les champs JSON reste à
décider ([AGENTS.md](../../AGENTS.md), §7).

```json
{
  "_id": "6f1c2b9e-8a4d-4c1e-9f3a-2b7d5e8c1a40",
  "origin": { "city": "Limoges", "location": { "type": "Point", "coordinates": [1.2611, 45.8336] } },
  "destination": { "city": "Bordeaux", "location": { "type": "Point", "coordinates": [-0.5792, 44.8378] } },
  "departureTime": { "$date": "2026-12-18T17:30:00Z" },
  "price": 18.5,
  "seatsTotal": 3,
  "seatsLeft": 2,
  "status": "planned",
  "version": 3,
  "driver": { "id": "0b8e4f6a-3c2d-4e1f-8a7b-9c5d6e2f1a3b", "name": "Camille", "rating": 4.8, "ratingCount": 37 },
  "options": { "pets": false, "smoking": false, "luggage": "medium" },
  "updatedAt": { "$date": "2026-11-27T10:12:00Z" }
}
```

## Validation

Validation `$jsonSchema` en mode `strict` / `error` : un document invalide est **refusé** (erreur `121`,
`DocumentValidationFailure`), à l'insertion comme à la mise à jour.

| Champ | Obligatoire | Règle |
|---|:-:|---|
| `_id` | oui | `trip_id` de Cassandra, en texte au format UUID |
| `origin`, `destination` | oui | `city` (texte, 1 à 100 caractères) et `location`, point GeoJSON `[longitude, latitude]`, longitude entre -180 et 180, latitude entre -90 et 90 |
| `departureTime`, `updatedAt` | oui | Type `date` : le consommateur convertit les dates ISO des événements, sinon les plages de dates et les index ne marchent pas. `updatedAt` reprend `occurredAt` de l'événement (instant de l'écriture Cassandra) |
| `price` | oui | Nombre ≥ 0 |
| `seatsTotal` | oui | Entier ≥ 1 |
| `seatsLeft` | oui | Entier ≥ 0, et `seatsLeft` ≤ `seatsTotal` (règle `$expr`) |
| `status` | oui | Texte de 1 à 30 caractères ; liste des valeurs à fixer avec le pôle API. `deleted` : trajet supprimé ([plus bas](#le-consommateur-trip-indexer)) |
| `version` | non | Entier ≥ 0 : `trips.version` du trajet ([cassandra.md](cassandra.md)). Absent sur une copie écrite avant ce champ (trajets de démo, reconstruction) : compté comme 0 |
| `driver` | oui | `id` (UUID), `name`, `rating` (0 à 5, ou `null` sans avis), `ratingCount` (entier ≥ 0) |
| `options` | non | `pets`, `smoking` (booléens), `luggage` (texte) |

**Aucun champ inconnu n'est accepté** (`additionalProperties: false`), à tous les niveaux : un champ mal écrit
(`seats_left` au lieu de `seatsLeft`) serait sinon enregistré sans erreur et jamais trouvé par une recherche. Un nouveau
champ s'ajoute d'abord au script.

Conséquence pour le consommateur : une mise à jour partielle (`booking.created` qui ne change que `seatsLeft`) se fait
par `updateOne({ _id }, { $set: … })` **sans** `upsert` ; un *upsert* qui créerait un document incomplet est refusé.

## Index

| Nom | Clés | Requête servie |
|---|---|---|
| `origin_location_2dsphere` | `{ "origin.location": "2dsphere" }` | Q12 : départs autour d'un point (`$geoNear`) |
| `route_departure_price` | `{ "origin.city": 1, "destination.city": 1, "departureTime": 1, "price": 1 }`, collation `{ locale: "fr", strength: 1, alternate: "shifted" }` | Q11 : recherche par axe et date, filtre et tri sur le prix |
| `departure_seats` | `{ "departureTime": 1, "seatsLeft": 1 }` | Trajets avec des places libres sur une période ; Q26 (`$match` sur la période) |
| `driver_id` | `{ "driver.id": 1 }` | Mise à jour de la note dans tous les trajets d'un conducteur (`review.created`) ; Q28 (`$match` sur le conducteur) |

Plus l'index `_id_` créé par MongoDB, qui sert les *upserts* par `trip_id`.

**Collation de `route_departure_price`** (issue #20) : les villes sont comparées en français sans tenir compte de la
casse, des accents, des espaces ni de la ponctuation. « saint etienne » trouve donc « Saint-Étienne », comme la clé
`cityKey` des tables Cassandra. Les deux règles ne sont pas identiques : la collation colle les mots (« saintetienne »
trouve « Saint-Étienne », pas `cityKey`, qui donne `saintetienne` au lieu de `saint-etienne`) et compare les lettres
non latines, que `cityKey` retire. Une même recherche peut donc trouver plus de trajets sur MongoDB que sur le repli
Cassandra (Q10). Une requête n'utilise cet index pour les villes **que si elle porte la même
collation** (`CITY_COLLATION`, `backend/models/tripSearchQuery.model.js`) : sans elle, MongoDB lit toute la collection.

## Créer ou mettre à jour la collection

Le dossier `database/mongodb/` est monté en lecture seule dans le service `mongodb`. Les deux scripts lisent
`MONGODB_DB` dans l'environnement du conteneur.

```bash
# Crée la collection, ou met sa validation et ses index à jour (rejouable)
docker compose exec mongodb sh -c 'mongosh --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin /database/mongodb/trips-search.js'

# Vérifie les 4 index et la validation (2 trajets valides acceptés, 12 trajets invalides refusés) ; n'écrit rien
docker compose exec mongodb sh -c 'mongosh --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin /database/mongodb/check-trips-search.js'
```

- Le script de vérification insère ses documents de test dans une transaction toujours annulée : il ne laisse rien dans
  la collection. Code de sortie 0 si tout passe, 1 sinon.
- Changer la validation ne revérifie pas les documents déjà présents : ils ne sont contrôlés qu'à leur prochaine
  modification. Après un changement de validation, reconstruire la copie ([ci-dessous](#reconstruire-la-copie)).
- Changer les clés ou la collation d'un index existant : le script supprime l'ancien index du même nom, puis le recrée
  (message `Index <nom> dropped`). Pendant ce temps, la requête qu'il sert est plus lente. Sur une base créée avant
  l'issue #20, relancer le script ajoute ainsi la collation de `route_departure_price`.

## Le consommateur trip-indexer

Processus à part de l'API (issue #18) : il lit `events:trips` dans le groupe `trip-indexer` ([redis.md](redis.md),
« Lecture ») et tient `trips_search` à jour. Code : `backend/workers/tripIndexer.js` (lancement),
`backend/services/tripIndexer.service.js` (règles), `backend/models/tripSearch.model.js` (écritures MongoDB) et
`createTripEventReader` dans `backend/models/tripEvent.model.js` (lecture du Stream).

```bash
# Depuis backend/, bases démarrées, collection créée (trips-search.js ci-dessus) ; Ctrl+C pour l'arrêter
npm run indexer
```

- **Prérequis** : `trips-search.js` lancé en root **après** la dernière modification de la validation (elle doit
  connaître `version`, ajouté par l'issue #18) : sur une base déjà créée, le relancer. Sinon chaque écriture d'un
  trajet serait refusée (121) puis acquittée, donc perdue. Le consommateur le vérifie au démarrage (`listCollections`)
  et **refuse de démarrer**, code de sortie 1, si `trips_search` manque ou si sa validation ne connaît pas `version`.
- **Comptes** : ceux de l'API (`REDIS_URL`, `MONGODB_URI`, `MONGODB_DB`). Le rôle `readWrite` suffit. Il crée le groupe
  au premier lancement (`XGROUP CREATE … $ MKSTREAM`) : les événements publiés avant ne sont pas lus, la reconstruction
  ([plus bas](#reconstruire-la-copie)) les rattrape.
- **Nom dans le groupe** : `trip-indexer-<nom de la machine>`, le même à chaque redémarrage, pour retrouver ses
  entrées en attente.
- **Ce que fait chaque événement** :

| Événement | Écriture dans `trips_search` |
|---|---|
| `trip.created`, `trip.updated` | Document entier, par `updateOne` en *upsert* avec un pipeline (`$replaceWith`, valeurs en `$literal`) : le `payload` porte l'état après l'écriture. Seule exception, la note du conducteur (`driver.rating`, `driver.ratingCount`) : celle de la copie est gardée si elle compte plus d'avis du même conducteur, car un `trip.updated` peut porter une note relue avant un `review.created` déjà appliqué ; le prénom vient toujours de l'événement. `origin` et `destination` arrivent sous la forme du contrat d'API (`city`, `lat`, `lon`) et deviennent des points GeoJSON ; `departureTime` devient une date ; seuls les champs de la validation sont recopiés, une option `null` est omise |
| `booking.created`, `booking.cancelled` | `updateOne` de `seatsLeft`, `version` et `updatedAt`, **sans** *upsert* |
| `trip.deleted` | `updateOne` : `status: "deleted"`, `version` et `updatedAt`. Le document est **gardé** |
| `review.created` | `updateMany` sur `driver.id` (index `driver_id`) de `driver.rating` et `driver.ratingCount`, seulement là où `driver.ratingCount` est plus petit |

- **Ordre et rejeu** : chaque écriture d'un trajet porte le filtre `{ _id, version: { $not: { $gt: v } } }` (plus
  `status: { $ne: "deleted" }`, sauf pour `trip.deleted`). Un événement
  dont la `version` est **strictement plus petite** que celle de la copie ne change rien (en retard, arrivé dans le
  désordre). Une version **égale** est appliquée : tout événement de version `v` décrit l'état après l'écriture `v`, et
  deux événements peuvent porter la même ([redis.md](redis.md)). Rejouer un événement réécrit donc le même état, sans
  doublon : l'*upsert* se fait sur `_id`, et une copie plus récente fait refuser l'insertion (clé en double), comptée
  comme un événement en retard. `$not` prend aussi une copie sans `version`, comptée comme 0. Les identifiants
  (`_id`, `driver.id`) sont écrits en minuscules, comme Cassandra les renvoie : le même UUID en majuscules ne crée pas
  de seconde copie.
- **Un événement à la fois**, dans l'ordre du Stream, plutôt qu'un `bulkWrite` par lot (écart voulu avec l'issue #18) :
  chaque écriture dépend de la copie laissée par la précédente (version, statut, note), et une écriture refusée doit
  être isolée des autres pour décider de l'acquittement entrée par entrée. Débit suffisant aux volumes du projet.
- **Trajet supprimé** : sa copie reste, avec `status: "deleted"` et la version de la suppression, et n'est **plus
  jamais réécrite** par un `trip.*` ou un `booking.*`, quelle que soit leur version : un `trip_id` n'est jamais
  réutilisé, et un `trip.updated` encore en route (publié par une autre instance de l'API) ne recrée pas le trajet.
  `trip.deleted` porte la version lue plus 1 ([cassandra.md](cassandra.md), Q8) ; le filtre sur le statut protège la
  copie même si cette règle est oubliée à la publication. **Les recherches et statistiques
  (Q11, Q12, Q26) excluent ce statut** (pôle API). Ces documents ne sont pas purgés au fil de l'eau : la
  reconstruction (issue #19) les retire, le trajet n'étant plus dans `trips`.
- **Acquittement** (`XACK`) : une entrée est acquittée une fois la copie écrite, ou ignorée parce qu'elle est en retard.
  Une entrée qui ne pourra **jamais** s'appliquer est journalisée (`entry <id> skipped: <raison>`) puis acquittée, pour
  ne pas être relue sans fin : JSON illisible, événement hors du contrat de [redis.md](redis.md) (même contrôle
  `checkEvent` qu'à la publication), document refusé par la validation (erreur 121), entrée retirée du Stream par
  `MAXLEN` avant d'être lue. La reconstruction répare ensuite la copie.
- **Panne** (MongoDB injoignable, par exemple) : rien de plus n'est acquitté. Le consommateur attend 5 s, puis relit
  d'abord ses entrées en attente (`XREADGROUP … 0`) avant les nouvelles. Au démarrage, même chose : il affiche le
  nombre d'entrées en attente du groupe (`XPENDING`) et les retraite avant toute nouvelle.
- **Limites connues** :
  - un `booking.*` ou un `trip.deleted` qui arrive avant le `trip.created` de son trajet ne trouve pas de copie et
    ne change rien ; la copie garde l'état du `trip.created` jusqu'au prochain événement du trajet, ou jusqu'à la
    reconstruction. En particulier, un `trip.created` arrivé **après** le `trip.deleted` du même trajet crée la copie
    d'un trajet supprimé, cherchable jusqu'à la reconstruction (deux instances de l'API qui publient dans le
    désordre : rare) ;
  - une entrée qui échoue **toujours** sur une autre erreur que celles ci-dessus (document trop gros, par exemple) est
    relue sans fin, et rien n'est traité derrière elle : le journal répète `… pending entries read again`, et
    `XPENDING` montre l'entrée. Pas de plafond de livraisons : une panne de MongoDB ferait monter le même compteur, et
    des événements valides seraient jetés. À retirer à la main (`XACK events:trips trip-indexer <id>`), puis lancer la
    reconstruction ;
  - un consommateur qui change de nom (autre machine) laisse ses entrées en attente à l'ancien nom : elles se
    voient dans `XPENDING` et se reprennent avec `XAUTOCLAIM`, que le consommateur ne fait pas encore.

## La recherche (Q11, Q12)

Issue #20. Code : `backend/services/tripSearch.service.js` (règles, cache, forme des résultats),
`backend/models/tripSearchQuery.model.js` (requêtes MongoDB), `backend/models/searchCache.model.js` (cache Redis) et
`backend/utils/withMongo.js` (MongoDB injoignable : 503). Le pôle API branche ce service sur `GET /trips/search` et
`GET /trips/nearby` ([api-rest.md](../api/api-rest.md)) : les routes, la validation des paramètres et le repli sur
Cassandra (Q10) restent les siens.

| Requête | Appel | Index ([`explain()`](#preuves-explain)) |
|---|---|---|
| Q11, recherche par axe | `tripSearchService.search({ from, to, date, …filtres, sort, limit })` : `find` avec la collation des villes | `IXSCAN` sur `route_departure_price` ; tri `departureTime` donné par l'index (pas de `SORT`), tri `price` ou `rating` en mémoire après l'index |
| Q12, départs autour d'un point | `tripSearchService.nearby({ lat, lon, radiusKm, date?, …filtres, sort, limit })` : `$geoNear` (distance en mètres), puis `$sort` et `$limit` | `GEO_NEAR_2DSPHERE` puis `IXSCAN` sur `origin_location_2dsphere` |

- **Filtres** (communs aux deux) : `priceMax` (`price ≤`), `seatsMin` (`seatsLeft ≥`), `minRating` (`driver.rating ≥` :
  un conducteur sans avis, note `null`, n'y passe jamais), `pets`, `smoking`, `luggage` (égalité dans `options` : un
  trajet sans l'option n'y passe pas). Chacun est construit champ par champ depuis une valeur déjà validée, jamais un
  objet de la requête.
- **Trajets renvoyés** : `status: "planned"` seulement (ni `deleted`, ni annulé), départ dans le jour demandé **à
  l'heure de Paris** (de minuit inclus à minuit le lendemain exclu, heure d'été comprise), jamais déjà parti : la plage
  commence à maintenant si le jour est aujourd'hui. Sans `date` (Q12 seulement), tous les départs à venir. Un trajet
  complet (`seatsLeft` à 0) est renvoyé, sauf avec `seatsMin`, comme la recherche de repli.
- **Tri** : `departureTime` (par défaut, à égalité par prix), `price` ou `rating` (meilleure note d'abord, sans avis à
  la fin), à égalité par heure de départ puis `_id`. **Rayon** de Q12 : 10 km par défaut, borné à 50 km
  (`NEARBY_RADIUS_KM_DEFAULT`, `NEARBY_RADIUS_KM_MAX`). **Limite** : 50 résultats au plus (`SEARCH_LIMIT_MAX`), bornée
  entre 1 et 50 par le service. La pagination elle-même (page ou curseur) reste à décider ([AGENTS.md](../../AGENTS.md),
  §7).
- **Résultats** : forme du contrat (`origin` et `destination` en `{ city, lat, lon }`, `departureTime` en texte ISO,
  `driver` avec `name`, `rating`, `ratingCount`, `options` avec `null` pour une option absente) ; Q12 ajoute
  `distanceKm` (deux décimales). `version` et `updatedAt` ne sortent jamais.
- **Cache** : seul Q11 est mis en cache, 60 s, sous `search:<hash>` ([redis.md](redis.md)). Le deuxième appel identique
  est servi par Redis sans lire MongoDB. Q12 ne l'est pas : une même position revient rarement. Pendant ces 60 s, un
  résultat peut montrer une place déjà prise ou un trajet parti depuis : la réservation (Q13) revérifie tout dans
  Cassandra. Redis en panne ou lent (500 ms) : la recherche se fait sans cache, jamais de 503 pour le cache seul.
  `withRedis` journalise la cause, le service seulement l'étape sautée (`Search cache: read of <clé> skipped`). Clé
  d'une recherche : [redis.md](redis.md).
- **Entrées** : le pôle API valide chaque paramètre avant d'appeler le service. Le service refuse en plus avec 400
  (`VALIDATION_ERROR`, champ dans `details`), avant toute lecture, les valeurs qui feraient échouer MongoDB : `sort`
  hors de `departureTime`, `price`, `rating` ; `limit` qui n'est pas un entier ; pour Q12, `lat` hors de -90 à 90,
  `lon` hors de -180 à 180, `radiusKm` qui n'est pas un nombre > 0. Une limite entière hors de 1 à 50 et un rayon
  au-delà de 50 km sont bornés, pas refusés.
- **MongoDB injoignable** : 503 (`withMongo`). Une autre erreur (requête cassée) reste une 500 visible.

Essai sur un vrai MongoDB 8.2 et un vrai Redis 8.0 (conteneurs jetables, dix trajets) : bornes du jour de Paris (départ
à 00:00 compris, 00:10 le lendemain exclu), trajets `deleted` et annulés exclus, « limoges », « BORDEAUX » et « saint
etienne » trouvés, chaque filtre et chaque tri, liste vide, `$geoNear` à 10 km (un départ à 5 km trouvé, un à 80 km
écarté même avec 100 km demandés), deuxième appel servi par le cache (TTL 60 s), `explain()` ([Preuves `explain()`](#preuves-explain)),
migration de l'index par le script.

## Reconstruire la copie

`scripts/reindex-mongo.js` (issue #19) réécrit `trips_search` depuis la table `trips` de Cassandra : un document par
trajet, sauf si sa copie est plus récente, puis la suppression des documents des autres trajets. L'état final est celui
d'une collection vidée puis remplie à nouveau, sans moment où la recherche est vide. À lancer pour rattraper un
événement perdu (API arrêtée entre l'écriture Cassandra et le `XADD`, MongoDB en panne), après un changement de
validation, ou sur une base MongoDB repartie de zéro.

```bash
# Depuis scripts/, bases démarrées, collection créée (trips-search.js ci-dessus)
npm ci
npm run reindex:mongo -- --yes
```

- **`--yes` obligatoire** : sans lui, le script s'arrête avant de lire, d'écrire ou de supprimer quoi que ce soit
  (lancement par erreur pendant une démonstration, par exemple).
- **Le consommateur `trip-indexer` peut tourner pendant ce temps** ([plus haut](#le-consommateur-trip-indexer)). Une
  page est lue dans Cassandra avant d'être écrite ; l'écriture est donc **conditionnelle**, comme celle du consommateur
  pour `trip.created` et `trip.updated` : filtre `{ _id, version: { $not: { $gt: v } }, status: { $ne: "deleted" } }`
  en *upsert*, `v` étant `trips.version` de la ligne (0 si elle n'en a pas). Une copie plus récente (le consommateur a
  appliqué une réservation après la lecture de la page) ou supprimée fait refuser l'insertion (clé en double, 11000) :
  elle est **gardée**, comptée dans `kept`, jamais supprimée. Une copie de version égale ou plus petite est remplacée.
- **Ordre des étapes** : toutes les pages sont écrites, **puis** `deleteMany({ _id: { $nin: <ids écrits ou gardés> },
  updatedAt: { $lt: <début du script> } })` retire les trajets absents de Cassandra et ceux refusés cette fois-ci (comme
  si la collection avait été vidée). La condition sur `updatedAt` garde les copies écrites par le consommateur pendant
  la reconstruction (trajet publié après la lecture de sa page : `updatedAt` est l'heure de l'événement). Une copie
  supprimée (`deleted`) depuis le début du script part au lancement suivant. L'horloge de l'API et celle de la machine
  qui lance le script doivent être à l'heure (quelques secondes d'écart sont sans effet sur ces cas). Pendant
  l'écriture, la recherche garde l'ancienne copie, complétée au fur et à mesure. Si une base tombe en cours de route,
  rien n'est supprimé : le relancer termine la reconstruction. La liste des `_id` écrits est gardée en mémoire (environ
  40 octets par trajet), sans souci aux volumes du projet.
- **Comptes** : les comptes applicatifs de `.env` (`CASSANDRA_*`, `MONGODB_URI`, `MONGODB_DB`), comme l'API. Le rôle
  `readWrite` suffit (`bulkWrite`, `deleteMany`) ; le script ne touche ni à la validation ni aux index.
- **Lecture** : toute la table `trips`, par pages de 500 (`fetchSize`), en `LOCAL_QUORUM`, sans `WHERE` donc sans
  `ALLOW FILTERING`. Lecture complète acceptable pour un script de maintenance, jamais pour une requête de l'API. Les
  colonnes lues sont celles du seeder (`TRIP_COLUMNS`, `scripts/lib/tripSeeder.js`) : une colonne que
  `toSearchDocument` se met à lire ne peut pas manquer ici. Une ligne en cours de transaction légère (réservation) peut
  être lue dans son état d'avant : une raison de plus de lancer le script hors activité. Le prénom de chaque conducteur
  est lu une fois dans `users` (Q3), puis sa note de conducteur dans `user_rating` (Q19, rôle `driver`), en
  `LOCAL_QUORUM` ; un conducteur sans prénom n'a pas sa note lue (ses trajets sont refusés).
- **Écriture** : un document par trajet, construit par `toSearchDocument`, la même fonction que les trajets de démo,
  plus `version` (`trips.version`, omis si la ligne n'en a pas, comme pour les trajets écrits avant ce champ), écrit par
  `bulkWrite` non ordonné. Pour un même trajet, le document est celui que le consommateur écrit d'après son
  `trip.created` ou `trip.updated`, `updatedAt` mis à part (vérifié sur un vrai MongoDB). Une option que Cassandra garde
  à `null` (trajet publié sans elle par l'API) n'est pas recopiée, et `options` est omis si aucune n'est renseignée : la
  validation accepte une option absente, pas `null`.
- **Note du conducteur** (issue #122) : `driver.ratingCount` = `rating_count` et `driver.rating` = `rating_sum /
  rating_count` arrondi à 2 décimales, `null` sans avis (aucune ligne : `ratingCount` 0), la même valeur que porte
  `review.created`. Comme pour le consommateur, la note de la copie est **gardée** quand elle compte plus d'avis du même
  conducteur : un `review.created` appliqué après la lecture de `user_rating` n'est pas effacé. Une copie perdue ou un
  conducteur changé reçoit la note lue. Après un incrément en échec, aucun `review.created` n'est publié
  ([cassandra.md](cassandra.md)) : lancer d'abord la réconciliation (`npm run reconcile:ratings`, cassandra.md,
  « Recalculer une note »), puis la reconstruction, qui recopie la note corrigée. Si une note corrigée compte **moins**
  d'avis que la copie (compteur qui en comptait trop), la copie garde son ancienne note jusqu'au prochain avis sur ce
  conducteur.
- **Valeur que Cassandra ne garde pas** : `updatedAt` reprend `created_at` du trajet, faute de date de dernière
  modification dans `trips`.
- **Trajets supprimés** : la copie `status: "deleted"` d'un trajet absent de `trips` est supprimée (le trajet n'existe
  plus). Un `trip.updated` en retard de ce trajet, encore dans le Stream, recréerait alors sa copie, puisque la copie
  `deleted` qui le bloquait a été retirée : cas rare (deux instances de l'API qui publient dans le désordre), réparé
  par la reconstruction suivante.
- **Trajet refusé** : conducteur sans prénom dans `users` (compte supprimé par exemple : tous ses trajets sont alors
  refusés, ce n'est pas forcément une erreur), ou document refusé par la validation. Signalé avec son `trip_id` et la
  raison, les autres sont écrits quand même, et son ancienne copie est supprimée ; code de sortie 1. Toute autre erreur
  (base injoignable) arrête le script avant la suppression, code de sortie 1.
- Lancement à la demande seulement. Le lancer aussi au démarrage de l'API reste une question ouverte
  ([analyse-bdd.md](../architecture/analyse-bdd.md), section 12, point 3).

Sortie attendue :

```text
Trips read from Cassandra: <n>; documents written: <n>.
Documents kept (newer or deleted copy): <n>.
Documents removed (trip absent from Cassandra or refused): <n>.
```

## Statistiques (Q26, Q28)

Deux pipelines d'agrégation sur `trips_search` (issue #25) : `backend/models/tripStats.model.js` les construit
(`routeStatsPipeline`, `driverStatsPipeline`), `backend/services/tripStats.service.js` vérifie les paramètres et renvoie
les résultats. Lecture seule, sur un secondaire quand le replica set en a un (`readPreference: "secondaryPreferred"`),
sur le primaire sinon (`rs0` n'a qu'un nœud) : un retard de quelques secondes est sans gravité pour des statistiques
([analyse-bdd.md](../architecture/analyse-bdd.md), section 9).

Règles communes aux deux pipelines :

- **Le premier `$match` commence par le champ d'un index**, pour que MongoDB lise l'index (`IXSCAN`) plutôt que toute
  la collection : `departureTime` (index `departure_seats`) pour Q26, `driver.id` (index `driver_id`) pour Q28.
  `status: { $ne: "deleted" }` est vérifié ensuite, sur les seuls documents trouvés par l'index.
- **Trajets supprimés exclus** (`status: "deleted"`, [plus haut](#le-consommateur-trip-indexer)). Les autres statuts
  (`planned`, `done`…) comptent tous : la liste des statuts n'est pas encore fixée ([Points ouverts](#points-ouverts)).
- **Taux de remplissage** : places prises / places offertes, sur l'ensemble des trajets du groupe, soit
  `1 - Σ seatsLeft / Σ seatsTotal`. C'est la formule de l'[analyse](../architecture/analyse-bdd.md)
  (`1 - seatsLeft / seatsTotal`) appliquée aux totaux : un trajet de 4 places pèse plus qu'un trajet d'une place.
  `seatsTotal` vaut au moins 1 (validation) : jamais de division par 0. Arrondi à 3 décimales, entre 0 et 1.
- **Prix moyen** : moyenne simple des prix des trajets (`$avg`), arrondie au centime.

### Q26 : axes les plus demandés

« Demandés » se mesure ici, comme dans l'[analyse](../architecture/analyse-bdd.md), au **nombre de trajets proposés**
sur l'axe. Le nombre de places prises (`seatsTaken`), déjà calculé pour le taux de remplissage, mesurerait plutôt la
demande des passagers.

```js
[
  { $match: { departureTime: { $gte: from, $lt: to }, status: { $ne: "deleted" } } },
  { $group: {
      _id: { originCity: "$origin.city", destinationCity: "$destination.city" },
      tripCount: { $sum: 1 },
      avgPrice: { $avg: "$price" },
      seatsOffered: { $sum: "$seatsTotal" },
      seatsTaken: { $sum: { $subtract: ["$seatsTotal", "$seatsLeft"] } } } },
  { $sort: { tripCount: -1, "_id.originCity": 1, "_id.destinationCity": 1 } },
  { $limit: limit },
  { $project: { _id: 0, originCity: "$_id.originCity", destinationCity: "$_id.destinationCity", tripCount: 1,
      avgPrice: { $round: ["$avgPrice", 2] },
      occupancyRate: { $round: [{ $divide: ["$seatsTaken", "$seatsOffered"] }, 3] } } }
]
```

- **Période** : départs dans `[from, to)`. Sans `to` : maintenant ; sans `from` : 365 jours avant `to`. Une date seule
  (`2026-12-31`) est un jour de Paris : `from` part de son début, `to` l'inclut (fin à minuit le lendemain). Une
  date-heure doit porter son fuseau (`Z` ou `+01:00`). **366 jours au plus** : la plage d'index lue reste bornée quelle
  que soit la demande. `from` au moins égal à `to`, période trop longue, date invalide : 400.
- **`limit`** : 10 par défaut, ramené entre 1 et 50 ; un nombre non entier : 400.
- **Tri** : nombre de trajets décroissant, puis villes de départ et d'arrivée, pour que deux axes à égalité sortent
  toujours dans le même ordre. Les villes sont groupées telles qu'écrites dans la copie : deux graphies d'une même
  ville (« Saint-Étienne », « Saint Etienne ») font deux axes.
- **Aucune donnée personnelle** dans le résultat : ni conducteur ni identifiant de trajet.

Exemple : sur la période, cinq trajets (trois Limoges → Bordeaux, deux Paris → Lyon), plus un Paris → Lyon supprimé
(ignoré).

| Axe | `price` | `seatsTotal` | `seatsLeft` |
|---|---|---|---|
| Limoges → Bordeaux | 18.5 / 20 / 17 | 3 / 4 / 3 | 1 / 0 / 2 |
| Paris → Lyon | 31 / 29 | 4 / 3 | 2 / 1 |

```json
[
  { "originCity": "Limoges", "destinationCity": "Bordeaux", "tripCount": 3, "avgPrice": 18.5, "occupancyRate": 0.7 },
  { "originCity": "Paris", "destinationCity": "Lyon", "tripCount": 2, "avgPrice": 30, "occupancyRate": 0.571 }
]
```

Limoges → Bordeaux : 10 places offertes, 7 prises (2 + 4 + 1), soit 0,7. Paris → Lyon : 4 prises sur 7, soit 0,571.

### Q28 : statistiques d'un conducteur

```js
[
  { $match: { "driver.id": driverId, status: { $ne: "deleted" } } },
  { $group: {
      _id: "$driver.id",
      tripCount: { $sum: 1 },
      avgPrice: { $avg: "$price" },
      seatsOffered: { $sum: "$seatsTotal" },
      seatsTaken: { $sum: { $subtract: ["$seatsTotal", "$seatsLeft"] } },
      rating: { $top: { sortBy: { "driver.ratingCount": -1 },
                        output: { rating: "$driver.rating", ratingCount: "$driver.ratingCount" } } } } },
  { $project: { _id: 0, driverId: "$_id", tripCount: 1, avgPrice: …, occupancyRate: …,
      rating: "$rating.rating", ratingCount: "$rating.ratingCount" } }
]
```

- Tous les trajets du conducteur, sans période : un conducteur en a au plus quelques milliers, servis par l'index.
- **Note** : celle de la copie qui compte le plus d'avis (`$top`, MongoDB 5.2 et plus ; le projet tourne en 8.2).
  `review.created` met à jour tous les trajets du conducteur, mais une copie peut être en retard (écriture refusée,
  reconstruction) : la plus récente fait foi. `null` si le conducteur n'a aucun avis.
- Identifiant : un UUID, sinon 400 (jamais un objet de la requête dans le filtre, [securite.md](securite.md), §3),
  passé en minuscules comme dans la copie. Conducteur sans trajet dans la copie : `tripCount: 0`, `avgPrice` et
  `occupancyRate` à `null` (pas un 0 qui se lirait « gratuit »). Le service ne distingue pas un utilisateur inconnu
  d'un utilisateur qui n'a jamais conduit : `users` est dans Cassandra, la route qui l'exposera choisira la 404.
- **Pas encore de route** : le [contrat d'API](../api/api-rest.md) n'en prévoit pas. À proposer au pôle API, avec ses
  droits (conducteur lui-même, `admin` ?). Le résultat ne contient ni nom ni trajet : seulement l'identifiant du
  conducteur et des chiffres.

Exemple : deux trajets d'un même conducteur, dont une copie en retard d'un avis.

| `price` | `seatsTotal` | `seatsLeft` | `driver.rating` | `driver.ratingCount` |
|---|---|---|---|---|
| 18.5 | 3 | 1 | 4.8 | 37 |
| 20 | 4 | 0 | 4.7 | 36 |

```json
{ "driverId": "0b8e4f6a-3c2d-4e1f-8a7b-9c5d6e2f1a3b", "tripCount": 2, "avgPrice": 19.25, "occupancyRate": 0.857,
  "rating": 4.8, "ratingCount": 37 }
```

## Preuves `explain()`

Issue #27. Une requête de recherche ou de statistiques qui lirait toute la collection (`COLLSCAN`) tiendrait sur les
données de démo et s'effondrerait sur un vrai volume : chaque requête de ce fichier doit lire son index. Le script
`scripts/explain-mongo.js` le vérifie sur une vraie base, **avec les requêtes du back telles quelles** : il appelle
`tripSearchService` et `tripStatsService` (mêmes filtres, collation, tris, bornes du jour de Paris), mais chaque
lecture renvoie `explain("executionStats")` au lieu des documents. Une requête modifiée dans un model est donc
revérifiée sans rien recopier.

```bash
# Depuis scripts/, bases démarrées, collection créée et remplie (seed:trips, puis reindex:mongo -- --yes)
npm run explain:mongo
```

- **Lecture seule**, avec le compte de l'API (`MONGODB_URI`, `MONGODB_DB` de `../.env`). Le cache Redis de Q11 est
  laissé de côté : une réponse servie par le cache n'a pas de plan.
- **Critères** : ceux du premier trajet `planned` à venir de la copie (son axe, son jour de Paris, son point de départ,
  son conducteur). Q26 prend les 365 jours qui finissent avec ce jour : la période par défaut s'arrête à maintenant et
  manquerait les trajets à venir. Aucun trajet à venir : le script s'arrête et demande de lancer `seed:trips`.
- **Sortie** : pour chaque requête, `OK` ou `KO`, les étapes du plan gagnant (de la dernière à la lecture de l'index),
  des entrées identiques comptées (`12 × (FETCH <- IXSCAN)`), les étapes d'agrégation qui suivent, les index lus, le
  tri en mémoire (étape `SORT` du plan ou `$sort` après lui), et `nReturned`, `keysExamined`, `docsExamined`. Code de sortie 1 si une requête ne lit pas l'index attendu ou lit toute la collection.

| Requête | Index attendu | Plan attendu |
|---|---|---|
| Q11, tri `departureTime` | `route_departure_price` | `IXSCAN` puis `FETCH` et `LIMIT`, **sans `SORT`** : l'index donne déjà l'ordre (villes égales, puis `departureTime`, puis `price`) |
| Q11, tri `price` ou `rating` | `route_departure_price` | `IXSCAN`, puis `SORT` en mémoire : borné aux trajets d'un axe sur un jour et à 50 résultats, sans index de plus à entretenir |
| Q12, autour d'un point | `origin_location_2dsphere` | `GEO_NEAR_2DSPHERE` : un `IXSCAN` de l'index par anneau autour du point, jusqu'au rayon ; puis `$sort` (qui absorbe `$limit`) sur les seuls trajets du rayon |
| Q26, axes | `departure_seats` | `IXSCAN` sur la période, `status` vérifié au `FETCH`, `GROUP`, puis `$sort` des axes (qui absorbe `$limit`) et `$project` |
| Q28, conducteur | `driver_id` | `IXSCAN` sur `driver.id`, `status` vérifié au `FETCH`, `GROUP`, puis `$project` |

Sur MongoDB 8, le `$group` peut être exécuté par le moteur de requête (étape `GROUP` dans le plan) plutôt que comme
étape d'agrégation : le script lit les deux formes. Un `KO` après un changement de model ou d'index : corriger avant de
fusionner, et relancer `database/mongodb/trips-search.js` si l'index manque sur la base.

### Sorties relevées

Le 09/12/2026, sur la base de démo (`docker compose`, `seed:trips`) : MongoDB 8.2.12, 16 trajets dans la copie.

```text
MongoDB 8.2.12, trips_search: about 16 documents.
Sample trip: Saint-Étienne -> Lyon, 2026-12-09T23:30:00.000Z.
Q11 sort departureTime: OK (expected index: route_departure_price)
  plan: LIMIT <- PROJECTION_SIMPLE <- FETCH <- IXSCAN
  indexes read: route_departure_price; sort in memory: no
  nReturned 2, keysExamined 2, docsExamined 2
Q11 sort price: OK (expected index: route_departure_price)
  plan: PROJECTION_SIMPLE <- SORT <- FETCH <- IXSCAN
  indexes read: route_departure_price; sort in memory: yes
  nReturned 2, keysExamined 2, docsExamined 2
Q11 sort rating: OK (expected index: route_departure_price)
  plan: PROJECTION_SIMPLE <- SORT <- FETCH <- IXSCAN
  indexes read: route_departure_price; sort in memory: yes
  nReturned 2, keysExamined 2, docsExamined 2
Q12 nearby: OK (expected index: origin_location_2dsphere)
  plan: FETCH <- GEO_NEAR_2DSPHERE <- 12 × (FETCH <- IXSCAN) | then $sort, $project
  indexes read: origin_location_2dsphere; sort in memory: yes
  nReturned 2, keysExamined 49, docsExamined 4
Q26 route stats: OK (expected index: departure_seats)
  plan: GROUP <- FETCH <- IXSCAN | then $sort, $project
  indexes read: departure_seats; sort in memory: yes
  nReturned 4, keysExamined 8, docsExamined 8
Q28 driver stats: OK (expected index: driver_id)
  plan: GROUP <- FETCH <- IXSCAN | then $project
  indexes read: driver_id; sort in memory: no
  nReturned 1, keysExamined 5, docsExamined 5
```

Ce qu'elles montrent :

- **Aucun `COLLSCAN`** : chaque requête lit l'index prévu, et `docsExamined` ne dépasse jamais les documents que
  l'index a désignés (8 pour Q26 sur 16 trajets, 5 pour Q28).
- **Q11 trié par heure de départ** lit exactement ce qu'il renvoie (`keysExamined` = `nReturned` = 2) et ne trie pas
  en mémoire. Triés par prix ou par note, les mêmes 2 trajets passent par un `SORT`, borné aux trajets de l'axe sur le
  jour.
- **Q12** examine 49 clés pour 4 documents lus : les clés d'un index `2dsphere` sont des cellules de la sphère, pas des
  trajets ; seuls les trajets des cellules du rayon sont lus.
- **Limite** : 16 trajets suffisent à prouver le plan choisi, pas les temps de réponse. Les chiffres grandiront avec
  la base ; le plan reste le même tant que l'index existe. À relancer après l'import open data
  ([database/open-data.md](../../database/open-data.md)) pour des chiffres sur 20 000 trajets passés (Q26, Q28).

Pour regarder un plan à la main, en root ou avec le compte de l'API, dans `mongosh` (base `MONGODB_DB`) :

```js
db.trips_search.explain("executionStats").aggregate([
  { $match: { departureTime: { $gte: ISODate("2025-12-09"), $lt: ISODate("2026-12-09") }, status: { $ne: "deleted" } } },
  { $group: { _id: { o: "$origin.city", d: "$destination.city" }, n: { $sum: 1 } } }
])
```

La synchronisation avec Cassandra et la reconstruction de la copie, que ces requêtes supposent à jour, sont décrites
plus haut : [Le consommateur trip-indexer](#le-consommateur-trip-indexer) et
[Reconstruire la copie](#reconstruire-la-copie).

## Points ouverts

À trancher entre le Responsable base secondaire et le pôle API, puis à reporter ici et dans le script :

- **Valeurs de `status`** : aucune liste n'est documentée. La validation exige seulement un texte de 1 à 30 caractères ;
  une fois la liste fixée, elle peut devenir un `enum`. `deleted` est déjà pris par le consommateur (trajet supprimé).
