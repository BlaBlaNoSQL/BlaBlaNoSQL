# Sécurité des bases de données

Objectif : **aucune intrusion, aucune perte de données.** Ce document dit ce qui protège les trois bases, ce qui reste à
la charge du code de l'API, et quoi faire si une donnée est perdue. Tenu par l'Architecte NoSQL.

Les protections décrites ici sont en place dans [`docker-compose.yml`](../../docker-compose.yml) et vérifiées (voir
« Vérifier » plus bas). La production en ajoute d'autres, listées en fin de document.

## 1. Les menaces et ce qui les arrête

| Menace                                        | Protection                                                                                         |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Quelqu'un sur le réseau atteint une base      | Ports liés à `127.0.0.1` seulement : aucune base n'est joignable depuis une autre machine          |
| Connexion sans mot de passe                   | Authentification obligatoire sur les trois bases ; comptes par défaut désactivés                   |
| Mot de passe par défaut connu (`cassandra/cassandra`) | Désactivé au premier démarrage (`database/docker/cassandra-init.sh`)                      |
| L'API compromise détruit ou détourne une base | Compte applicatif aux droits minimaux : pas de création ni de suppression de table, de base ou de compte |
| Redis efface une révocation de jeton          | `noeviction` : Redis n'efface aucune clé pour libérer de la mémoire ; seules les durées de vie le font |
| Commande destructrice dans Redis              | `FLUSHALL`, `KEYS`, `CONFIG`, `SHUTDOWN` et toute la catégorie `@dangerous` interdits au compte de l'API |
| Injection (CQL, opérateurs MongoDB)           | Requêtes préparées et entrées validées : règles du §3                                              |
| Secret publié sur GitHub                      | Mots de passe uniquement dans `.env`, ignoré par Git ; `.env.example` ne contient que des valeurs factices |
| Perte de données                              | Volumes Docker, instantanés Cassandra, Redis et MongoDB reconstructibles : §4                      |

## 2. Comptes et droits

Deux comptes par base : un compte **applicatif** pour l'API, un compte **d'administration** pour le schéma et la
maintenance. **L'API n'utilise jamais le compte d'administration.**

| Base      | Compte (`.env`)                         | Peut                                                         | Ne peut pas                                                     |
| --------- | --------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------- |
| Cassandra | `CASSANDRA_USER` (API)                  | Lire et écrire dans le keyspace `CASSANDRA_KEYSPACE`         | Créer, modifier ou supprimer une table ou un keyspace ; gérer les comptes ; lire un autre keyspace |
| Cassandra | `CASSANDRA_ADMIN_USER`                  | Tout (superutilisateur) : scripts `.cql`, maintenance        | —                                                               |
| Redis     | `REDIS_USER` (API)                      | Toutes les commandes de données (chaînes, hash, Streams, `GEO`, Pub/Sub…) | Commandes `@dangerous` ; l'utilisateur `default` est désactivé |
| MongoDB   | `MONGODB_USER` (API)                    | Lire et écrire dans la base `MONGODB_DB` (rôle `readWrite`)  | Toucher une autre base ; gérer les comptes ; changer une validation ; arrêter le serveur |
| MongoDB   | `MONGODB_ROOT_USER`                     | Tout (administration) : scripts de `database/mongodb/`       | —                                                               |

- Les comptes Cassandra et le keyspace sont créés par le service `cassandra-init` à chaque `docker compose up`, sans rien
  écraser. Le keyspace est créé avec une réplication locale d'un nœud (`'datacenter1': 1`) : les scripts `.cql` de
  `database/` créent les tables, avec `IF NOT EXISTS`, sans redéfinir le keyspace.
- Les comptes MongoDB sont créés **au premier démarrage seulement** (volume vide).
- **Changer un mot de passe de `.env`** :
  - Redis et compte applicatif Cassandra : pris en compte au prochain `docker compose up -d --wait` (Redis relit ses
    comptes à chaque démarrage, `cassandra-init` remet le compte applicatif à jour).
  - Compte d'administration Cassandra et comptes MongoDB : créés une seule fois, ils ne suivent pas `.env`. Changer
    d'abord le mot de passe dans la base, avec l'ancien (`ALTER ROLE … WITH PASSWORD` dans `cqlsh`,
    `db.changeUserPassword()` dans `mongosh` en `root`), puis dans `.env`, puis `docker compose up -d --wait`. Sinon
    `cassandra-init` attend 5 minutes puis échoue (« did not accept any login »), et l'API ou le contrôle de santé de
    MongoDB ne se connectent plus. Pour MongoDB, repartir d'un volume vide marche aussi (§4).
- **Limite connue de Cassandra** : le droit d'écriture (`MODIFY`) inclut `TRUNCATE`. Cassandra ne permet pas de séparer
  les deux. D'où la règle du §3 et l'instantané automatique du §4.

## 3. Règles pour le code qui accède aux bases

- **Cassandra** : requêtes préparées uniquement (`{ prepare: true }`), jamais de concaténation. **Aucun `TRUNCATE`, `DROP`
  ni `ALTER` dans le code de l'API** : le schéma ne change que par les scripts `.cql` de `database/`, joués par un compte
  d'administration.
- **MongoDB** : ne jamais passer un objet reçu de la requête (`req.body`, `req.query`) directement comme filtre ou mise à
  jour. Construire le filtre champ par champ à partir de valeurs validées, et refuser toute clé qui commence par `$` ou
  contient un `.` (sinon `{ "price": { "$gt": 0 } }` ou `$where` passent). Jamais `$where`, `$function` ni
  `$accumulator`. **Aucun `createIndex`, `dropIndex`, `drop` ni `collMod` dans le code de l'API**, même si le rôle
  `readWrite` les permet : la collection, sa validation et ses index ne changent que par les scripts de
  `database/mongodb/`, joués en `root` ([mongodb.md](mongodb.md)).
- **Redis** : les noms de clés ne sont construits qu'à partir d'identifiants déjà validés (UUID, IP), jamais d'un texte
  libre. Les noms et formats sont ceux de [redis.md](redis.md).
- **Partout** : les identifiants de connexion viennent de `.env` ; ils ne sont jamais journalisés, ni renvoyés dans une
  réponse d'erreur. Une erreur de base renvoie un message générique au client et le détail dans les journaux du serveur.
- **Connexion depuis l'API** (`backend/config/`), toujours avec les comptes applicatifs :
  - Cassandra : l'authentification est obligatoire. Le client `cassandra-driver` reçoit
    `authProvider: new cassandra.auth.PlainTextAuthProvider(CASSANDRA_USER, CASSANDRA_PASSWORD)`, en plus de
    `contactPoints` (`CASSANDRA_CONTACT_POINTS`), `localDataCenter` (`CASSANDRA_LOCAL_DC`) et `keyspace`.
  - Redis : `REDIS_URL` porte déjà le compte. `INFO` fait partie des commandes `@dangerous` refusées : l'état de Redis
    (`GET /api/health`) se vérifie avec `PING`.
  - MongoDB : `MONGODB_URI` porte le compte, `authSource` et `directConnection=true` (le replica set d'un nœud est déclaré
    en `localhost`) ; les garder tels quels.

## 4. Ne pas perdre de données

**Cassandra est la seule référence** : c'est elle qu'il faut protéger. Redis et MongoDB ne contiennent que des copies,
reconstructibles ([analyse-bdd.md](../architecture/analyse-bdd.md), section 6).

| Base      | Où sont les données                     | Si elles sont perdues                                                                 |
| --------- | --------------------------------------- | ------------------------------------------------------------------------------------- |
| Cassandra | Volume `blablanosql_cassandra-data`     | Restaurer un instantané (ci-dessous). Sans instantané : perte définitive               |
| MongoDB   | Volume `blablanosql_mongodb-data`       | Recréer la collection, sa validation et ses index (`database/mongodb/trips-search.js`, [mongodb.md](mongodb.md)), puis reconstruire depuis Cassandra (`scripts/reindex-mongo.js`, [mongodb.md](mongodb.md#reconstruire-la-copie)) |
| Redis     | Volume `blablanosql_redis-data`         | Rien à reconstruire : les positions reviennent avec les points suivants, le cache se remplit seul, le Stream se rattrape par la reconstruction de MongoDB. Les clés `jwt:*` sont perdues : tout le monde se reconnecte, et un jeton révoqué redevient valide jusqu'à son expiration (`JWT_EXPIRES_IN`) |

**Ce qui efface les données :**

- `docker compose down` arrête les conteneurs **et garde les données**.
- `docker compose down -v` **supprime les trois volumes, donc toutes les données**. À ne lancer que pour repartir d'une
  base vide, après un instantané **copié hors du volume** si les données comptent (voir plus bas).

**Instantanés Cassandra** (une copie de toutes les tables, prise en une seconde) :

```bash
docker compose exec cassandra nodetool snapshot -t avant-demo blablanosql
```

```bash
docker compose exec cassandra nodetool listsnapshots
```

- **Automatiques** : `auto_snapshot` est activé, donc Cassandra prend un instantané avant chaque `TRUNCATE` et chaque
  `DROP TABLE`. Un vidage accidentel se récupère (vérifié : instantané `truncated-…` créé).
- **À prendre à la main** avant toute opération risquée : changement de schéma, import massif, démo.
- Un instantané reste **dans le volume** : il ne survit pas à `down -v`. Pour le garder ailleurs, copier le dossier
  `snapshots/` du volume hors du conteneur (`docker compose cp`).
- **Restaurer** : recopier les fichiers de l'instantané dans le dossier de la table, puis
  `docker compose exec cassandra nodetool refresh blablanosql <table>`.

## 5. Vérifier

Après une modification de `docker-compose.yml` ou des scripts de `database/docker/` :

1. `docker compose up -d --wait`, puis `docker compose ps -a` : les trois bases sont `healthy` et `cassandra-init` a
   terminé avec le code 0.
2. Une connexion sans mot de passe est refusée sur les trois bases :
   `docker compose exec cassandra cqlsh`, `docker compose exec redis redis-cli SET x 1`,
   `docker compose exec mongodb mongosh --eval "db.getSiblingDB('blablanosql').x.findOne()"`.
3. Le compte applicatif lit et écrit, mais ne peut ni créer de table (`CREATE TABLE`), ni vider Redis (`FLUSHALL`), ni
   écrire dans une autre base MongoDB.

Après une modification des scripts de `database/mongodb/` : relancer `trips-search.js`, puis `check-trips-search.js`,
qui doit afficher « All checks passed. » (commandes dans [mongodb.md](mongodb.md)).

Résultat lors de la mise en place : 23 vérifications sur 23 conformes (authentification, droits minimaux, commandes
interdites, exposition réseau, instantané avant `TRUNCATE`).

## 6. En production (hors du périmètre local)

| Sujet                    | À prévoir                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------- |
| Réseau                   | Bases dans un réseau privé, jamais exposées sur Internet ; pare-feu limité aux serveurs de l'API |
| Chiffrement en transit   | TLS sur les trois bases (`client_encryption_options`, `tls-port`, `--tlsMode requireTLS`)        |
| Chiffrement au repos     | Disques chiffrés                                                                                |
| Redondance               | Cassandra : facteur de réplication 3 par datacenter, `LOCAL_QUORUM` ; MongoDB : replica set de 3 membres ; Redis : Sentinel |
| Sauvegardes              | Instantanés Cassandra planifiés et copiés hors de la machine ; restauration testée               |
| Secrets                  | Gestionnaire de secrets à la place du `.env` ; mots de passe longs, aléatoires, changés régulièrement |
| Journalisation           | Journal d'audit des connexions et des commandes d'administration                                 |
