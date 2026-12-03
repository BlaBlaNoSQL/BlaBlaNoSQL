# JWT et sécurité

Responsable : Responsable sécurité JWT. Barème : 2 points.

Les chemins de routes sont ceux de `docs/api/api-rest.md` (préfixe `/api` omis). Les choix de ce document ont été validés le 2 décembre.

## Rôles

Un seul rôle par utilisateur (champ `role`). Le conducteur a les droits du passager, plus les siens. L'admin est séparé : il modère.

| Rôle         | Droits                                                                               |
| ------------ | ------------------------------------------------------------------------------------ |
| `passager`   | Rechercher, réserver, annuler ses réservations, noter, suivre un trajet réservé      |
| `conducteur` | Droits du passager + publier, modifier, supprimer ses trajets, envoyer ses positions |
| `admin`      | Modération : supprimer trajets, avis, comptes                                        |

Le rôle est choisi à l'inscription entre `passager` et `conducteur`, jamais `admin` (compte créé par les scripts de démo). Il n'est jamais lu ailleurs que dans le jeton signé. Pas de changement de rôle en v0.x. Si on l'ajoute (voir `docs/bases/cassandra.md`), le rôle du jeton déjà émis reste l'ancien jusqu'à son expiration (15 minutes au plus) ; pour un effet immédiat, l'ancien jeton est révoqué et l'utilisateur se reconnecte.

## Jeton

- Algorithme : `HS256` imposé à la vérification, secret dans `JWT_SECRET` (jamais commité, au moins 32 caractères).
- Claims : `sub` (user_id), `role`, `jti`, `iat`, `exp`. Pas d'e-mail ni de donnée personnelle : le jeton est signé, pas chiffré.
- Access token : 15 minutes (`JWT_EXPIRES_IN`), envoyé dans `Authorization: Bearer <token>`.
- Refresh token : 7 jours (choix validé). Clé Redis `jwt:refresh:<jti>`, avec une seule valeur : `user_id`, `role` et date d'émission (`issued_at`). Le refresh compare `issued_at` à `jwt:revoked-before` et reprend le `role` de cette valeur pour le nouvel access token (pas de changement de rôle en v0.x). Rotation à chaque usage : l'ancien est supprimé (`GETDEL`), un nouveau est créé, et l'ancien `jti` est conservé dans `jwt:refresh-used:<jti>` (valeur : `user_id` et date d'usage `used_at`) jusqu'à son expiration. Un `jti` de `jwt:refresh-used:*` qui revient plus de 10 secondes après `used_at` est un vol : on révoque tous les jetons de l'utilisateur (voir Révocation). Dans les 10 secondes (deux onglets qui envoient le même cookie en même temps), la requête est refusée en 401 sans révocation : le front rappelle `/auth/refresh` avec le nouveau cookie, déjà posé par la première réponse. Un `jti` absent des deux clés est inconnu ou expiré : 401, sans révocation. Perdre Redis déconnecte tout le monde, ce qui est accepté.
- Stockage côté React : access token en mémoire, refresh token en cookie `httpOnly`, `Secure`, `SameSite=Strict`, limité au chemin `/api/auth` (et non `/api/auth/refresh`, sinon le navigateur n'enverrait pas le cookie à `/api/auth/logout`). Jamais de `localStorage` (XSS). Le front et l'API étant sur deux origines, il faut `credentials: "include"` côté front et `credentials: true` avec une origine explicite côté CORS, sinon le cookie n'est jamais envoyé.
- Contrainte de déploiement : `SameSite=Strict` n'envoie le cookie qu'entre pages du même site. Le front et l'API doivent donc être sous le même domaine (par exemple `app.exemple.fr` et `api.exemple.fr`), ou l'API derrière le même domaine via un proxy. Sur deux domaines différents, le cookie de refresh n'est jamais envoyé. En local, `localhost:5173` et `localhost:3000` comptent comme le même site : le problème n'apparaîtrait qu'au déploiement.

## Révocation

- Déconnexion (`POST /auth/logout`, 204) : le navigateur envoie le cookie de refresh (chemin `/api/auth`). Le serveur écrit `jwt:revoked:<jti>` pour l'access token, jusqu'à son expiration, supprime `jwt:refresh:<jti>` du refresh lu dans le cookie, et efface le cookie (`Max-Age=0`, même chemin).
- Révocation de tous les jetons d'un utilisateur (refresh réutilisé, compte supprimé ou banni) : écriture de `jwt:revoked-before:<user_id>` (date de la révocation, durée de vie 7 jours, celle du refresh). Les clés sont rangées par `jti` : sans cette clé par utilisateur, on ne saurait pas retrouver les jetons à révoquer.
- `authenticate` vérifie à chaque requête protégée `jwt:revoked:<jti>` et `jwt:revoked-before:<user_id>` (`iat` antérieur à la date : 401), avec un délai court (environ 500 ms). Le refresh vérifie aussi `jwt:revoked-before` : la valeur de `jwt:refresh:<jti>` contient `issued_at`.
- Un compte supprimé ou banni perd donc son accès à la requête suivante, sans attendre les 15 minutes du jeton. Pour qu'il ne puisse pas se reconnecter, le compte porte un statut (`status` : `active` ou `banned`), lu à la connexion après la vérification du mot de passe : `banned` donne 403. Ce champ n'existe pas encore dans `docs/bases/cassandra.md` : c'est un prérequis (voir Dépendances).
- Redis ne répond pas : les routes derrière `authenticate`, la connexion, le refresh et la déconnexion répondent 503, jamais acceptées par défaut. Les routes publiques sans `authenticate` (`GET /health`, recherche, détail d'un trajet, `nearby`, avis publics) ne lisent pas ces clés et peuvent continuer de répondre. Le mode dégradé de `docs/bases/seconde-base.md` ne peut donc concerner que ces routes publiques : la vérification du jeton ne se dégrade jamais.
- Redis doit être en `noeviction` : s'il est plein, les écritures échouent au lieu d'effacer des clés de sécurité. C'est un prérequis, pas un fait : `docker-compose.yml` et `docs/bases/redis.md` utilisent aujourd'hui `volatile-lru` sur `develop`, et le changement est dans la PR #48, pas encore fusionnée (voir Dépendances). Tant qu'il n'est pas fusionné, une révocation peut être évincée et le jeton redevenir valide. Les clés `jwt:revoked:*`, `jwt:revoked-before:*`, `jwt:refresh:*` et `jwt:refresh-used:*` ne se reconstruisent pas depuis Cassandra.

## Mots de passe et connexion

- Hachage `bcrypt` (coût 12), stocké dans `password_hash`. Jamais en clair, jamais renvoyé par l'API, jamais dans les logs. `bcrypt` ne lit que les 72 premiers octets : la validation impose un mot de passe de 72 octets au plus (en UTF-8).
- Un e-mail inconnu et un mauvais mot de passe renvoient le même 401, avec le même message.
- Tentatives limitées par IP (`login:attempts:<ip>`) et par e-mail (`login:attempts:email:<email_hmac>`, comme dans la PR #48). `<email_hmac>` est le HMAC-SHA256 de l'e-mail normalisé (minuscules, espaces retirés) avec un secret serveur : jamais d'e-mail en clair dans une clé. Les deux compteurs sont incrémentés **avant** la lecture du compte, que l'e-mail existe ou non : sinon un e-mail inscrit recevrait 429 et un e-mail inconnu 401, ce qui révélerait les comptes existants.
- Seuil : 10 connexions ratées en 15 minutes (fenêtre de `docs/bases/redis.md`), pour l'IP comme pour l'e-mail : 429 ensuite. Seul le compteur par e-mail est remis à zéro après une connexion réussie. Le compteur par IP ne l'est pas : sinon un attaquant qui possède un compte pourrait contourner la limite. Express est configuré avec `trust proxy` pour que `req.ip` soit l'adresse du client.
- Si Redis ne répond pas, la connexion est refusée : sans compteur, on ne laisse pas la porte ouverte au brute-force.

## Middlewares

- `authenticate` : vérifie la signature, l'expiration et la révocation, place `req.user` (`sub`, `role`, `jti`). 401 sinon, 503 si Redis ne répond pas.
- `authorize(...roles)` : vérifie le rôle en tenant compte de la hiérarchie (le conducteur passe là où le passager passe). 403 sinon.
- `isOwner` : le rôle ne suffit pas pour agir sur un trajet précis. Il vérifie que la ressource appartient à l'utilisateur (`trip.driver_id === sub`, propriétaire de la réservation). 403 sinon, 404 si elle n'existe pas.

## Droits de chaque route

| Route                                                      | Accès                | Règle supplémentaire                                                                                               |
| ---------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET /health`                                              | Public               | État des bases seulement, sans hôte ni identifiant                                                                 |
| `POST /auth/register`                                      | Public               | Champs en liste blanche, rôle `passager` ou `conducteur`                                                           |
| `POST /auth/login`                                         | Public               | Compteurs par IP et par e-mail haché (HMAC), incrémentés avant la lecture du compte                                |
| `POST /auth/refresh`                                       | Cookie refresh       | Rotation, réutilisation détectée par `jwt:refresh-used`                                                            |
| `POST /auth/logout` | Connecté | Révocation du `jti`, suppression du refresh, cookie effacé (204) |
| `GET /auth/me`                                             | Connecté             |                                                                                                                    |
| `GET /trips/search`, `GET /trips/:id`, `GET /trips/nearby` | Public               | Pagination ; `nearby` ne montre que les points de départ des trajets                                               |
| `POST /trips`                                              | conducteur           |                                                                                                                    |
| `PUT /trips/:id`                                           | conducteur           | `isOwner`                                                                                                          |
| `DELETE /trips/:id`                                        | conducteur, admin    | `isOwner` (sauf admin)                                                                                             |
| `GET /users/me/trips`                                      | conducteur           |                                                                                                                    |
| `POST /trips/:id/bookings`                                 | passager, conducteur | Pas son propre trajet ; places restantes                                                                           |
| `DELETE /bookings/:id`                                     | Connecté             | `isOwner`                                                                                                          |
| `GET /users/me/bookings`                                   | Connecté             |                                                                                                                    |
| `GET /trips/:id/bookings`                                  | conducteur           | `isOwner` du trajet ; renvoie nom et places réservées, pas l'e-mail. Pas d'accès admin (conforme au contrat d'API) |
| `POST /trips/:id/reviews`                                  | Connecté             | Participant au trajet, une seule fois, jamais sur soi-même                                                         |
| `GET /users/:id/reviews`, `GET /users/:id/rating`          | Public               |                                                                                                                    |
| `POST /trips/:id/positions`                                | conducteur           | `isOwner` du trajet                                                                                                |
| Position actuelle, historique, progression d'un trajet     | Connecté             | Participants du trajet seulement (conducteur et passagers confirmés)                                               |
| `GET /trips/live`                                          | admin                | Sinon : positions arrondies (environ 1 km), sans identifiant de trajet ni de conducteur                            |
| `GET /stats/routes`                                        | Connecté             | Agrégats, aucune donnée personnelle                                                                                |

## Identité du simulateur

_Décision :_ il n'y a pas de rôle « simulateur ». Le simulateur est une fonction du serveur lancée par le conducteur du trajet (jeton vérifié au lancement), sans compte de service privilégié. S'il tourne comme script externe, il utilise un compte conducteur de démo et passe par `POST /trips/:id/positions` avec son jeton, `isOwner` s'applique comme pour tout conducteur. Son access token expire après 15 minutes : le script se reconnecte (`POST /auth/login`) avec le compte de démo, sans refresh token.

## Codes d'erreur

Format commun du contrat d'API : `{ "error": { "code": "...", "message": "..." } }`, avec un `code` en majuscules (par exemple `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `TOO_MANY_REQUESTS`, `SERVICE_UNAVAILABLE`). Les middlewares lèvent une erreur typée, seul `errorHandler` répond.

| Code | Cas                                                                |
| ---- | ------------------------------------------------------------------ |
| 400  | Données invalides                                                  |
| 401  | Jeton absent, expiré, modifié ou révoqué ; mauvais identifiants    |
| 403  | Mauvais rôle, ressource d'un autre                                 |
| 404  | Ressource inexistante                                              |
| 409  | Double réservation, plus de places                                 |
| 429  | Trop de tentatives                                                 |
| 503  | Redis ne répond pas (révocation ou compteur impossible à vérifier) |

## Règles de sécurité

- Validation des entrées sur toutes les routes (types, longueurs) ; les champs inconnus sont retirés.
- CORS limité à l'origine du front, `helmet`, limite de taille du corps des requêtes.
- Pas de secret ni de donnée sensible dans les logs ; messages d'erreur génériques côté client.
- Requêtes CQL préparées (pas de concaténation) ; pas d'objet de la requête passé tel quel comme filtre MongoDB.
- Référentiels : OWASP API Security Top 10 (2023), complété par le Top 10 web (2021) pour la cryptographie (A02) et l'injection (A03).

## À tester

- Accès sans jeton, avec jeton expiré, falsifié, avec `alg: none` : 401.
- Jeton révoqué (après déconnexion) : 401.
- Passager sur une route conducteur : 403.
- Modification, suppression ou envoi de positions sur le trajet d'un autre conducteur : 403.
- Lecture des passagers d'un trajet par un autre utilisateur : 403.
- Refresh token réutilisé (présent dans `jwt:refresh-used`) : `jwt:revoked-before` posé, access et refresh de l'utilisateur refusés (401).
- Refresh token inconnu ou expiré : 401, sans révocation.
- Compte supprimé ou banni : accès refusé à la requête suivante.
- 10 connexions ratées en 15 minutes : 429, avec le même résultat pour un e-mail inscrit et un e-mail inconnu.
- Mot de passe de plus de 72 octets : 400.
- Déconnexion : le cookie arrive bien sur `/api/auth/logout`, `jwt:refresh:<jti>` est supprimé et le cookie effacé ; le refresh volé avant la déconnexion est refusé.
- Deux refresh simultanés avec le même cookie (moins de 10 secondes) : le second reçoit 401, sans révocation des jetons.
- Refresh déjà utilisé qui revient plus de 10 secondes après : tous les jetons de l'utilisateur sont révoqués.
- Compte banni avec le bon mot de passe : 403 à la connexion.
- Connexion réussie : le compteur par IP n'est pas remis à zéro.
- Redis arrêté : 503 sur une route protégée et sur la connexion.

## Dépendances vers les autres docs

Points où ce document s'appuie sur des décisions à reporter dans d'autres fichiers (à traiter par leurs responsables) :

| Fichier                                                            | À faire                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/api/api-rest.md`                                             | `POST /auth/refresh`, `POST /auth/logout`, codes 429 et 503 et retrait du « simulateur » : faits dans la PR #52. Accès de `GET /trips/live` (admin) et `GET /stats/routes` (connecté) : ajoutés dans la PR #53, comme dans le tableau des droits. Reste à retirer le bloc « À préciser » (réponse 204 de la déconnexion, simulateur qui se reconnecte avec le compte de démo) et à mettre « passager, conducteur » pour les réservations |
| `backend/utils/AppError.js`, `backend/middlewares/errorHandler.js` | Ajouter le code `SERVICE_UNAVAILABLE` (503) ; garder une seule version de ces deux fichiers entre les PR #44 et #49                                                                                                                          |
| `backend/app.js` (CORS) et `frontend/src/services/apiClient.js`    | `credentials: true` côté CORS avec origine explicite ; `credentials: "include"` côté front                                                                                                                                                   |
| `docs/bases/redis.md`, `docker-compose.yml` | Passer à `noeviction` (prérequis, PR #48). Ajouter `login:attempts:email:<email_hmac>` (à la place de `login:attempts:user:<user_id>`), `jwt:revoked-before:<user_id>` et `jwt:refresh-used:<jti>`, avec leurs durées de vie                                                            |
| `docs/bases/cassandra.md` | Préciser qu'un changement de rôle n'est pas prévu en v0.x ; ajouter le statut du compte (`status` : `active` ou `banned`) dans `users` |
| `decisions.md` | Ajouter les décisions du 2 décembre : refresh de 7 jours avec rotation, cookie `httpOnly`, `GET /trips/live` en admin, `GET /stats/routes` en connecté |
| PR #48 | Mêmes accès pour `live` et `stats` s'ils y sont écrits ; le réglage `noeviction` doit y être fusionné avant que ce document le présente comme appliqué |

## Limites connues

- Pas de double authentification (2FA).
- Un attaquant qui change d'IP contourne le compteur par IP ; le compteur par e-mail limite ce contournement mais permet de bloquer temporairement la connexion à l'adresse d'un autre.
- Révocation dépendante de Redis : si Redis est vidé, les jetons révoqués redeviennent valides jusqu'à leur expiration (15 minutes pour un access token).
