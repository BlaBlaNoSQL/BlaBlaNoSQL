# Organisation Git

## Branches

| Branche | Rôle | Règle |
|---|---|---|
| `main` | Version stable livrable | Protégée, jamais de commit direct, fusion depuis `develop` uniquement |
| `develop` | Intégration | Protégée, fusion par PR depuis les `feature/*` |
| `feature/*` | Une branche par fonctionnalité | Créée depuis `develop`, supprimée après fusion |

Nommage : `<type>/<domaine>-<sujet>`, par exemple `feature/api-reservations`, `feature/front-recherche`, `fix/bdd-schema-cassandra`.

- Types : `feature` (nouveauté) ou `fix` (correction).
- Domaines : `api`, `front`, `bdd`, `jwt`, `doc`, `qualite`, `infra` (CI, outillage, configuration).
- Sujet : minuscules, chiffres, `-` ou `_`, 50 caractères au plus.

Le nom est vérifié automatiquement : voir [Contrôle du nommage](#contrôle-du-nommage).

## Commits

Les messages de commit sont rédigés **en anglais** et suivent les conventions Git.

Format : `type(portée): summary`

- Résumé à l'impératif (`add`, et non `added` ou `adds`), sans point final.
- Première ligne courte : 50 caractères conseillés, 72 au maximum.
- Si des explications sont utiles : une ligne vide, puis le détail (ce qui change et pourquoi).

| Type | Usage |
|---|---|
| feat | Nouvelle fonctionnalité |
| fix | Correction de bug |
| docs | Documentation |
| refactor | Refactorisation sans changement de comportement |
| test | Ajout ou modification de tests |
| chore | Outillage, configuration, dépendances |

Exemples : `feat(api): add seat booking`, `docs(bdd): describe positions_by_trip table`.
Commits fréquents, petits, un sujet par commit.

## Pull requests

- Obligatoires : aucune fusion dans `develop` ou `main` sans PR.
- Titre et description rédigés **en français**. Titre au format `type(portée): résumé`, sans point final, par exemple `feat(api): ajoute la réservation d'une place`.
- Au moins deux relectures approuvées : le responsable du pôle de l'auteur (voir [Relecture du pôle](#relecture-du-pôle)) et
  une personne du pôle Qualité. GitHub exige deux approbations et, une fois le check rendu obligatoire, le statut
  `Relecture du pôle` ; l'approbation du pôle Qualité, elle, n'est pas vérifiée automatiquement.
- Description courte de ce qui change et comment le tester. Le [modèle de PR](../../.github/pull_request_template.md) donne la trame.
- Si la PR traite une issue, la citer (`Closes #n`, ou `Refs #n` si le travail n'est pas terminé). Une PR sans issue est acceptée.
- Pas de conflit, application qui démarre, avant la fusion.
- Fusion par le Chef de projet ou l'auteur après approbation, avec *Create a merge commit* (un squash mettrait le titre français dans l'historique des commits).
- Chaque PR porte le milestone de la version qu'elle vise.
- `main` : mise à jour uniquement à la sortie d'une version (v0.1.0 à v1.0.0), suivie d'une release GitHub. Feuille de
  route et procédure : [versions.md](versions.md).

## Intégration continue

GitHub Actions vérifie chaque PR, ainsi que chaque push sur `main` et `develop` (et sur `dev`, si cette branche existe).

Deux autres workflows tournent sur les PR : `labels.yml` pose les labels de pôle, et `securite.yml` demande la relecture
d'un responsable sécurité tiré au sort (hors auteur) sur toute PR qui ne touche pas que des fichiers `.md` ou `docs/`.
Cette relecture s'ajoute aux deux approbations. `dependabot.yml` propose chaque mois la mise à jour des actions GitHub, et
`.github/ISSUE_TEMPLATE/` contient les modèles *Tâche ou fonctionnalité* et *Bug*.

| Check | Vérifie |
|---|---|
| `CI OK` | Résumé de la CI : aucun `.env` ni `node_modules` versionné, `backend/`, `frontend/` et `scripts/` (seulement s'ils sont modifiés), syntaxe des workflows |
| `Règles PR` | Titre au format `type(portée): résumé` (la langue n'est pas vérifiée) ; une PR vers `main` vient de `develop` ; nom de la branche et message de chaque commit (voir [Contrôle du nommage](#contrôle-du-nommage)) |
| `Relecture du pôle` | Approbation du responsable du pôle de l'auteur (voir [Relecture du pôle](#relecture-du-pôle)) |

Un `backend/`, `frontend/` ou `scripts/` est testé dès qu'il contient un `package.json`. `scripts/` est aussi testé
quand `backend/utils/tripKeys.js` change, car il l'importe. Chaque dossier doit alors respecter ces règles :

- Gestionnaire de paquets : npm, avec `package-lock.json` versionné.
- Version de Node : celle de [`.nvmrc`](../../.nvmrc).
- Scripts lancés s'ils existent : `lint`, `format:check`, `typecheck`, `test`, `build`. Un avertissement signale l'absence de `lint` ou `test` (et de `build` côté front).
- `test` doit se terminer seul (pas de mode watch).

Avant de pousser, dans le dossier modifié : `npm ci && npm run lint && npm run format:check`, puis `npm test` pour
`backend/` et `scripts/`, ou `npm run build` pour `frontend/` (le front n'a pas de script `test` : l'avertissement de la
CI est attendu).

## Relecture du pôle

À l'ouverture d'une PR, la relecture est demandée automatiquement à la bonne personne :

| Auteur de la PR | Qui approuve pour le pôle |
|---|---|
| Un membre du pôle | Un responsable du pôle |
| Le responsable du pôle | Une autre personne du pôle |
| Un membre d'un pôle sans responsable | Une autre personne du pôle |

Le statut `Relecture du pôle` reste en attente tant que cette approbation manque. Les PR de version (`develop` → `main`), les
PR automatiques et celles d'une personne sans pôle (Chef de projet) n'en ont pas besoin.

Les pôles et leurs responsables sont dans [`.github/poles.json`](../../.github/poles.json). Un responsable change ou s'absente :
modifier ce fichier par une PR.

- Un identifiant GitHub absent de `poles.json` (oubli, faute de frappe, nouvelle personne) compte comme « sans
  pôle » : sa PR passe le statut sans relecture de pôle. Vérifier le fichier à chaque arrivée dans l'équipe.
- Seule l'approbation compte, la dernière de chaque personne : un commentaire ne la change pas, une demande de
  modifications ou une approbation retirée l'annule.
- Voir la décision pour une PR, sans rien modifier : `node .github/scripts/relecture-pole.mjs essai <numéro>`.

## Contrôle du nommage

Les règles de nommage des branches, des commits et des titres de PR sont dans [`.github/nommage.json`](../../.github/nommage.json).
Un seul script, [`.github/scripts/nommage.mjs`](../../.github/scripts/nommage.mjs), les applique à deux endroits :

| Où | Pour qui | Ce qui se passe |
|---|---|---|
| Check `Règles PR` de chaque PR | Tout le monde (à la main, Copilot, Cursor, Claude) | Il vérifie le nom de la branche et la première ligne de chaque commit de la PR. En cas d'erreur, la PR ne peut pas être fusionnée. Les commits de fusion (`Merge …`) et d'annulation (`Revert "…"`) sont acceptés tels quels ; une PR `develop` → `main` ne revérifie pas les commits. |
| Hook Claude Code (`.claude/settings.json`) | Ceux qui codent avec Claude Code | Avant chaque commande, il refuse une branche (`git switch -c`, `git checkout -b`, `git branch`, `git worktree add -b`, `git push`), un message de commit (`git commit -m`, `-F`) ou un titre de PR (`gh pr create --title`) hors convention, et dit à Claude comment corriger. |

Pour vérifier un nom ou un message à la main :

```bash
node .github/scripts/nommage.mjs branche feature/api-reservations
```

```bash
node .github/scripts/nommage.mjs commit "feat(api): add seat booking"
```

### Corriger

- **Nom de branche** : une branche ne se renomme pas sur GitHub sans casser la PR. Créer une branche au bon nom depuis la
  mauvaise, la pousser, ouvrir une nouvelle PR et fermer l'ancienne :

  ```bash
  git switch -c feature/<domaine>-<sujet>
  ```

  ```bash
  git push -u origin feature/<domaine>-<sujet>
  ```

- **Dernier commit, pas encore poussé** : `git commit --amend -m "type(portée): summary"`.
- **Commit déjà poussé** : sur **ta** branche uniquement (jamais `develop` ni `main`), `git rebase -i origin/develop`,
  remplacer `pick` par `reword` devant les commits à corriger, puis `git push --force-with-lease`.

### Exceptions

Les branches créées avant la mise en place du contrôle (02/12/2026) sont listées dans `exceptions` de
`.github/nommage.json` : ni leur nom ni leurs commits ne sont vérifiés. On retire chaque ligne quand la branche est fusionnée
ou supprimée, et on n'en ajoute aucune.

Changer une règle (nouveau domaine, nouveau type) se fait dans `.github/nommage.json`, par une PR validée par le Chef de
projet et une personne du pôle Qualité, en mettant à jour cette page et la liste `domaines` de
`.claude/skills/saga-projet/projet.json` dans la même PR.

## Issues et tableau du projet

Le suivi se fait dans le [tableau du projet](https://github.com/orgs/BlaBlaNoSQL/projects/1). Quand un travail mérite d'être suivi :

1. Créer l'issue avec un des modèles (*Tâche ou fonctionnalité*, *Bug*). Elle est ajoutée au tableau si son auteur a le droit d'écriture sur le projet.
2. S'assigner l'issue et la passer en cours sur le tableau.
3. Ouvrir la PR avec `Closes #n` dans la description.
4. À la fusion, l'issue est fermée, y compris quand la PR vise `develop` (workflow [`tickets.yml`](../../.github/workflows/tickets.yml)). Pour une PR venant d'un fork, la fermer à la main tant que `develop` n'est pas la branche par défaut.

Les modèles d'issue et de PR ne sont proposés par GitHub qu'une fois présents sur la **branche par défaut**.

## Réglages GitHub (à faire une fois, par un administrateur)

### Branche par défaut

Dans *Settings > General*, choisir `develop`. Les PR la visent alors d'office, les modèles s'activent dès la fusion dans `develop` et GitHub lie lui-même les PR aux issues citées.

### Protection des branches

Dans *Settings > Rules > Rulesets*, pour `main` et la branche d'intégration :

- Exiger une PR avec au moins deux approbations (*Required approvals* : 2).
- Exiger les checks `CI OK`, `Règles PR` et `Relecture du pôle` (ils n'apparaissent dans la liste qu'après un premier passage).
- Interdire les push forcés et la suppression de la branche.

### Tableau du projet

Dans le projet, menu en haut à droite > *Workflows*, activer :

| Workflow | Réglage |
|---|---|
| Auto-add to project | Dépôt `BlaBlaNoSQL`, filtre `is:issue,pr` (un seul workflow de ce type en offre gratuite) |
| Item added to project | Statut de départ |
| Item reopened | Statut « en cours » |
| Item closed | Statut « terminé » |
| Pull request merged | Statut « terminé » |

Vérifier aussi que les membres de l'équipe ont le droit d'écriture sur le projet et sur le dépôt.

### Labels

```bash
gh label create back     --color 1d76db --description "API Express"
gh label create front    --color 5319e7 --description "Application React"
gh label create bdd      --color 0e8a16 --description "Bases de données"
gh label create securite --color b60205 --description "JWT et sécurité"
gh label create doc      --color 0075ca --description "Documentation"
gh label create infra    --color 6e7781 --description "CI, outillage et configuration"
gh label create release  --color fbca04 --description "PR de version (develop vers main)"
```

Sur les PR, ces labels sont posés automatiquement selon les dossiers touchés ([`labeler.yml`](../../.github/labeler.yml)).
Ils rangent les notes de version par pôle ([`release.yml`](../../.github/release.yml)). Les modèles d'issue ne les posent
pas : les ajouter au moment du tri.

## Au quotidien

```bash
git switch develop && git pull
git switch -c feature/<domaine>-<sujet>
# ... travail, commits ...
git push -u origin feature/<domaine>-<sujet>   # puis ouvrir la PR vers develop
```

Issues : voir [issues-a-creer.md](issues-a-creer.md). Une issue = un responsable.
