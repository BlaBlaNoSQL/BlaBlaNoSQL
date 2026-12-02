# Frontend

Application React : interface utilisateur de la plateforme (inscription, connexion, recherche et publication de trajets, réservations, avis, suivi de véhicule simulé). Elle consomme uniquement l'API du backend.

État : socle de la v0.1 (navigation, mise en page responsive, page d'accueil qui affiche l'état de l'API).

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

**À confirmer par le pôle API** : la route n'est pas encore décrite dans le contrat
[../docs/api/api-rest.md](../docs/api/api-rest.md). Le front lit pour l'instant la forme suivante, qui est une proposition :

```json
{ "status": "ok", "services": { "cassandra": "up", "redis": "up", "mongodb": "down" } }
```

Une base est affichée « Disponible » si sa valeur est `"up"`, « Indisponible » sinon. Avec une autre forme de réponse, la
page affiche seulement que l'API est disponible. Ce format n'est connu que de `src/services/health.service.js`.

L'API doit aussi autoriser l'origine du front (CORS) : `http://localhost:5173` en développement.

## Structure

```
frontend/src/
├── main.jsx          Point d'entrée : polices, styles globaux, routeur
├── App.jsx           Les routes, rangées par mise en page
├── routes.js         Chemins des écrans (en français : on les lit dans la barre d'adresse)
├── config.js         Nom affiché de l'application (APP_NAME)
├── pages/            Un écran par fichier (HomePage)
├── components/       Composants réutilisables (Navbar, Footer, PageTitle, ApiStatus…)
├── layouts/          Mises en page : PublicLayout (lien d'évitement, navigation, pied de page) ; connectée à venir
├── services/         Seul endroit qui parle HTTP : apiClient.js, puis un fichier par domaine (health.service.js)
├── hooks/            Hooks personnalisés (useHealth, useFocusOnNavigation)
├── contexts/         À venir : contexte d'authentification (jeton, rôle)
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
3. Les erreurs arrivent en `ApiError`, avec un `code` (`NETWORK_ERROR`, `TIMEOUT`, `HTTP_ERROR` ou celui envoyé par
   l'API) : c'est l'écran qui choisit le message en français à partir de ce code.

## Règles

- Le JWT est transmis dans l'en-tête `Authorization: Bearer` par la couche `services/`.
- Routes protégées selon le rôle (voir [../docs/securite/jwt.md](../docs/securite/jwt.md)).
- Le suivi de position interroge l'API à intervalle régulier (ou WebSocket, à décider).
- Responsables : Développeur React 1 et 2.
