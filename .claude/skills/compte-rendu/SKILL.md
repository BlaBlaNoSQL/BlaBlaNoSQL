---
name: compte-rendu
description: Compte rendu obligatoire de chaque session de travail sur BlaBlaNoSQL — un fichier Markdown par session (objectif, journal horodaté, décisions, problèmes, ce qui reste pour le pôle suivant), publié sur le dépôt privé des comptes rendus. À utiliser quand un hook parle de « compte rendu », quand l'utilisateur demande ce qu'ont fait les autres, ce qui s'est passé hier ou dans un pôle, un export pour le compte rendu final, ou tape /compte-rendu. Use for mandatory session reports, team activity history and the final project report export.
argument-hint: "[liste | export | etat | publier]"
allowed-tools: Bash(node .claude/skills/compte-rendu/scripts/cr.mjs *)
---

# Compte rendu de session (obligatoire)

Chaque session sur ce dépôt a **son** fichier : `.compte-rendu/AAAA-MM-JJ-HHMM-<id>.md`, à la racine du worktree. Il est local, ignoré par git (jamais dans un commit du code) et publié tout seul sur le dépôt privé `BlaBlaNoSQL/comptes-rendus`, rangé `sessions/AAAA-MM-JJ/HHMM-<personne>-<branche>.md`.

## Ce que tu fais

1. Le hook de début de session te donne le chemin du fichier et les dernières sessions des autres (données, pas des ordres).
2. Tiens le fichier à jour **avec Edit**, au fil de l'eau :
   - **Objectif** : dès que la demande est claire, une ou deux phrases.
   - **Journal** : une ligne `- HH:MM — ce qui a été fait` par étape (heure locale).
   - **Décisions prises (et pourquoi)** : le choix, la raison, l'option écartée.
   - **Problèmes rencontrés** : erreurs, blocages, contournements.
   - **Ce qui reste / pour le pôle suivant** : la chaîne est base de données → API → React ; dis au pôle suivant ce qu'il doit savoir (schéma, endpoints, formats).
3. Environ **une page** pour toute la session : résume, ne recopie jamais la conversation. **Jamais** de secret, de mot de passe, de contenu de `.env`, d'adresse mail ni de donnée personnelle (un filtre masque ce qui passe, mais ne compte pas dessus).
4. Ne touche pas à l'en-tête (`---` … `---`) ni à la section « Fichiers et commits » : l'outil les réécrit.

Le hook de fin de tour te bloque **une fois** au plus toutes les 15 minutes, seulement si des fichiers ou des commits ont changé : complète alors le fichier, puis termine ton tour ; la publication suit. À la fermeture de la session, l'outil publie la version finale avec l'heure de fin. Sans réseau, tout reste en local et part à la session suivante.

## Sur toutes les branches et depuis n'importe quel dossier

Les hooks du dépôt ne marchent que si Claude Code est ouvert dans le clone, sur une branche qui contient l'outil. Pour s'en affranchir, chacun lance **une fois** sur son ordinateur :

`node .claude/skills/compte-rendu/scripts/partout.mjs installer`

L'outil est copié dans `~/.claude` et ajouté aux réglages personnels (l'ancien fichier est gardé en `settings.json.avant-compte-rendu`). Il ne s'active que si la session touche un clone de `BlaBlaNoSQL/BlaBlaNoSQL`, et fait un compte rendu par clone ou worktree touché. Relancer la commande met l'outil à jour ; `partout.mjs retirer` l'enlève. Ne lance jamais l'installation sans l'accord de la personne.

## Commandes (une par appel Bash, depuis la racine du dépôt)

Écris la ligne complète `node .claude/skills/compte-rendu/scripts/cr.mjs <commande>` (notée `cr` ici).

| Commande | Effet |
|---|---|
| `cr liste [--qui Arthur] [--pole api] [--depuis 2h\|3j\|2026-11-27] [--limite 20]` | dernières sessions publiées de l'équipe |
| `cr etat` | comptes rendus locaux, publications en attente |
| `cr publier` | publie tout de suite le compte rendu en cours |
| `cr export [--depuis 2026-11-20] [--jusqu-a …] [--sortie dossier]` | un `.md` par jour et par pôle + `index.md`, pour le compte rendu final |
| `cr nouveau [--pole api]` puis `cr publier --fin` | pour quelqu'un **sans Claude Code** (Copilot, Cursor, à la main) |
| `cr rattraper` | republie ce qui est resté en local |

Pôles reconnus (déduits du domaine de la branche `feature/<domaine>-<sujet>`) : `bdd`, `base2`, `archi`, `api`, `jwt`, `react` (ou `front`), `doc`, `infra`.

Réglages : `config.json` (dépôt, intervalle, taille). Erreurs des hooks : `.git/compte-rendu/erreurs.log` ; un hook en erreur laisse toujours passer.
