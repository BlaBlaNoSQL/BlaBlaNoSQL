# Test de charge des positions en direct (Redis et Cassandra)

Issue #41. But : vérifier que Redis et Cassandra tiennent le flux de positions GPS estimé dans
[analyse-bdd.md](../architecture/analyse-bdd.md) (« Estimation de la charge » : 2 000 trajets en cours, un point toutes
les 5 s, **400 positions/s**, 4 suiveurs par trajet), puis 2 à 5 fois plus, et que la diffusion en direct suit.

Deux passages : **Redis seul** (position courante et diffusion), puis avec `--cassandra` **le chemin complet de l'API**
(Q20) : chaque position est d'abord écrite dans l'historique Cassandra (`positions_by_trip`, en `ONE`, issue #21), puis
dans Redis.

## Ce que fait le script

`scripts/load-positions.js` passe par **le même code que l'API** : les connexions de `backend/config/redis.js` et
`backend/config/cassandra.js` (comptes applicatifs de `.env`), `backend/models/position.model.js` et, avec
`--cassandra`, `backend/models/positionHistory.model.js`.

- **Écriture** : chaque position est un `save()`, soit un seul `EVAL` (script Lua : `HSET` + `EXPIRE` + `GEOADD` +
  `ZADD` + `PUBLISH`). Les envois sont étalés régulièrement dans la seconde, pas en rafale, avec au plus 256 requêtes en
  vol. Avec `--cassandra`, chaque position passe d'abord par `saveMany` (un `INSERT` en `ONE`), puis par Redis ; un
  échec de Cassandra arrête la position avant Redis, comme l'API. La durée de l'écriture Cassandra est mesurée à part.
- **Suiveurs** : `--followers` fonctions d'écoute par trajet, ajoutées par `subscribe()` sur la connexion Pub/Sub
  partagée, comme l'API (un seul `SUBSCRIBE` par trajet) : Redis envoie un message par position à cette connexion, et
  c'est Node qui le passe à chaque suiveur. Chaque message reçu donne le délai entre l'envoi (`ts`) et la réception.
- **Paliers** : un débit cible tenu `--duration` secondes. Pour chaque palier, un tableau : positions envoyées, écrites,
  ignorées, erreurs, débit obtenu, latence d'écriture (médiane, p95, max), messages reçus et attendus, délai de
  diffusion (médiane, p95), expiration d'une clé `{trip:<id>}:pos` ; avec `--cassandra`, latence de l'écriture dans
  Cassandra (médiane, p95, max).
- **Nettoyage** : à la fin, même sur Ctrl+C, désabonnement, retrait de la carte (`removeFromLive`) et suppression des
  clés des trajets simulés (UUID générés). Aucune donnée réelle n'est touchée, mais les trajets simulés passent par la
  carte partagée (`trips:live`) : **Redis de développement uniquement**, jamais celui d'une API utilisée. Un second
  Ctrl+C quitte sans nettoyer et laisse ces trajets sur la carte jusqu'au prochain `purgeStale`. Avec `--cassandra`,
  les partitions `positions_by_trip` des trajets simulés (un par jour UTC couvert) sont supprimées à la fin ; un
  second Ctrl+C les laisse en place. **Cassandra de développement uniquement** aussi : le script écrit environ 300 000
  lignes dans `positions_by_trip` de la base indiquée dans `.env` (jusqu'à 10 000 positions/s), et les suppressions
  laissent des *tombstones* pendant `gc_grace_seconds` (10 jours par défaut). Aucune donnée réelle n'est touchée,
  mais la base est chargée. Si Cassandra (ou une variable `CASSANDRA_*`) manque, le script le dit, ferme ce qu'il a
  ouvert et sort avec le code 1.

## Lancer le test

```bash
cd backend && npm ci && cd ../scripts && npm ci
docker compose up -d redis cassandra cassandra-init   # puis schema.cql chargé (README)
npm run load:positions                                   # 2 000 trajets, paliers 400, 800, 2 000 positions/s, 60 s
npm run load:positions -- --steps 5000,10000 --duration 30
npm run load:positions -- --cassandra                    # mêmes paliers, historique Cassandra puis Redis
```

Options : `--trips` (2 000), `--interval` (5 s, pour le débit nominal affiché), `--steps` (400,800,2000), `--duration`
(60 s par palier), `--followers` (4), `--cassandra` (sans valeur). Code de sortie 1 si une écriture échoue, si un
message est perdu ou illisible, ou si une clé de position n'expire pas ; 130 après un Ctrl+C. Pendant le test, relever
le processeur et la mémoire de Redis et de Cassandra dans un autre terminal : `docker stats blablanosql-redis-1
blablanosql-cassandra-1`. Le compte de l'API n'a pas le droit de lancer `INFO` (ACL `-@dangerous`) : le script le
signale et renvoie à `docker stats`.

## Résultats du 09/12/2026, Redis seul

Poste : Apple M3 (8 cœurs), Docker 29.8, Redis 8.0 (conteneur du projet, `maxmemory 256mb`, `noeviction`), Node 24.
2 000 trajets simulés, 4 suiveurs par trajet (8 000 fonctions d'écoute dans un seul processus Node).

| Palier | Durée | Positions écrites | Erreurs | Débit obtenu | Écriture : médiane / p95 / max | Messages reçus / attendus | Diffusion : médiane / p95 |
|---|---|---|---|---|---|---|---|
| 400/s (cible) | 60 s | 24 000 / 24 000 | 0 | 400,0/s | < 1 ms / 1 ms / 103 ms | 96 000 / 96 000 | < 1 ms / 1 ms |
| 800/s | 60 s | 48 000 / 48 000 | 0 | 800,0/s | 1 ms / 1 ms / 78 ms | 192 000 / 192 000 | 1 ms / 2 ms |
| 2 000/s | 60 s | 120 000 / 120 000 | 0 | 1 999,9/s | < 1 ms / 1 ms / 71 ms | 480 000 / 480 000 | < 1 ms / 1 ms |
| 5 000/s | 30 s | 150 000 / 150 000 | 0 | 4 999,5/s | 1 ms / 1 ms / 18 ms | 600 000 / 600 000 | 1 ms / 1 ms |
| 10 000/s | 30 s | 300 000 / 300 000 | 0 | 10 000,0/s | 1 ms / 2 ms / 66 ms | 1 200 000 / 1 200 000 | 1 ms / 2 ms |

`docker stats` pendant les paliers : Redis à **7,5 % de processeur au plus** jusqu'à 2 000/s, **14,3 %** à 10 000/s ;
mémoire entre 11 et 43 Mo, loin des 256 Mo. L'expiration des clés de position est vérifiée à chaque palier (TTL entre
594 et 598 s, sous les 600 s prévus), sans aucune éviction (politique `noeviction`, aucune erreur d'écriture).

## Résultats du 09/12/2026, Cassandra puis Redis

Même poste, même configuration, avec `--cassandra` : Cassandra 5.0 du projet (un nœud, `MAX_HEAP_SIZE` 1 Go, 4 cœurs
vus par le conteneur), table `positions_by_trip` de `schema.cql`. L'écriture d'une position compte maintenant
l'`INSERT` Cassandra puis l'`EVAL` Redis.

| Palier | Durée | Positions écrites | Erreurs | Débit obtenu | Écriture complète : médiane / p95 / max | dont Cassandra : médiane / p95 / max | Messages reçus / attendus | Diffusion : médiane / p95 |
|---|---|---|---|---|---|---|---|---|
| 400/s (cible) | 60 s | 24 000 / 24 000 | 0 | 399,9/s | 1 ms / 2 ms / 90 ms | 1 ms / 2 ms / 86 ms | 96 000 / 96 000 | 1 ms / 3 ms |
| 800/s | 60 s | 48 000 / 48 000 | 0 | 800,0/s | 1 ms / 2 ms / 102 ms | < 1 ms / 1 ms / 100 ms | 192 000 / 192 000 | 1 ms / 2 ms |
| 2 000/s | 60 s | 120 000 / 120 000 | 0 | 2 000,0/s | < 1 ms / 2 ms / 99 ms | < 1 ms / 1 ms / 96 ms | 480 000 / 480 000 | 1 ms / 2 ms |
| 5 000/s | 30 s | 150 000 / 150 000 | 0 | 5 000,0/s | 1 ms / 3 ms / 232 ms | < 1 ms / 2 ms / 229 ms | 600 000 / 600 000 | 1 ms / 3 ms |
| 10 000/s | 30 s | 300 000 / 300 000 | 0 | 9 999,3/s | 1 ms / 4 ms / 78 ms | 1 ms / 2 ms / 70 ms | 1 200 000 / 1 200 000 | 1 ms / 4 ms |

`docker stats` (un relevé toutes les 5 à 7 s) : Cassandra entre **11 et 25 % de processeur** jusqu'à 800/s, puis
**20 à 55 %** avec des **pics isolés à 110 %** (un peu plus d'un cœur sur 4) à 2 000/s et au-delà ; mémoire du
conteneur jusqu'à 1,6 Go (tas de 1 Go). Redis à 14,8 % au plus et 22 Mo. Les partitions des trajets simulés sont
supprimées à la fin : la table est vide après le test.

## Ce qu'on en retient

- **Cassandra tient aussi la cible avec une marge de 25 fois** : jusqu'à 10 000 positions/s, aucune erreur en `ONE`,
  l'écriture Cassandra reste à 2 ms au p95, et l'écriture complète (Cassandra puis Redis) à 4 ms au p95. Ajouter
  Cassandra devant Redis garde le délai de diffusion à quelques millisecondes (4 ms au p95 à 10 000/s, contre 2 ms
  pour Redis seul).
- **Les maximums viennent de Cassandra** (jusqu'à 229 ms à 5 000/s, contre 18 ms au même palier et 103 ms au plus pour
  Redis seul), en même temps que les pics de processeur. Cause non mesurée ; probablement l'écriture sur disque des
  données en mémoire (*flush*) ou la compaction, qui arrivent par à-coups. Le p95 ne bouge pas : ce sont des cas isolés.

- **Redis seul : la cible est tenue avec une marge de 25 fois** : 10 000 positions/s, soit 25 fois les 400/s estimés,
  passent sans erreur, avec une diffusion en 2 ms au p95 jusqu'aux 8 000 suiveurs. Redis envoie un message par position
  à la connexion abonnée de l'API, Node le recopie pour les 4 suiveurs : avec N instances de l'API, Redis en enverrait
  N. La limite de Redis n'est pas atteinte : son processeur reste sous 15 %.
- **Un seul aller-retour par position** (script Lua) garde la latence d'écriture à 1 ms au p95. Les maximums (jusqu'à
  103 ms) restent isolés : le p95 ne dépasse jamais 2 ms. Le script ne note pas à quel moment ils arrivent.
- **Mémoire** : les positions expirent comme prévu et la carte des trajets (`trips:live`) reste petite ; 256 Mo laissent
  une large marge.
- **Aucun réglage n'a été nécessaire** : configuration de `docker-compose.yml` inchangée.

## Limites du test

- **Un seul processus Node** envoie les positions et reçoit les messages : la machine de test compte dans les délais
  mesurés, et c'est elle qui plafonnerait la première au-delà de 10 000/s. Pour chercher la limite de Redis, lancer
  plusieurs processus en parallèle.
- **Redis et le script sur la même machine** : pas de latence réseau. En production, ajouter l'aller-retour réseau.
- **Durées en millisecondes entières** (`Date.now()`) : « < 1 ms » veut dire 0 ms mesuré.
- **Sans l'API HTTP** : le test mesure Redis et le model, pas Express ni l'envoi aux navigateurs par le flux SSE
  (`GET /trips/:id/positions/stream`, [api-rest.md](../api/api-rest.md)), qui reste à mesurer.
- **Cassandra sur un nœud, sur le même poste** : pas de réplication ni de réseau entre nœuds. Avec un facteur de
  réplication 3, chaque écriture part vers 3 nœuds ; en `ONE`, l'API n'attend toujours qu'une réponse.
- **Volume et compaction sur la durée** : chaque passage dure quelques minutes. À 400 positions/s tenues toute une
  journée, la table recevrait environ 35 millions de lignes par jour ; la place sur disque et le comportement de la
  compaction (`TimeWindowCompactionStrategy`, sans TTL) sur plusieurs jours ne sont pas mesurés ici.
- **Une position par appel** : `saveMany` est appelé avec un seul point, comme le contrat d'API actuel. Des lots de
  plusieurs points (jusqu'à 100) réduiraient le nombre d'allers-retours.
