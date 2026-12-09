# Test de charge des positions en direct (Redis)

Issue #41. But : vérifier que Redis tient le flux de positions GPS estimé dans
[analyse-bdd.md](../architecture/analyse-bdd.md) (« Estimation de la charge » : 2 000 trajets en cours, un point toutes
les 5 s, **400 positions/s**, 4 suiveurs par trajet), puis 2 à 5 fois plus, et que la diffusion en direct suit.

Ce premier lot couvre **Redis seul**. L'écriture de chaque position dans Cassandra (`positions_by_trip`, en `ONE`)
arrive avec l'issue #21 : le script sera complété et relancé à ce moment-là.

## Ce que fait le script

`scripts/load-positions.js` passe par **le même code que l'API** : la connexion de `backend/config/redis.js` (compte
applicatif, `REDIS_URL` de `.env`) et `backend/models/position.model.js`.

- **Écriture** : chaque position est un `save()`, soit un seul `EVAL` (script Lua : `HSET` + `EXPIRE` + `GEOADD` +
  `ZADD` + `PUBLISH`). Les envois sont étalés régulièrement dans la seconde, pas en rafale, avec au plus 256 requêtes en
  vol.
- **Suiveurs** : `--followers` fonctions d'écoute par trajet, ajoutées par `subscribe()` sur la connexion Pub/Sub
  partagée, comme l'API (un seul `SUBSCRIBE` par trajet) : Redis envoie un message par position à cette connexion, et
  c'est Node qui le passe à chaque suiveur. Chaque message reçu donne le délai entre l'envoi (`ts`) et la réception.
- **Paliers** : un débit cible tenu `--duration` secondes. Pour chaque palier, un tableau : positions envoyées, écrites,
  ignorées, erreurs, débit obtenu, latence d'écriture (médiane, p95, max), messages reçus et attendus, délai de
  diffusion (médiane, p95), expiration d'une clé `{trip:<id>}:pos`.
- **Nettoyage** : à la fin, même sur Ctrl+C, désabonnement, retrait de la carte (`removeFromLive`) et suppression des
  clés des trajets simulés (UUID générés). Aucune donnée réelle n'est touchée, mais les trajets simulés passent par la
  carte partagée (`trips:live`) : **Redis de développement uniquement**, jamais celui d'une API utilisée. Un second
  Ctrl+C quitte sans nettoyer et laisse ces trajets sur la carte jusqu'au prochain `purgeStale`.

## Lancer le test

```bash
cd backend && npm ci && cd ../scripts && npm ci
docker compose up -d redis
npm run load:positions                                   # 2 000 trajets, paliers 400, 800, 2 000 positions/s, 60 s
npm run load:positions -- --steps 5000,10000 --duration 30
```

Options : `--trips` (2 000), `--interval` (5 s, pour le débit nominal affiché), `--steps` (400,800,2000), `--duration`
(60 s par palier), `--followers` (4). Code de sortie 1 si une écriture échoue, si un message est perdu ou illisible, ou
si une clé de position n'expire pas ; 130 après un Ctrl+C. Pendant le test, relever le processeur et la mémoire de Redis
dans un autre terminal : `docker stats blablanosql-redis-1`. Le compte de l'API n'a pas le droit de lancer `INFO` (ACL
`-@dangerous`) : le script le signale et renvoie à `docker stats`.

## Résultats du 09/12/2026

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

## Ce qu'on en retient

- **La cible est tenue avec une marge de 25 fois** : 10 000 positions/s, soit 25 fois les 400/s estimés, passent sans
  erreur, avec une diffusion en 2 ms au p95 jusqu'aux 8 000 suiveurs. Redis envoie un message par position à la
  connexion abonnée de l'API, Node le recopie pour les 4 suiveurs : avec N instances de l'API, Redis en enverrait N. La
  limite de Redis n'est pas atteinte : son processeur reste sous 15 %.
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
- **Sans l'API HTTP** : le test mesure Redis et le model, pas Express ni l'envoi aux navigateurs, qui reste à mesurer
  si le suivi par flux est retenu (« Suivi de position », à décider : [AGENTS.md](../../AGENTS.md), §7).
- **Sans Cassandra** : voir l'issue #21 ci-dessus.
