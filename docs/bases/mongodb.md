# MongoDB : collection `trips_search`

Le contrat de la copie MongoDB des trajets : forme des documents, validation, index et façon de les créer. Tenu par le
Responsable base secondaire. **Un champ ou un index ne change pas sans prévenir l'équipe**, dans une PR qui met à jour ce
fichier et [database/mongodb/trips-search.js](../../database/mongodb/trips-search.js).

Pourquoi MongoDB et ce qu'il porte : [seconde-base.md](seconde-base.md) et
[architecture/analyse-bdd.md](../architecture/analyse-bdd.md) (section 6). Les requêtes qui l'utilisent :
[requetes.md](requetes.md) (Q11, Q12, Q26). Comptes et droits : [securite.md](securite.md).

## Règles

- **Copie, jamais référence.** Un document de `trips_search` n'est écrit que par le consommateur des événements
  `events:trips` ([redis.md](redis.md) ; [ci-dessous](#le-consommateur-trip-indexer)), par *upsert* sur
  `_id` = `trip_id`, ou par `scripts/reindex-mongo` (issue #19 ; script à écrire, pas encore livré). Tout se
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
| `route_departure_price` | `{ "origin.city": 1, "destination.city": 1, "departureTime": 1, "price": 1 }` | Q11 : recherche par axe et date, filtre et tri sur le prix |
| `departure_seats` | `{ "departureTime": 1, "seatsLeft": 1 }` | Trajets avec des places libres sur une période ; Q26 (`$match` sur la période) |
| `driver_id` | `{ "driver.id": 1 }` | Mise à jour de la note dans tous les trajets d'un conducteur (`review.created`) |

Plus l'index `_id_` créé par MongoDB, qui sert les *upserts* par `trip_id`.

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
  modification. Après un changement de validation, reconstruire la copie (`scripts/reindex-mongo`).
- Changer les clés d'un index existant : le script échoue (même nom, clés différentes). Supprimer d'abord l'ancien
  (`db.trips_search.dropIndex("<nom>")` en root), puis relancer le script.

## Le consommateur trip-indexer

Processus à part de l'API (issue #18) : il lit `events:trips` dans le groupe `trip-indexer` ([redis.md](redis.md),
« Lecture ») et tient `trips_search` à jour. Code : `backend/workers/tripIndexer.js` (lancement),
`backend/services/tripIndexer.service.js` (règles), `backend/models/tripSearch.model.js` (écritures MongoDB) et
`createTripEventReader` dans `backend/models/tripEvent.model.js` (lecture du Stream).

```bash
# Depuis backend/, bases démarrées, collection créée (trips-search.js ci-dessus) ; Ctrl+C pour l'arrêter
npm run indexer
```

- **Comptes** : ceux de l'API (`REDIS_URL`, `MONGODB_URI`, `MONGODB_DB`). Le rôle `readWrite` suffit. Il crée le groupe
  au premier lancement (`XGROUP CREATE … $ MKSTREAM`) : les événements publiés avant ne sont pas lus, la reconstruction
  (`scripts/reindex-mongo.js`, issue #19) les rattrape.
- **Nom dans le groupe** : `trip-indexer-<nom de la machine>`, le même à chaque redémarrage, pour retrouver ses
  entrées en attente.
- **Ce que fait chaque événement** :

| Événement | Écriture dans `trips_search` |
|---|---|
| `trip.created`, `trip.updated` | `replaceOne` du document entier, en *upsert* : le `payload` porte l'état après l'écriture. `origin` et `destination` arrivent sous la forme du contrat d'API (`city`, `lat`, `lon`) et deviennent des points GeoJSON ; `departureTime` devient une date ; seuls les champs de la validation sont recopiés |
| `booking.created`, `booking.cancelled` | `updateOne` de `seatsLeft`, `version` et `updatedAt`, **sans** *upsert* |
| `trip.deleted` | `updateOne` : `status: "deleted"`, `version` et `updatedAt`. Le document est **gardé** |
| `review.created` | `updateMany` sur `driver.id` (index `driver_id`) de `driver.rating` et `driver.ratingCount`, seulement là où `driver.ratingCount` est plus petit |

- **Ordre et rejeu** : chaque écriture d'un trajet porte le filtre `{ _id, version: { $not: { $gt: v } } }`. Un événement
  dont la `version` est **strictement plus petite** que celle de la copie ne change rien (en retard, arrivé dans le
  désordre). Une version **égale** est appliquée : tout événement de version `v` décrit l'état après l'écriture `v`, et
  deux événements peuvent porter la même ([redis.md](redis.md)). Rejouer un événement réécrit donc le même état, sans
  doublon : l'*upsert* se fait sur `_id`, et une copie plus récente fait refuser l'insertion (clé en double), comptée
  comme un événement en retard. `$not` prend aussi une copie sans `version`, comptée comme 0.
- **Trajet supprimé** : sa copie reste, avec `status: "deleted"` et la version de la suppression. Un `trip.updated`
  encore en route est alors plus ancien et ignoré, au lieu de recréer le trajet. **Les recherches et statistiques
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
    reconstruction ;
  - la note du conducteur d'un `trip.updated` remplace celle de la copie, même si un `review.created` plus récent est
    déjà passé : elle se corrige au prochain avis ;
  - un consommateur qui change de nom (autre machine) laisse ses entrées en attente à l'ancien nom : elles se
    voient dans `XPENDING` et se reprennent avec `XAUTOCLAIM`, que le consommateur ne fait pas encore.

## Points ouverts

À trancher entre le Responsable base secondaire et le pôle API, puis à reporter ici et dans le script :

- **Valeurs de `status`** : aucune liste n'est documentée. La validation exige seulement un texte de 1 à 30 caractères ;
  une fois la liste fixée, elle peut devenir un `enum`. `deleted` est déjà pris par le consommateur (trajet supprimé).
