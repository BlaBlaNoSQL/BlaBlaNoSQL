# MongoDB : collection `trips_search`

Le contrat de la copie MongoDB des trajets : forme des documents, validation, index et façon de les créer. Tenu par le
Responsable base secondaire. **Un champ ou un index ne change pas sans prévenir l'équipe**, dans une PR qui met à jour ce
fichier et [database/mongodb/trips-search.js](../../database/mongodb/trips-search.js).

Pourquoi MongoDB et ce qu'il porte : [seconde-base.md](seconde-base.md) et
[architecture/analyse-bdd.md](../architecture/analyse-bdd.md) (section 6). Les requêtes qui l'utilisent :
[requetes.md](requetes.md) (Q11, Q12, Q26). Comptes et droits : [securite.md](securite.md).

## Règles

- **Copie, jamais référence.** Un document de `trips_search` n'est écrit que par le consommateur des événements
  `events:trips` ([redis.md](redis.md)), par *upsert* sur `_id` = `trip_id`, ou par `scripts/reindex-mongo.js`
  ([Reconstruire la copie](#reconstruire-la-copie)). Tout se reconstruit depuis Cassandra.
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
| `departureTime`, `updatedAt` | oui | Type `date` : le consommateur convertit les dates ISO des événements, sinon les plages de dates et les index ne marchent pas |
| `price` | oui | Nombre ≥ 0 |
| `seatsTotal` | oui | Entier ≥ 1 |
| `seatsLeft` | oui | Entier ≥ 0, et `seatsLeft` ≤ `seatsTotal` (règle `$expr`) |
| `status` | oui | Texte de 1 à 30 caractères ; liste des valeurs à fixer avec le pôle API |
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
  modification. Après un changement de validation, reconstruire la copie ([ci-dessous](#reconstruire-la-copie)).
- Changer les clés d'un index existant : le script échoue (même nom, clés différentes). Supprimer d'abord l'ancien
  (`db.trips_search.dropIndex("<nom>")` en root), puis relancer le script.

## Reconstruire la copie

`scripts/reindex-mongo.js` (issue #19) **vide** `trips_search`, puis la remplit à nouveau depuis la table `trips` de
Cassandra. À lancer pour rattraper un événement perdu (API arrêtée entre l'écriture Cassandra et le `XADD`, MongoDB en
panne), après un changement de validation, ou sur une base MongoDB repartie de zéro.

```bash
# Depuis scripts/, bases démarrées, collection créée (trips-search.js ci-dessus)
npm ci
node --env-file-if-exists=../.env reindex-mongo.js
```

- **Comptes** : les comptes applicatifs de `.env` (`CASSANDRA_*`, `MONGODB_URI`, `MONGODB_DB`), comme l'API. Le rôle
  `readWrite` suffit (`deleteMany`, `bulkWrite`) ; le script ne touche ni à la validation ni aux index.
- **Lecture** : toute la table `trips`, par pages de 500 (`fetchSize`), en `LOCAL_QUORUM`, sans `WHERE` donc sans
  `ALLOW FILTERING`. Lecture complète acceptable pour un script de maintenance, jamais pour une requête de l'API. Le
  prénom de chaque conducteur est lu une fois dans `users` (Q2).
- **Écriture** : un document par trajet, construit par `toSearchDocument` (`scripts/lib/tripSeeder.js`), la même
  fonction que les trajets de démo. Écrit par `bulkWrite` non ordonné, en *upsert* sur `_id` : un document écrit entre
  temps par le consommateur est remplacé, sans erreur de doublon.
- **Valeurs que Cassandra ne garde pas** : `driver.rating` vaut `null` et `driver.ratingCount` 0 tant que les notes
  n'existent pas (issue #34) ; `updatedAt` reprend `created_at` du trajet, faute de date de dernière modification
  dans `trips`.
- **Trajet refusé** (conducteur sans prénom dans `users`, document refusé par la validation) : signalé avec son
  `trip_id` et la raison, les autres sont écrits quand même ; code de sortie 1. Toute autre erreur (base injoignable)
  arrête le script, code de sortie 1.
- **Rejouable** : un script arrêté en cours de route laisse une copie incomplète ; le relancer la reconstruit
  entièrement. Pendant la reconstruction, la recherche MongoDB est incomplète : la recherche de repli sur Cassandra
  (`trips_by_route_date`) reste disponible.
- Lancement à la demande seulement. Le lancer aussi au démarrage de l'API reste une question ouverte
  ([analyse-bdd.md](../architecture/analyse-bdd.md), section 12, point 3).

Sortie attendue :

```text
trips_search emptied: <n> document(s) removed.
Trips read from Cassandra: <n>; documents written: <n>.
```

## Points ouverts

À trancher entre le Responsable base secondaire et le pôle API, puis à reporter ici et dans le script :

- **Valeurs de `status`** : aucune liste n'est documentée. La validation exige seulement un texte de 1 à 30 caractères ;
  une fois la liste fixée, elle peut devenir un `enum`.
- **Source de `updatedAt`** : la validation l'exige, mais le `payload` de `trip.created` et `trip.updated`
  ([redis.md](redis.md)) ne le contient pas. Deux options : le consommateur reprend `occurredAt` de l'événement, ou
  l'API ajoute `updatedAt` au `payload`. Sans l'un ou l'autre, l'*upsert* d'un trajet est refusé.
