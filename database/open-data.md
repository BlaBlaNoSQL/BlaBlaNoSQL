# Jeux de données open data

Données importées dans les bases pour une volumétrie réaliste (issue #12). Elles complètent les comptes de démo
(`seed-users.cql`) et les trajets de démo (`scripts/seed-trips.js`, [cassandra.md](../docs/bases/cassandra.md)), qui
restent le jeu de la recette.

## Source et licence

| Jeu | Éditeur | Licence | Adresse |
| --- | ------- | ------- | ------- |
| Trajets réalisés en covoiturage, Registre de preuve de covoiturage | Organisation « Registre de Preuve de Covoiturage » sur data.gouv.fr | [Licence Ouverte / Open Licence](https://www.etalab.gouv.fr/licence-ouverte-open-licence) (`fr-lo`) | [data.gouv.fr](https://www.data.gouv.fr/fr/datasets/trajets-realises-en-covoiturage-registre-de-preuve-de-covoiturage/) |

- **Contenu** : un fichier CSV par mois depuis juillet 2022 (`2026-11.csv` : 337 Mo, environ 996 000 trajets).
  Une ligne est un couple passager-conducteur ; `trip_id` regroupe les passagers d'une même voiture.
- **Anonymisation par l'éditeur** : aucun identifiant de conducteur ni de passager, heures arrondies à 10 minutes,
  coordonnées tronquées (70 à 700 m selon la densité), communes de moins de 6 trajets retirées. Aucune donnée
  personnelle n'entre donc dans nos bases.
- **Attribution** (Licence Ouverte) : la source est citée ici ; le script affiche à chaque import le fichier lu (mois
  et adresse).
- **Communes** : le registre donne déjà, pour chaque trajet, le nom de la commune et des coordonnées. Aucun second jeu
  n'est importé. La page de l'API Géo (`geo.api.gouv.fr`) ne donne pas de licence pour ses données, et le jeu « Communes
  - France » de data.gouv.fr ne couvre que l'Ille-et-Vilaine (archivé) : à revoir si l'on veut les centres-villes.

## Ce que le script fait

```bash
cd scripts && npm ci
npm run import:open-data                              # dernier mois publié, 20 000 trajets
npm run import:open-data -- --month 2026-11 --limit 50000
npm run import:open-data -- --file ./2026-11.csv      # fichier déjà téléchargé
```

Après `schema.cql`, `seed-users.cql` et `database/mongodb/trips-search.js`, avec les comptes de l'API de `.env`. Prendre
un instantané Cassandra avant (`nodetool snapshot`, [AGENTS.md](AGENTS.md) §3).

1. **Lecture** : le fichier du mois est lu en flux depuis data.gouv.fr (jamais écrit sur le disque), ou depuis
   `--file`. Les lignes sans commune, sans coordonnées, sans date lisible ou sans place sont écartées.
2. **Échantillon** : les `--limit` trajets (20 000 par défaut, 200 000 au plus) dont l'empreinte du `trip_id` est la
   plus petite. Ils sont donc répartis sur tout le mois, et **le même fichier donne toujours le même échantillon**,
   avec tous les passagers de chaque trajet gardé.
3. **Conversion** (`scripts/lib/openData.js`) :
   - un trajet par `trip_id` : départ, villes et coordonnées du passager parti le plus tôt ; statut `done` (trajet
     passé), version 1 ;
   - une réservation `confirmed` par passager, avec ses places (`passenger_seats`) ;
   - **générés**, car absents du fichier : le conducteur et les passagers, le prix (8 centimes du kilomètre, arrondi à
     50 centimes, 2 € au moins), les places offertes (places réservées + 0 à 2), les options, les dates de publication
     et de réservation (avant le départ) ;
   - villes normalisées par `cityKey` ([backend/utils/tripKeys.js](../backend/utils/tripKeys.js)), comme l'API ; un
     trajet dont une ville n'a aucune lettre latine est écarté.
4. **Écriture** (`scripts/lib/openDataImporter.js`), dans cet ordre :
   - comptes : `users` puis `users_by_email`, chacun en `IF NOT EXISTS`, comme une inscription ;
   - trajets : par le chargeur des trajets de démo (`scripts/lib/tripSeeder.js`) : `trips` en `IF NOT EXISTS`, puis
     les deux copies et le document MongoDB `trips_search` réécrits depuis la ligne relue ;
   - réservations : `bookings_by_trip` puis `bookings` en `IF NOT EXISTS` (comme toute écriture de leur statut, Q13),
     puis `bookings_by_user` avec la date et le statut de la ligne `bookings`.

**Rejouable sans doublon** : chaque identifiant est tiré de la clé du fichier (UUID version 8, à partir de `trip_id`,
de `journey_id` ou du numéro du compte), et chaque ligne n'est écrite que si elle manque. Relancer le même import ne
crée rien et termine un import interrompu. Un autre mois, ou une autre limite, ajoute seulement les trajets qui
manquent.

## Comptes générés

| Rôle | Comptes | Adresse | Mot de passe |
| ---- | ------- | ------- | ------------ |
| conducteur | 1 000 au plus | `import.conducteur.NNNN@example.test` | `Demo-Import-2026` |
| passager | 4 000 au plus | `import.passager.NNNN@example.test` | `Demo-Import-2026` |

- Noms générés (listes de prénoms et de noms de lieux), jamais de personne réelle. Seuls les comptes utilisés par
  l'échantillon sont créés.
- **Mot de passe haché comme en production** (bcrypt, coût 12), mais **un seul hachage partagé** par tous les comptes
  importés : le calculer pour chacun prendrait plusieurs minutes. Le hachage a été calculé une fois, hors du dépôt.
  Ces comptes ne doivent exister que sur les bases de développement et de recette.
- Le conducteur d'un trajet et ses passagers sont tirés dans ces deux réserves : un conducteur a donc plusieurs
  trajets, ce qui alimente « mes trajets » et les statistiques.

## Volumétrie obtenue

Import de référence du 09/12/2026 : fichier `2026-11.csv`, limite par défaut (20 000), sur des bases Docker vides
(Cassandra et MongoDB en un nœud chacun, poste de développement).

| Étape | Nombre |
| ----- | ------ |
| Lignes du fichier | 996 313 |
| Écartées, incomplètes (commune, coordonnées, date ou places manquantes) | 49 576 |
| Écartées, départ et arrivée dans la même ville (refusés par `POST /trips`) | 81 320 |
| **Trajets importés** (`trips`, ses deux copies, `trips_search`) | **20 000** |
| **Réservations** (`bookings`, `bookings_by_trip`, `bookings_by_user`) | **24 432** |
| **Comptes générés** (1 000 conducteurs, 3 984 passagers) | **4 984** |

- Durée : 118 s (lecture en flux du fichier de 337 Mo et écritures, 16 à la fois). Rejeu : 101 s, **aucune ligne
  créée**.
- Liaisons les plus fréquentes de l'échantillon : Le Tampon → Saint-Pierre (51 trajets), Saint-Pierre → Le Tampon
  (39), Chambéry → Le Bourget-du-Lac (33). Chaque conducteur a 20 trajets en moyenne.
- Pour plus de volume : `--limit 200000` (le maximum), ou plusieurs mois l'un après l'autre.

## Limites

- **Trajets passés** : statut `done`, ils ne sortent pas dans la recherche de trajets à venir ; la recherche est
  essayée avec les trajets de démo.
- **Pas d'avis ni de positions** : ces tables arrivent en v0.4 ; l'import pourra les ajouter.
- **Le script écrit lui-même les comptes et les réservations** au lieu de passer par les models du back. Les trajets
  (Q6) reprennent les requêtes de l'API (`backend/models/tripStatements.js`,
  [#94](https://github.com/BlaBlaNoSQL/BlaBlaNoSQL/issues/94)), avec `IF NOT EXISTS` sur `trips` pour le rejeu.
- Pas de suppression : pour repartir de zéro, recréer la base de développement.
