# Test de charge des bases : 1 000 utilisateurs simultanés

Issue #40. But : vérifier que Cassandra, MongoDB et Redis tiennent **1 000 utilisateurs simultanés** qui se connectent,
cherchent, lisent un trajet, réservent et consultent leurs réservations, trouver à partir de combien d'utilisateurs ça
casse, et vérifier qu'**aucun trajet n'est surréservé** quand des centaines d'utilisateurs se disputent les dernières
places. Le test de charge des positions GPS est à part : [charge-positions.md](charge-positions.md).

## Ce que fait le script

`scripts/load-users.js` appelle **le code de l'API** (services et models de `backend/`, mêmes connexions et mêmes
comptes applicatifs de `.env`), sans passer par HTTP : il mesure les bases et leurs models, pas Express ni les
middlewares. Une **visite** d'un utilisateur simulé enchaîne :

| Requête | Appel | Base |
|---|---|---|
| Q2 connexion par e-mail | `userModel.findByEmail` | Cassandra `users_by_email` |
| Q11 recherche multicritère | requête de [requetes.md](requetes.md) sur `trips_search`, résultat mis en cache 60 s | MongoDB, cache Redis |
| Q10 recherche de repli | `tripService.search` (repli Cassandra, avec les lectures Q7 de chaque résultat) | Cassandra |
| Q7 détail d'un trajet | `tripService.getById` | Cassandra |
| Q13 réservation (30 % des visites) | `bookingService.book` | Cassandra (transactions légères), Redis (événement) |
| Q15 mes réservations | `bookingService.listByUser` | Cassandra |

Entre deux requêtes, l'utilisateur attend un temps de réflexion aléatoire (50 à 150 % de `--think`, 500 ms par défaut).
Les utilisateurs démarrent étalés sur un temps de réflexion, pas tous à la même milliseconde.

- **Données générées** : autant d'utilisateurs que le plus grand palier (`load-user-<n>@load.test`, domaine réservé,
  **sans mot de passe** : aucune connexion n'est possible avec ces comptes) et 120 trajets sur 4 axes et 3 jours, entre
  des villes réservées au test (`Test-Alpha`, `Test-Bravo`…), de **5 000 places** chacun (au-delà du maximum de l'API,
  8, exprès : le scénario ne remplit jamais un trajet). Ids fixes, donc rejouable : le script retire d'abord ce qu'un
  passage interrompu a laissé (voir « Nettoyage »), puis charge tout. Les recherches ne peuvent
  trouver que ces trajets, et le script ne réserve que des trajets du test : les trajets de démo ou d'un développeur ne
  sont jamais remplis.
- **Course aux dernières places** : à la fin, 300 utilisateurs réservent au même instant un trajet de 5 places. Le
  script lit ensuite `trips.seats_left` (en `SERIAL`) et `bookings_by_trip` et exige : `seats_left` jamais négatif,
  jamais plus de places réservées que de places, `seats_left` + places réservées = places du trajet, aucune réservation
  restée `pending`, et au moins une réservation réussie.
- **Nettoyage** : à la fin, y compris après un premier Ctrl+C (un second quitte sans nettoyer), retrait des
  utilisateurs, des trajets, de leurs copies, de leurs réservations et de leurs documents `trips_search`. Les événements
  publiés dans le flux Redis `events:trips` restent (le flux est borné). **Bases de développement uniquement** : le
  script écrit des milliers de lignes et de réservations, et les suppressions laissent des *tombstones* pendant
  `gc_grace_seconds`. **Après un arrêt brutal ou un second Ctrl+C**, le passage suivant retire ce qui reste : avant
  toute écriture, un passage note dans Redis (`load-users:max`) le plus grand nombre d'utilisateurs et de trajets qu'il
  peut laisser, et le balayage remonte jusqu'à ce repère, trou d'ids compris (un nettoyage coupé laisse les ids hauts
  derrière des ids bas déjà supprimés), puis continue tant qu'il trouve des lignes, au cas où Redis aurait perdu la clé.
  Le repère n'est retiré que si tout a été supprimé ; une suppression en échec est écrite sur la sortie d'erreur et le
  laisse. Les recherches Q11 mises en cache le sont sous le préfixe `load-search:` (jamais `search:*`, les clés de
  l'API), vidé au début et à la fin : sans cela, 60 s de cache nomment des trajets supprimés et le passage suivant
  échoue sur « Trip not found ».
- **Code de sortie** : 1 si une requête échoue **jusqu'à 1 000 utilisateurs** (la cible), si la course montre un
  problème, si une visite s'arrête sur une exception, ou si le nettoyage est incomplet ; 130 après un Ctrl+C. Au-delà de
  1 000, les erreurs sont ce que le test cherche (la limite) et n'échouent pas le passage.
- **Classement des réponses** : « Refusé » = réponse attendue de l'API (`ALREADY_BOOKED` pour Q13 : l'utilisateur a déjà
  une place sur ce trajet). Toute autre erreur, un 404 sur un trajet qui existe compris, est une erreur du test. Les
  durées d'une requête en erreur ne comptent pas dans les médianes.

## Lancer le test

```bash
cd backend && npm ci && cd ../scripts && npm ci
docker compose up -d cassandra cassandra-init mongodb redis
# schema.cql, seed-users.cql et database/mongodb/trips-search.js chargés (voir README et mongodb.md)
npm run load:users                                      # paliers 250, 500, 1000 et 2000 utilisateurs, 30 s
npm run load:users -- --steps 1000,2000,4000,8000 --duration 30
```

Options : `--steps` (250,500,1000,2000 : utilisateurs simultanés de chaque palier), `--duration` (30 s par palier),
`--think` (500 ms), `--trips` (120), `--book` (0,3 : part des visites qui réservent), `--race-users` (300),
`--race-seats` (5). Pendant le test, relever le processeur et la mémoire de chaque conteneur dans un autre terminal :
`docker stats blablanosql-cassandra-1 blablanosql-mongodb-1 blablanosql-redis-1`.

## Résultats du 09/12/2026

Poste : Apple M3 (8 cœurs), Docker 29.8 avec 4 cœurs et 4 Go pour les conteneurs, Cassandra 5.0 (un nœud, tas de 1 Go),
MongoDB 8.2 (replica set d'un nœud), Redis 8.0, Node 24. Un seul processus Node pour tous les utilisateurs simulés.
Chaque utilisateur envoie environ 2 requêtes par seconde (visite de 7 requêtes avec 500 ms de réflexion) :

| Utilisateurs | Visites | Requêtes/s | Erreurs | Q10 : p95 / max | Q13 : p95 / max | Q15 : p95 |
|---|---|---|---|---|---|---|
| 1 000 | 11 714 | 1 850 | 0 | 2,7 ms / 22 ms | 11 ms / 96 ms | 2,3 ms |
| 2 000 | 23 457 | 3 700 | 0 | 3,7 ms / 103 ms | 13 ms / 132 ms | 3,1 ms |
| 4 000 | 46 728 | 7 300 | 0 | 11 ms / 177 ms | 58 ms / 328 ms | 11 ms |
| **8 000** | 72 417 | 11 000 | **44 037 sur 384 000** | 151 ms / 964 ms | 883 ms / 1 430 ms | 279 ms |

Détail du palier de **1 000 utilisateurs** (la cible), 33,6 s :

| Requête | Nombre | OK | Refusé | Erreurs | Débit | Médiane | p95 | Max |
|---|---|---|---|---|---|---|---|---|
| Q2 connexion | 11 714 | 11 714 | 0 | 0 | 349,0/s | 0,4 ms | 1,2 ms | 16 ms |
| Q11, cache Redis | 11 623 | 11 623 | 0 | 0 | 346,3/s | 0,4 ms | 1,2 ms | 14 ms |
| Q11, MongoDB | 91 | 91 | 0 | 0 | 2,7/s | 2,5 ms | 5,6 ms | 22 ms |
| Q10 recherche de repli, Cassandra | 11 714 | 11 714 | 0 | 0 | 349,0/s | 1,0 ms | 2,7 ms | 22 ms |
| Q7 détail | 11 714 | 11 714 | 0 | 0 | 349,0/s | 0,4 ms | 1,1 ms | 21 ms |
| Q13 réservation | 3 480 | 3 412 | 68 | 0 | 103,7/s | 4,6 ms | 11 ms | 96 ms |
| Q15 mes réservations | 11 714 | 11 714 | 0 | 0 | 349,0/s | 0,8 ms | 2,3 ms | 23 ms |

**Course aux dernières places** (300 utilisateurs, 5 places, deux passages ; trois autres à 30 utilisateurs) : à chaque
fois 5 réservations réussies, `seats_left` à 0, 5 places confirmées, aucune réservation restée `pending` : **aucune
surréservation**. Sur 300 demandes, 260 à 264 reçoivent `NO_SEATS_LEFT` et **31 à 35 (10 à 12 %) reçoivent un 503** («
Trajet trop sollicité »), parce que leur transaction légère a été refusée 5 fois de suite avant qu'elles voient le
trajet complet : le 503 est correct, mais la réponse attendue pour ces utilisateurs était « complet ».

`docker stats` (un relevé toutes les 5 à 7 s), maximums :

| Conteneur | Jusqu'à 2 000 utilisateurs | Jusqu'à 8 000 utilisateurs |
|---|---|---|
| Cassandra (4 cœurs) | 201 % de processeur, 1,6 Go | 299 % de processeur, 1,7 Go |
| MongoDB | 36 % de processeur, 381 Mo | 46 % de processeur, 405 Mo |
| Redis | 3 % de processeur, 13 Mo | 6 % de processeur, 23 Mo |

## Ce qu'on en retient

- **La cible est tenue avec une grande marge** : 1 000 utilisateurs, soit environ 1 850 requêtes par seconde, passent
  sans erreur, avec un p95 de 6 ms ou moins sur toutes les lectures et de 11 ms sur la réservation. Les 2 000
  utilisateurs passent aussi sans erreur, avec un p95 de 4 ms au plus sur les lectures.
- **La limite se situe entre 4 000 et 8 000 utilisateurs simulés**, soit 7 000 à 11 000 requêtes par seconde. À 4 000,
  les latences p95 sont multipliées par 4 à 5 (Q10 11 ms, Q13 58 ms) sans erreur. À 8 000, 11 % des requêtes échouent :
  le pilote Cassandra refuse de nouvelles requêtes (« 2048 requests are in-flight on a single connection »), l'API
  répond alors 503 (« Service temporarily unavailable »), et les réservations rendent « Trajet trop sollicité ».
- **Qui sature en premier n'est pas tranché.** À 8 000 utilisateurs, le processus Node du test consomme 100 à 136 % d'un
  cœur et Cassandra monte à 299 % sur 400 % : le test de charge lui-même est proche de sa limite. Un essai avec 4
  connexions par hôte dans le pilote (`pooling.coreConnectionsPerHost`) n'a pas supprimé les erreurs (4 401 au lieu de 8
  302, mais 21 % de visites en moins) : **aucun réglage n'est appliqué**, le client de `backend/config/cassandra.js`
  reste inchangé. Pour trouver la limite de Cassandra seule, lancer plusieurs processus de test en parallèle.
- **MongoDB et Redis ne sont pas le goulot** : Redis reste sous 6 % de processeur, MongoDB sous 46 %. La recherche Q11
  est servie par le cache à plus de 99 % (60 s) : MongoDB ne reçoit que 1 à 3 requêtes par seconde, médiane 2 à 3 ms.
  Voir « Limites » pour sa mesure à 8 000.
- **Aucune surréservation** : les transactions légères tiennent sous 300 demandes simultanées pour 5 places. En
  revanche, la limite de 5 essais donne un 503 à 10 à 12 % des demandeurs d'un trajet que tout le monde se dispute : à
  surveiller côté API (le client peut réessayer et obtiendra « complet »), pas un défaut de cohérence.

## Limites du test

- **Un seul processus Node** envoie les requêtes et mesure : au-delà de 4 000 utilisateurs, la machine de test compte
  dans les délais (à 8 000, la médiane de Q11 sur MongoDB monte à 4,2 s alors qu'elle est de 3 ms à 4 000 : file
  d'attente du client ou boucle d'événements saturée, **cause non établie**).
- **Sans HTTP, sans Express, sans bcrypt** : Q2 mesure la lecture Cassandra, pas la vérification du mot de passe (coût
  12, plusieurs centaines de ms de processeur par connexion, non mesuré ici), qui plafonnera la connexion bien avant la
  base.
- **Temps de réflexion de 500 ms** : un utilisateur simulé envoie environ 2 requêtes par seconde, 10 à 20 fois plus
  qu'une personne qui lit sa page (hypothèse : une requête toutes les 5 à 10 s). 1 000 utilisateurs simulés équivalent à
  l'ordre de 10 000 à 20 000 personnes ; cette équivalence est une estimation, pas une mesure.
- **Un nœud par base, sur la même machine** : pas de réplication ni de latence réseau. Avec un facteur de réplication 3,
  chaque transaction légère coûte plusieurs allers-retours de plus entre nœuds.
- **Petit volume** : 120 trajets et quelques milliers d'utilisateurs, loin du volume d'une année de production.
- **Cache Q11** : moins d'une recherche sur cent passe par MongoDB. Les critères du test (4 axes, 3 jours, 8 prix
  maximums) donnent 96 clés de cache, toutes chaudes après quelques secondes. Un trafic aux critères plus variés
  enverrait davantage de requêtes à MongoDB.
- **Q11 réécrite dans le script** : `tripSearchService` (`backend/services/tripSearch.service.js`) existe mais aucune
  route de l'API ne l'appelle encore ; la requête du script suit [requetes.md](requetes.md) (axe, jour, prix, places,
  hors trajets supprimés), sans le filtre de note ni les options. À remplacer par `tripSearchService`.
- **Courses** : le script ne mesure pas l'annulation (Q14) ni la publication de trajets (Q6) sous charge.

