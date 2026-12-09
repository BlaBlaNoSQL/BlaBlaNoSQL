![BlaBlaNoSQL — covoiturage temps réel, architecture NoSQL distribuée](docs/assets/banner.svg)

# BlaBlaNoSQL

Plateforme de covoiturage temps réel de type BlaBlaCar, réalisée dans le cadre du projet NoSQL du BUT3 (groupe de 10 étudiants, 16 h de conception et de développement).

L'enjeu : gérer des données très dynamiques (positions GPS, trajets, réservations, évaluations) avec rapidité, disponibilité et montée en charge, grâce à une architecture NoSQL à trois bases (Cassandra, Redis, MongoDB).

## Stack

| Couche | Technologie |
|---|---|
| Front | React |
| API | Node.js / Express.js (API REST) |
| Sécurité | JWT avec rôles |
| Base principale (imposée) | Apache Cassandra |
| Bases secondaires | Redis (temps réel, cache, événements) et MongoDB (recherche, statistiques), voir [docs/bases/seconde-base.md](docs/bases/seconde-base.md) |
| Versioning | Git / GitHub |

## Fonctionnalités minimales

- Authentification JWT (inscription, connexion, rôles)
- Publication de trajets (création, modification, suppression)
- Réservation de places et annulation
- Recherche multicritère (départ, destination, date, prix, places...)
- Évaluations conducteurs / passagers
- Géolocalisation simulée : position actuelle, progression du trajet, historique et rejeu du parcours

## Équipe et rôles

| Pôle | Rôle | Membres |
|---|---|---|
| Coordination | Chef de projet | Max |
| Coordination | Assistant chef de projet | Malik |
| Bases de données | Architecte NoSQL | Arthur |
| Bases de données | Base principale (Cassandra) | Louis, Jules Didry |
| Bases de données | Base secondaire | Loïs, Benjamin |
| Back | Développeurs API | Mathis, Remi |
| Back | Sécurité JWT | Scotty, Malik |
| Front | Développeurs React | Nina, Yael, Milan, Jules Gayet |
| Qualité et documentation | Qualité et documentation | Henzo, Léo, Thurian |

Chaque PR est approuvée par le responsable du pôle de son auteur et par une personne du pôle Qualité
([AGENTS.md](AGENTS.md) §2). Les responsables de chaque pôle et les identifiants GitHub des membres sont dans
[`.github/poles.json`](.github/poles.json) : la relecture leur est demandée automatiquement
([Relecture du pôle](docs/equipe/organisation-git.md#relecture-du-pôle)).

## Arborescence

```
BlaBlaNoSQL/
├── backend/        API Express (routes, controllers, services, middlewares, models, config)
├── frontend/       Application React
├── database/       Schémas, scripts CQL, jeux de données de démo (seed)
├── scripts/        Scripts de données : trajets de démo, import open data, simulation et tests de charge
├── docs/           Documentation technique
├── .github/        CI, modèles d'issue et de PR, contrôle du nommage
├── .claude/        Skills et réglages partagés de Claude Code
├── .env.example
├── .nvmrc          Version de Node.js
├── AGENTS.md       Règles communes (CLAUDE.md y renvoie)
├── CONTRIBUTING.md
├── DEFINITION_OF_DONE.md
└── README.md
```

## Démarrage rapide

Il faut Docker et Node.js (version de [`.nvmrc`](.nvmrc)). Le backend et le frontend restent ouverts chacun dans leur terminal.

```bash
# 1. Cloner le dépôt
git clone https://github.com/BlaBlaNoSQL/BlaBlaNoSQL.git && cd BlaBlaNoSQL

# 2. Configurer l'environnement
cp .env.example .env        # puis renseigner les valeurs

# 3. Lancer les bases (Cassandra, Redis, MongoDB) et attendre qu'elles soient prêtes
docker compose up -d --wait   # Cassandra met environ une minute à démarrer
docker compose wait cassandra-init   # attend la création des comptes Cassandra

# 4. Créer les tables Cassandra (rejouable), avec le compte d'administration
docker compose exec cassandra sh -c 'cqlsh -u "$CASSANDRA_ADMIN_USER" -p "$CASSANDRA_ADMIN_PASSWORD" -f /database/schema.cql'
#    Collection MongoDB trips_search, sa validation et ses index (rejouable), avec le compte root
docker compose exec mongodb sh -c 'mongosh --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin /database/mongodb/trips-search.js'
#    Comptes de démo (un par rôle, plus un compte banni)
docker compose exec cassandra sh -c 'cqlsh -u "$CASSANDRA_ADMIN_USER" -p "$CASSANDRA_ADMIN_PASSWORD" -f /database/seed-users.cql'
#    Trajets de démo, dans Cassandra et MongoDB (rejouable ; --reset pour les redater du jour)
(cd scripts && npm ci && npm run seed:trips)
#    Facultatif : 20 000 trajets passés de l'open data, environ 2 min (database/open-data.md)
(cd scripts && npm run import:open-data)

# 5. Backend
cd backend && npm ci && npm start    # http://localhost:3000/api/health

# 6. Frontend, dans un second terminal, depuis la racine du dépôt
cd frontend && npm ci && npm run dev    # http://localhost:5173

# 7. Facultatif, dans un troisième terminal, l'API lancée : faire rouler le trajet de démo n° 1 (Limoges → Bordeaux).
#    Le compte de SIMULATOR_EMAIL (.env) doit en être le conducteur ; les points arrivent dans l'historique et le
#    flux de suivi en direct (GET /api/trips/:id/positions/stream)
(cd scripts && npm run simulate:positions -- --trip d1000000-0000-4000-8000-000000000001)
```

### Les bases en local

[`docker-compose.yml`](docker-compose.yml) lance les trois bases, accessibles seulement depuis ce poste et **protégées par
mot de passe**. Avant le premier lancement : `cp .env.example .env`, puis remplacer chaque mot de passe de `.env`.
Règles de sécurité, comptes et sauvegardes : [docs/bases/securite.md](docs/bases/securite.md).

| Base      | Image              | Port    | Remarque                                                   |
| --------- | ------------------ | ------- | ---------------------------------------------------------- |
| Cassandra | `cassandra:5.0`    | `9042`  | Un nœud, datacenter `datacenter1` (`CASSANDRA_LOCAL_DC`)    |
| Redis     | `redis:8.0-alpine` | `6379`  | 256 Mo de mémoire au plus                                  |
| MongoDB   | `mongo:8.2`        | `27017` | Replica set `rs0` d'un seul nœud, initialisé au démarrage  |

- État des bases : `docker compose ps -a` (chaque base est `healthy`, `cassandra-init` a terminé avec le code 0).
- Lancer un script CQL de `database/`, avec le compte d'administration :

  ```bash
  docker compose exec cassandra sh -c 'cqlsh -u "$CASSANDRA_ADMIN_USER" -p "$CASSANDRA_ADMIN_PASSWORD" -f /database/<fichier>.cql'
  ```

- Créer ou vérifier la collection MongoDB `trips_search` (scripts de `database/mongodb/`) :
  [docs/bases/mongodb.md](docs/bases/mongodb.md).
- Ouvrir un shell avec le compte de l'API :

  ```bash
  docker compose exec redis sh -c 'redis-cli --no-auth-warning --user "$REDIS_USER" --pass "$REDIS_PASSWORD"'
  ```

  ```bash
  docker compose exec mongodb sh -c 'mongosh -u "$MONGODB_USER" -p "$MONGODB_PASSWORD" --authenticationDatabase "$MONGODB_DB" "$MONGODB_DB"'
  ```

- Arrêter : `docker compose down` (les données sont gardées). `docker compose down -v` **efface toutes les données** :
  prendre un instantané Cassandra avant **et le copier hors du volume**, sinon il disparaît avec lui
  ([securite.md](docs/bases/securite.md), §4).
- Port déjà pris (un conteneur de TD, par exemple) : changer `CASSANDRA_PORT`, `REDIS_PORT` ou `MONGODB_PORT` dans `.env`,
  puis la connexion correspondante (`CASSANDRA_CONTACT_POINTS=127.0.0.1:<port>`, `REDIS_URL`, `MONGODB_URI`).

## Documentation

- [Règles communes (équipe et agents IA)](AGENTS.md) · [Contribuer](CONTRIBUTING.md) · [Definition of Done](DEFINITION_OF_DONE.md)
- [Sommaire de la documentation](docs/README.md) · [Journal des décisions](docs/decisions.md)
- [Architecture](docs/architecture/architecture.md)
- [API REST](docs/api/api-rest.md)
- [Analyse des bases de données](docs/architecture/analyse-bdd.md)
- [Requêtes de l'application](docs/bases/requetes.md)
- [Base Cassandra](docs/bases/cassandra.md)
- [Redis : clés et événements](docs/bases/redis.md)
- [MongoDB : collection trips_search](docs/bases/mongodb.md)
- [Sécurité des bases](docs/bases/securite.md)
- [Bases secondaires : justification](docs/bases/seconde-base.md)
- [JWT et sécurité](docs/securite/jwt.md)
- [Accessibilité du front](docs/front/accessibilite.md)
- [Socle de l'API](docs/api/socle.md)
- [Maquettes des écrans](docs/front/maquettes.md)
- [Organisation Git](docs/equipe/organisation-git.md)
- [Versions et feuille de route](docs/equipe/versions.md)
- [Utilisation de l'IA](docs/equipe/utilisation-ia.md)
- [Issues à créer](docs/equipe/issues-a-creer.md)
- [README backend](backend/README.md) · [README frontend](frontend/README.md)

## Livrables attendus

Code source, README, documentation API, schéma des bases, jeu de données de démo (idéalement volumineux et réaliste : open data, Kaggle, API publiques), application fonctionnelle.

## Barème (rappel, /20)

| Critère | Points |
|---|---|
| Modélisation NoSQL | 5 |
| Choix et justification de la seconde base | 2 |
| Requêtes complexes | 3 |
| API REST (Express) | 3 |
| Application React | 3 |
| JWT et sécurité | 2 |
| Documentation | 1 |
| Organisation d'équipe | 1 |
