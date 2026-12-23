# Frontend

Application React : interface utilisateur de la plateforme (inscription, connexion, recherche et publication de trajets, réservations, avis, suivi de véhicule simulé). Elle consomme l'API du backend et, à la publication d'un trajet, l'[API Géo](https://geo.api.gouv.fr) (coordonnées des communes de France, `src/services/cities.service.js`).

État : socle de la v0.1 (navigation, mise en page responsive, page d'accueil qui affiche l'état de l'API), écrans de la v0.2 « Comptes » (connexion, inscription, profil), puis recherche, fiche d'un trajet, publication, modification et suppression d'un trajet, mes trajets et suivi en direct (`src/App.jsx`).

## Lancer

Prérequis : Node.js à la version de [`.nvmrc`](../.nvmrc) et un fichier `.env` à la racine du dépôt, copié depuis
[`.env.example`](../.env.example).

```bash
cd frontend && npm ci
```

```bash
npm run dev
```

Le site est alors servi sur <http://localhost:5173>.

| Commande                 | Rôle                                                                              |
| ------------------------ | --------------------------------------------------------------------------------- |
| `npm run dev`            | Serveur de développement                                                          |
| `npm run build`          | Build de production dans `dist/`                                                  |
| `npm run preview`        | Sert le build, pour le vérifier                                                   |
| `npm run lint`           | ESLint, avec les règles d'accessibilité de `eslint-plugin-jsx-a11y`               |
| `npm run format:check`   | Vérifie la mise en forme (Prettier) ; `npm run format` la corrige                 |

## Configuration

| Variable       | Rôle                                      | Exemple                     |
| -------------- | ----------------------------------------- | --------------------------- |
| `VITE_API_URL` | Adresse de l'API, préfixe `/api` compris  | `http://localhost:3000/api` |
| `VITE_USE_MOCK_AUTH` | `true` : l'authentification est simulée (voir plus bas), sans API ; absente ou autre : vraie API | `true` |
| `VITE_USE_MOCK_TRIPS` | `true` : trajets et réservations simulés (voir plus bas), sans API ; absente ou autre : vraie API | `true` |

Elle est lue dans le `.env` de la racine du dépôt, partagé avec le backend. Seules les variables préfixées `VITE_`
arrivent dans le bundle, qui est public : ne jamais y mettre de secret.

## État de l'API sur la page d'accueil

La page d'accueil appelle `GET /health` (soit `GET /api/health` : `VITE_API_URL` porte le préfixe) et affiche le
résultat dans le bloc « État du service ».

| Réponse de l'API                          | Ce que la page affiche                                             |
| ----------------------------------------- | ------------------------------------------------------------------ |
| Pas de réponse, délai dépassé (8 s)       | API indisponible, avec un message qui dit quoi faire               |
| Code d'erreur                             | API indisponible, avec le code reçu                                |
| 200                                       | API disponible, puis l'état de chaque base si la réponse le donne  |

La réponse est décrite dans le contrat [../docs/api/api-rest.md](../docs/api/api-rest.md) :

```json
{ "status": "ok", "services": { "cassandra": "up", "redis": "up", "mongodb": "down" } }
```

Une base est affichée « Disponible » si sa valeur est `"up"`, « Indisponible » sinon. Avec une autre forme de réponse, la
page affiche seulement que l'API est disponible. Ce format n'est connu que de `src/services/health.service.js`.

L'API doit aussi autoriser l'origine du front (CORS) : `http://localhost:5173` en développement.

## Comptes : connexion, inscription, profil

Écrans `/connexion`, `/inscription` et `/profil` (maquettes 07, 07b, 08). `/profil` est protégé : sans session, la
personne est renvoyée vers `/connexion`, puis revient sur la page demandée après sa connexion. La déconnexion est le bouton
« Se déconnecter » du profil. Le rôle n'est utilisé que pour l'affichage : l'API fait la vraie vérification.

Le jeton d'accès vit **en mémoire** (`AuthProvider`), jamais dans `localStorage` : recharger la page termine la session,
tant que le front n'appelle pas le renouvellement du jeton (`POST /auth/refresh`, livré par l'API, voir
[../docs/securite/jwt.md](../docs/securite/jwt.md)).

Le front lit et envoie les formes du contrat [../docs/api/api-rest.md](../docs/api/api-rest.md), connues du seul
`src/services/auth.service.js` :

| Route                | Envoyé                                                       | Lu                                           |
| -------------------- | ------------------------------------------------------------ | -------------------------------------------- |
| `POST /auth/login`   | `{ email, password }`                                        | `{ accessToken }`                            |
| `POST /auth/register`| `{ firstName, lastName, email, password, role }`             | rien : la personne est ensuite connectée     |
| `GET /auth/me`       | en-tête `Authorization: Bearer <accessToken>`                | `{ id, firstName, lastName, email, role }`   |
| `POST /auth/logout`  | en-tête `Authorization: Bearer <accessToken>`, réponse 204   | rien                                         |

`role` vaut `passager` ou `conducteur` à l'inscription (jamais `admin`). Les appels de connexion et de déconnexion sont
envoyés avec `credentials: "include"` pour le cookie de refresh ([../docs/securite/jwt.md](../docs/securite/jwt.md)) : l'API
doit donc autoriser l'origine du front avec les identifiants (CORS).

**Authentification simulée** : avec `VITE_USE_MOCK_AUTH=true` (à passer à `true` dans le `.env` de la racine, puis relancer
`npm run dev`), `src/services/auth.mock.js` répond à la place de l'API, avec les mêmes formes et les mêmes erreurs. Comptes de
démonstration : `camille.martin@exemple.fr` (passagère) et `thomas.renard@exemple.fr` (conducteur), mot de passe
`motdepasse` ; les comptes créés par l'inscription n'existent qu'en mémoire.
Il n'est actif qu'avec `npm run dev` : un build de production ne l'embarque jamais, même avec la variable à `true`.

**Trajets simulés (v0.3)** : avec `VITE_USE_MOCK_TRIPS=true`, `src/services/trips.mock.js` remplace les routes `/trips` et
`/bookings`. L'API en livre la plupart ; le front appelle aussi `GET /trips/:id/bookings`, qu'elle n'a pas encore. Il répond avec les corps et les erreurs du contrat
([docs/api/api-rest.md](../docs/api/api-rest.md)), lus par le même code que les réponses de l'API. Il contient des trajets
Limoges → Bordeaux pour le lendemain, datés par rapport au jour du lancement. Les réservations restent en mémoire : un
rechargement de la page les efface, et déconnecte aussi (le jeton n'existe qu'en mémoire). À utiliser avec
`VITE_USE_MOCK_AUTH=true`. Les écarts du contrat encore à régler avec le pôle API sont listés en tête de
`src/services/trips.service.js`.

**Modifier ou supprimer un trajet** : le conducteur le fait depuis l'onglet « Publiés » de « Mes trajets » ou depuis la fiche
du trajet, tant que le trajet est `planned` et que son heure de départ n'est pas passée (`canBeChanged`,
`src/tripStatus.js`). L'écran `/trajets/:tripId/modifier` reprend le formulaire de publication (`src/pages/TripForm.jsx`) et
n'envoie à `PUT /trips/:id` que les champs changés. Les villes n'y sont pas modifiables : un autre itinéraire est un autre
trajet. La suppression (`DELETE /trips/:id`) demande une confirmation, qui donne le nombre de places déjà réservées.

**Avis et suivi simulés (v0.4)** : la même variable fait aussi répondre `src/services/reviews.mock.js` (avis et note
moyenne) et `src/services/positions.mock.js` (position, historique et flux en direct). Le compte de Camille a un trajet
Limoges → Bordeaux en cours, parti 55 minutes avant le lancement, qui avance vite pour la démonstration (arrivée en
4 minutes environ), et des trajets passés à évaluer. Le flux simulé se ferme après 15 positions pour montrer la
reconnexion. Thomas peut évaluer ses passagers sur la fiche d'un trajet terminé. Les écarts du contrat sont listés en tête
de `reviews.service.js` et de `positions.service.js`.

## Structure

```
frontend/src/
├── main.jsx          Point d'entrée : polices, styles globaux, routeur
├── App.jsx           Les routes, rangées par mise en page
├── routes.js         Chemins des écrans (en français : on les lit dans la barre d'adresse)
├── config.js         Nom affiché de l'application (APP_NAME)
├── tripStatus.js     Où en est un trajet (à venir, en route, terminé), pour les écrans
├── pages/            Un écran par fichier (accueil, recherche, fiche et suivi d'un trajet, mes trajets, profil…)
├── components/       Composants réutilisables (Navbar, PageTitle, TextField, RatingSummary, ReviewForm, TripMap…)
├── layouts/          Mises en page : PublicLayout (lien d'évitement, navigation, pied de page), AuthLayout (connexion, inscription)
├── services/         Seul endroit qui parle HTTP : apiClient.js, sse.js (flux), puis un fichier par domaine (auth, trips, reviews, positions)
├── hooks/            Hooks personnalisés (useAuth, useApiData, useFormSubmit, useReviews, useTripTracking…)
├── contexts/         Contexte d'authentification (AuthContext, AuthProvider : utilisateur, jeton en mémoire)
└── assets/           Logo, icônes, illustrations ; styles/tokens.css (couleurs, espacements) et styles/global.css
```

Chaque composant a son style à côté de lui, en module CSS (`Navbar.module.css`). Les couleurs ne s'écrivent que dans
`assets/styles/tokens.css`, qui liste les contrastes vérifiés : vérifier toute nouvelle paire avant de l'utiliser.

## Ajouter un écran

1. Son chemin dans `src/routes.js`.
2. Sa page dans `src/pages/`, qui commence par `<PageTitle title="…" />` : ce titre nomme l'onglet du navigateur et
   reçoit le focus après une navigation (`useFocusOnNavigation`, appelé par la mise en page).
3. Sa `<Route>` dans `src/App.jsx`, sous la bonne mise en page.
4. Son lien dans `src/components/Navbar.jsx`, s'il fait partie de la navigation.

Pour un appel à l'API :

1. Une fonction dans `src/services/<domaine>.service.js`, qui passe par `request()` de `apiClient.js` (adresse, délai
   de 8 s, et plus tard le jeton). C'est le seul fichier qui connaît la forme de la réponse.
2. Un hook dans `src/hooks/` qui expose les trois états (chargement, erreur, succès), sur le modèle de `useHealth`.
3. Les erreurs arrivent en `ApiError`, avec un `code` (`API_URL_MISSING`, `NETWORK_ERROR`, `TIMEOUT`, `HTTP_ERROR`, `INVALID_RESPONSE`,
   `REGISTERED_LOGIN_FAILED` ou celui envoyé par
   l'API) : c'est l'écran qui choisit le message en français à partir de ce code.

## Règles

- Le JWT est transmis dans l'en-tête `Authorization: Bearer` par la couche `services/`.
- Routes protégées selon le rôle (voir [../docs/securite/jwt.md](../docs/securite/jwt.md)).
- Le suivi en direct lit le flux SSE `GET /trips/:id/positions/stream` avec `fetch` : `EventSource` ne peut pas
  envoyer l'en-tête `Authorization`. La route de l'API passe par `authenticate` comme les autres (voir
  [api-rest.md](../docs/api/api-rest.md) et [jwt.md](../docs/securite/jwt.md#flux-en-direct-sse)). Le flux est découpé par `services/sse.js` ; en cas de
  coupure, le front se reconnecte après le délai `retry` du serveur (1 s au moins, doublé à chaque échec de suite
  jusqu'à 60 s) et relit la position courante.
- Avant le départ (trajet `planned`, aucune position), le front n'ouvre pas le flux (l'API limite à 5 flux ouverts par
  personne) : il lit `GET /trips/:id/positions/current` toutes les 10 s, une requête à la fois, et pas quand l'onglet est
  caché (appel immédiat au retour). À la première position, la page passe à « En route » et ouvre le flux. Pas
  de position (404 `POSITION_NOT_FOUND`) est le cas normal, sans erreur. 401, 403 et 404 du trajet arrêtent
  l'interrogation ; les autres erreurs (429, 503, réseau) la relancent à 10 s.
- Limite connue : l'API ferme le flux à l'expiration du jeton (15 minutes), et le front ne le renouvelle pas encore.
  La reconnexion reçoit alors 401 et déconnecte la personne en plein suivi.
- Tant que l'API ne passe pas un trajet à `in_progress` ni à `done`, le suivi déduit le statut d'un trajet `planned`
  de ses positions (`withInferredStatus`, `src/tripStatus.js`) : « en route » s'il a une position courante (moins de 10 min, l'API l'efface
  ensuite) ou des positions reçues en direct ; « terminé » (rejeu, pas de flux) s'il n'a que l'historique, qui ne donne pas
  `progress` ; inchangé s'il n'a aucune position. `in_progress`, `done` et `cancelled` ne changent pas.
- Limites connues de cette déduction, qui ne vaut que pour le suivi :
  - une fois l'heure de départ passée, `isOver` range le trajet dans « Passés » de « Mes trajets » (« Terminé », « Revoir
    le parcours ») alors que le suivi dit « En route » ;
  - la notation n'est proposée que pour un trajet `done`, et rien ne passe un trajet à `done` non plus ;
  - « terminé » pour un trajet `planned` qui n'a que l'historique est déduit de l'absence de position récente (10 min), pas
    confirmé : un trajet arrêté en cours de route apparaît donc « Terminé » à 100 %. C'est un argument de plus pour que l'API
    passe le trajet à `done`.
- À décider avec le pôle API : qui fait passer un trajet de `planned` à `in_progress` **et** de `in_progress` à `done`.
  `PUT /trips/:id` accepte `status`, mais le site ne l'envoie pas, et aucun passage n'est automatique
  ([api-rest.md](../docs/api/api-rest.md)).
- Aucun texte venu de l'API n'est passé en chaîne à Leaflet (`bindTooltip`, `bindPopup`, `L.divIcon` l'écrivent avec
  `innerHTML`) : on lui donne un nœud dont le texte est posé par `textContent`.
- La carte du suivi utilise [Leaflet](https://leafletjs.com) (seule dépendance ajoutée en v0.4 : légère, sans clé d'API,
  zoom par boutons et déplacement au clavier) avec les fonds d'[OpenStreetMap](https://www.openstreetmap.org). Leur
  [règle d'usage](https://operations.osmfoundation.org/policies/tiles/) admet un usage léger comme celui du projet et
  demande le crédit affiché sur la carte ; pour un vrai trafic, prendre un fournisseur de fonds de carte. Leaflet n'est
  chargé qu'avec la page de suivi (`TripMap` est importé par `lazy`).
- Responsables : pôle React ([équipe](../README.md#équipe-et-rôles)).
