---
name: react-front-responsive
description: Créer ou modifier un écran, une page ou un composant React de BlaBlaNoSQL fidèle à la maquette Figma, responsive de 320 px au grand écran et accessible (WCAG 2.2 AA), en factorisant les éléments répétés et en faisant trancher les choix par l'humain. À utiliser pour tout travail dans frontend/ qui touche l'interface, ou quand l'utilisateur tape /react-front-responsive.
---

# Front React responsive, fidèle à la maquette

Ce skill complète les règles du front, qui restent prioritaires en cas de doute : [frontend/AGENTS.md](../../../frontend/AGENTS.md)
et [docs/front/accessibilite.md](../../../docs/front/accessibilite.md). Il ne les répète pas : il dit **comment** travailler
un écran du début à la fin.

## Maquette de référence

Figma (source de vérité visuelle) : https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=84-1201&m=dev

- fileKey : `QYZ8qy6UkDrBvmSpte62AT` · node de départ : `84:1201`
- Autre écran : demande le lien ou le node Figma, ou cherche-le dans la même maquette.
- **Sans accès à Figma** (serveur MCP Figma non connecté, ou compte sans accès au fichier) : dis-le à ton humain et
  demande-lui une capture de l'écran et les valeurs utiles (couleurs, tailles). Ne devine jamais la maquette.

## 1. Avant de coder

1. **Maquette** : `get_design_context` sur le node (structure, styles, assets), `get_screenshot` (rendu attendu),
   `get_variable_defs` (couleurs, typo, espacements, rayons).
2. **Code existant** : regarde `frontend/src/` (composants, variables CSS, conventions) et reste cohérent. Avant de créer un
   composant, vérifie qu'il n'existe pas déjà.
3. **Contrat d'API** : les données viennent de [docs/api/api-rest.md](../../../docs/api/api-rest.md). Une route ou un champ
   absent : on le demande au pôle API, on n'invente pas de réponse.
4. **Coordination** : avant de modifier un fichier partagé (composant de `components/`, layout, routes, variables CSS),
   réserve-le avec le skill `saga-projet`.

## 2. Faire trancher l'humain

Ne devine jamais un choix qui change le rendu, l'architecture ou le comportement. Pose la question avec `AskUserQuestion`
(2 à 4 options, la recommandée en premier avec « (Recommandé) »), en regroupant les questions dans un seul appel.

**Choix communs du front** : lis le tableau ci-dessous. Tant qu'une ligne dit « à décider », pose la question à ton humain
avant de coder ce qui en dépend, avec la recommandation du tableau en premier. Une fois tranchée, propose-lui de remplir la
ligne dans ce fichier, par une PR validée par le responsable du pôle React : la question ne sera plus reposée.

| Choix                                   | Valeur                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------ |
| Façon d'écrire le CSS                   | À décider. Recommandé : CSS Modules (inclus dans Vite, aucune dépendance)            |
| Points de rupture                       | Proposés : `sm 640`, `md 768`, `lg 1024`, `xl 1280`, définis une seule fois en variables |
| Thème sombre                            | À décider                                                                            |
| Icônes                                  | À décider                                                                            |
| Routeur, gestion des formulaires        | À décider                                                                            |
| Storybook                               | À décider : pas encore installé                                                      |
| Tests front (Testing Library)           | À décider : pas exigés par le projet, mais permis                                    |
| Figma Code Connect                      | À décider : dépend de l'offre Figma du fichier                                       |

Toute nouvelle dépendance se justifie dans la PR.

**Décisions d'écran**, à poser quand elles se présentent :

- comportement en téléphone ou tablette si la maquette ne le dessine pas (empilement, menu, tableau → cartes…) ;
- écart entre la maquette et le code existant : suivre la maquette ou garder l'existant ;
- comportement non dessiné : chargement, liste vide, erreur, survol, focus, animation, validation de formulaire ;
- découpage en composants quand la règle du §4 le demande.

Si la demande est claire et sans ambiguïté, n'invente pas de questions : avance.

## 3. Implémenter

**Responsive, sur tous les écrans**, de 320 px au grand écran, sans défilement horizontal.

- Mobile d'abord : styles de base pour le téléphone, puis `min-width` pour élargir.
- Mises en page fluides : Flexbox, Grid (`auto-fit`, `minmax`), `clamp()` pour la typo et les espacements, `rem` plutôt
  que `px`, `max-width` + `width: 100%`, `aspect-ratio` pour les médias. Pas de largeur ni de hauteur fixes pour un
  conteneur.
- Images : `max-width: 100%`, `object-fit`, dimensions explicites, `loading="lazy"` hors du premier écran.
- `100dvh` plutôt que `100vh` pour un plein écran ; marges `env(safe-area-inset-*)` sur téléphone.
- Navigation, tableaux, fenêtres modales et formulaires ont un comportement téléphone explicite (tranché au §2).

**Accessibilité** : tout [docs/front/accessibilite.md](../../../docs/front/accessibilite.md) s'applique. Les points qu'on
oublie le plus sur un nouvel écran : jamais d'information par la couleur seule, focus visible, `<button>` et `<a href>`
natifs, `<label>` visible sur chaque champ, cibles tactiles de 44 px pour les actions principales, `prefers-reduced-motion`.

**États** : tout écran qui charge des données gère le chargement (squelette aux dimensions du contenu, pour éviter le
saut de mise en page), la liste vide et l'erreur avec une action pour réessayer. Si la maquette ne les montre pas,
propose un rendu cohérent et fais-le valider.

**Couleurs et tailles** : toujours des variables CSS, définies une seule fois à partir des valeurs Figma, jamais en dur
dans un composant. Structure-les pour qu'un thème sombre reste possible, même s'il n'est pas décidé.

**Données** : un composant ne fait jamais de requête lui-même. Il passe par un hook (`src/hooks/`) qui appelle
`src/services/`. URL de l'API : `import.meta.env.VITE_API_URL`. Une donnée factice, en attendant une route, ne vit que dans
`src/services/`, marquée comme telle, jamais dans un composant.

**Texte** : tout ce que l'utilisateur lit est en français, écrit directement dans le JSX (le projet n'a pas
d'internationalisation). Le code reste en anglais.

**Performance**, sans en faire trop : découpage par route (`React.lazy` + `Suspense`) pour les pages lourdes, mémoïsation
seulement si un problème est mesuré.

## 4. Factoriser en composants

Découpe en composant dès qu'un élément :

- apparaît 2 fois ou plus avec la même structure (carte de trajet, bouton, champ, badge, élément de liste…) ;
- dépasse une centaine de lignes de JSX, ou mélange plusieurs responsabilités ;
- a ses propres états ou variantes (taille, couleur, désactivé, chargement).

À 3 occurrences ou plus, factorise sans demander. À 2, ou si l'emplacement du composant se discute, demande.

Conventions du projet :

- Un composant = un fichier **`PascalCase.jsx`** (le projet est en JavaScript, pas en TypeScript), avec ses styles à côté.
- Props documentées en JSDoc (type, rôle, valeur par défaut) ; variantes par props (`variant`, `size`) plutôt que
  duplication.
- Composant réutilisable dans `src/components/`, composant propre à un écran à côté de sa page.
- Chaque composant gère son propre responsive : il reste lisible sur téléphone quel que soit son parent.

Selon les choix communs du §2 :

- **Storybook installé dans `frontend/`** : chaque composant réutilisable a sa story, qui couvre ses variantes et ses états.
- **Testing Library installé** : chaque composant réutilisable a son test (rendu, interactions principales, accessibilité
  de base).
- **Ni l'un ni l'autre** : propose de les ajouter à ton humain, sans les installer toi-même (nouvelle dépendance, décision
  du pôle).
- **Figma Code Connect disponible** : après avoir créé un composant à partir de Figma, propose de le relier à la maquette
  (`get_code_connect_suggestions`, puis `send_code_connect_mappings` ou `add_code_connect_map`). Demande confirmation
  avant d'envoyer les liens.

## 5. Vérifier

- Rendu à 320, 375, 768, 1024 et 1440 px (aperçu du navigateur si disponible), comparé à la capture Figma : pas de
  défilement horizontal, pas de texte coupé.
- La vérification express de [docs/front/accessibilite.md](../../../docs/front/accessibilite.md) (§9) : clavier, téléphone,
  zoom à 200 %, niveaux de gris, Lighthouse.
- États chargement, vide et erreur essayés ; thème sombre dans les deux modes s'il est activé.
- Aucune couleur ni taille en dur.
- `npm run lint` et `npm run build` dans `frontend/`, et `npm test` si des tests front existent. Rapporte le résultat réel,
  échecs compris.
- Ne déclare vérifié que ce qui a été réellement essayé : un agent ne peut pas affirmer « testé sur iPhone ».

## 6. Terminer

Résume en 2 ou 3 lignes ce qui est livré et ce qui a été laissé de côté, et pourquoi. Propose ensuite 2 à 4 évolutions
utiles **pour cet écran** (pas une liste générique) et laisse l'humain choisir : rien de plus sans son accord.

## À ne pas faire

- Coder sans avoir vu la maquette.
- Écrire une couleur ou une taille en dur.
- Livrer un écran non responsive, même si la maquette n'existe qu'en version PC.
- Dupliquer un bloc de JSX au lieu de le factoriser.
- Trancher à la place de l'humain un choix de design ou d'architecture, ou un choix commun du front encore « à décider ».
- Installer une dépendance (Storybook, Testing Library, bibliothèque d'interface…) ou passer à TypeScript sans décision du
  pôle.
