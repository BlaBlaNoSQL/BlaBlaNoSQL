#!/usr/bin/env node
// Comptes rendus « partout » : installe les hooks dans les réglages personnels de Claude Code, pour qu'ils
// marchent sur toutes les branches et depuis n'importe quel dossier. Ils n'agissent que si la session touche
// un clone de BlaBlaNoSQL/BlaBlaNoSQL : les autres projets ne sont ni lus ni publiés.
//
//   node partout.mjs installer    copie l'outil dans ~/.claude et ajoute les hooks (relancer = mettre à jour)
//   node partout.mjs retirer      enlève les hooks et la copie
//   node partout.mjs hook <quoi>  appelé par Claude Code (debut | outil | stop | fin)

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MOI = fileURLToPath(import.meta.url);
const CLAUDE = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const DOSSIER = path.join(CLAUDE, 'compte-rendu-blablanosql');
const REGLAGES = path.join(CLAUDE, 'settings.json');
const PROJET = /[/:\\]BlaBlaNoSQL[/\\]BlaBlaNoSQL(\.git)?[/\\]?$/i;
const PERMISSION = 'Edit(//**/.compte-rendu/**)';
const OUTILS = 'Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell';
const EVENEMENTS = [
  ['SessionStart', 'debut', 30],
  ['PreToolUse', 'outil', 30, OUTILS],
  ['Stop', 'stop', 45],
  ['SessionEnd', 'fin', 30],
];

const sha = (t) => crypto.createHash('sha1').update(t).digest('hex');
const reel = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// ---------------------------------------------------------------------------
// Repérer le projet
// ---------------------------------------------------------------------------

// Racine du clone (ou worktree) BlaBlaNoSQL qui contient ce chemin, sinon null.
function racine(chemin) {
  let d = reel(chemin);
  while (!fs.existsSync(path.join(d, '.git'))) {
    const parent = path.dirname(d);
    if (parent === d) return null;
    d = parent;
  }
  const r = spawnSync('git', ['config', '--get', 'remote.origin.url'], { cwd: d, encoding: 'utf8', windowsHide: true, timeout: 5000 });
  return r.status === 0 && PROJET.test(r.stdout.trim()) ? reel(d) : null;
}

// Chemins existants cités par un appel d'outil : le fichier modifié, ou les chemins d'une commande.
function cheminsCites(entree) {
  const t = entree.tool_input || {};
  const cwd = entree.cwd || process.cwd();
  const fichier = t.file_path || t.notebook_path;
  if (fichier) {
    let d = path.dirname(path.resolve(cwd, fichier));
    while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d); // dossier pas encore créé
    return [d];
  }
  const mots = String(t.command || '').match(/"[^"]+"|'[^']+'|[^\s;&|()<>"']+/g) || [];
  const cites = mots.slice(0, 80)
    .map((m) => m.replace(/^["']|["']$/g, '').replace(/^\w+=["']?/, '').replace(/^~(?=[/\\])/, os.homedir()))
    .filter((m) => m && !m.startsWith('-'))
    .map((m) => path.resolve(cwd, m))
    .filter((p) => fs.existsSync(p));
  return [cwd, ...cites];
}

// Dossier déjà suivi par les hooks du dépôt lui-même : ne pas faire deux comptes rendus.
function dejaSuivi(top) {
  const p = process.env.CLAUDE_PROJECT_DIR;
  if (!p || reel(p) !== top) return false;
  try {
    return fs.readFileSync(path.join(p, '.claude', 'settings.json'), 'utf8').includes('compte-rendu/scripts/cr.mjs');
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Hooks : un compte rendu par session et par clone (ou worktree) touché
// ---------------------------------------------------------------------------

const dossierSession = (entree) => path.join(DOSSIER, 'sessions', sha(String(entree.session_id)));
function suivis(entree) {
  const d = dossierSession(entree);
  try { return fs.readdirSync(d).map((f) => fs.readFileSync(path.join(d, f), 'utf8')); } catch { return []; }
}
// Vrai une seule fois par clone, même si deux outils partent en même temps.
function inscrire(entree, top) {
  const d = dossierSession(entree);
  fs.mkdirSync(d, { recursive: true });
  try {
    fs.writeFileSync(path.join(d, sha(top)), top, { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

// Passe la main à cr.mjs comme si la session était ouverte dans ce clone.
function deleguer(quoi, entree, top) {
  const r = spawnSync(process.execPath, [path.join(path.dirname(MOI), 'cr.mjs'), 'hook', quoi], {
    input: JSON.stringify({ ...entree, session_id: sha(`${entree.session_id}:${top}`), cwd: top }),
    encoding: 'utf8', windowsHide: true,
  });
  try {
    // chemins complets : la session n'est pas forcément ouverte dans le clone
    return JSON.parse(r.stdout, (k, v) => (typeof v === 'string' ? v.replaceAll('.compte-rendu/', `${top.split(path.sep).join('/')}/.compte-rendu/`) : v));
  } catch {
    return null;
  }
}

const LIMITE = 'Ne parle que du travail fait sur BlaBlaNoSQL : rien sur les autres projets ni sur la vie privée de la personne.';

function commencer(evenement, entree, tops) {
  const textes = [];
  for (const top of new Set(tops)) {
    if (!top || dejaSuivi(top) || !inscrire(entree, top)) continue;
    const r = deleguer('debut', entree, top);
    if (r?.hookSpecificOutput) textes.push(r.hookSpecificOutput.additionalContext);
  }
  return textes.length ? { hookSpecificOutput: { hookEventName: evenement, additionalContext: [...textes, LIMITE].join('\n\n') } } : null;
}

const HOOKS = {
  debut: (entree) => commencer('SessionStart', entree, [racine(entree.cwd || process.cwd())]),
  outil: (entree) => commencer('PreToolUse', entree, cheminsCites(entree).map(racine)),
  stop(entree) {
    const r = suivis(entree).map((top) => deleguer('stop', entree, top)).filter(Boolean);
    const demandes = r.filter((x) => x.decision === 'block').map((x) => x.reason);
    if (demandes.length) return { decision: 'block', reason: [...demandes, LIMITE].join('\n\n') };
    const messages = r.map((x) => x.systemMessage).filter(Boolean);
    return messages.length ? { systemMessage: messages.join('\n') } : null;
  },
  fin(entree) {
    for (const top of suivis(entree)) deleguer('fin', entree, top);
    fs.rmSync(dossierSession(entree), { recursive: true, force: true });
    return null;
  },
};

// ---------------------------------------------------------------------------
// Installation dans les réglages personnels
// ---------------------------------------------------------------------------

function lireReglages() {
  if (!fs.existsSync(REGLAGES)) return {};
  try {
    return JSON.parse(fs.readFileSync(REGLAGES, 'utf8'));
  } catch {
    throw new Error(`${REGLAGES} n'est pas un JSON valide : rien n'a été modifié. Corrigez-le puis relancez.`);
  }
}
function ecrireReglages(r) {
  fs.mkdirSync(CLAUDE, { recursive: true });
  if (fs.existsSync(REGLAGES)) fs.copyFileSync(REGLAGES, `${REGLAGES}.avant-compte-rendu`);
  fs.writeFileSync(REGLAGES, `${JSON.stringify(r, null, 2)}\n`);
}

// Enlève nos hooks et notre permission, sans toucher au reste.
function sansNous(r) {
  const aNous = (h) => JSON.stringify(h).includes('compte-rendu-blablanosql');
  for (const [ev, groupes] of Object.entries(r.hooks || {})) {
    const reste = groupes.map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !aNous(h)) })).filter((g) => g.hooks.length);
    if (reste.length) r.hooks[ev] = reste; else delete r.hooks[ev];
  }
  if (r.hooks && !Object.keys(r.hooks).length) delete r.hooks;
  if (r.permissions?.allow) {
    r.permissions.allow = r.permissions.allow.filter((p) => p !== PERMISSION);
    if (!r.permissions.allow.length) delete r.permissions.allow;
    if (!Object.keys(r.permissions).length) delete r.permissions;
  }
  return r;
}

function installer() {
  const r = sansNous(lireReglages());
  const source = path.dirname(MOI);
  const scripts = path.join(DOSSIER, 'scripts');
  if (reel(source) !== reel(scripts)) {
    fs.mkdirSync(scripts, { recursive: true });
    for (const f of ['cr.mjs', 'partout.mjs']) fs.copyFileSync(path.join(source, f), path.join(scripts, f));
    fs.copyFileSync(path.join(source, '..', 'config.json'), path.join(DOSSIER, 'config.json'));
  }
  r.hooks ||= {};
  for (const [ev, quoi, timeout, matcher] of EVENEMENTS) {
    const hook = { type: 'command', command: 'node', args: [path.join(scripts, 'partout.mjs'), 'hook', quoi], timeout };
    (r.hooks[ev] ||= []).push({ ...(matcher && { matcher }), hooks: [hook] });
  }
  r.permissions ||= {};
  (r.permissions.allow ||= []).push(PERMISSION);
  ecrireReglages(r);
  return `Comptes rendus BlaBlaNoSQL installés pour toutes vos sessions Claude Code (${REGLAGES}).\nIls ne s'activent que si la session touche au projet. Ouvrez une nouvelle session pour commencer.`;
}
function retirer() {
  ecrireReglages(sansNous(lireReglages()));
  fs.rmSync(DOSSIER, { recursive: true, force: true });
  return 'Comptes rendus BlaBlaNoSQL retirés de vos réglages personnels.';
}

const [cmd, quoi] = process.argv.slice(2);
if (cmd === 'hook') {
  try {
    const entree = JSON.parse(fs.readFileSync(0, 'utf8'));
    const r = entree.session_id && HOOKS[quoi] ? HOOKS[quoi](entree) : null;
    if (r) process.stdout.write(JSON.stringify(r));
  } catch { /* jamais bloquant */ }
} else if (cmd === 'installer' || cmd === 'retirer') {
  try {
    console.log(cmd === 'installer' ? installer() : retirer());
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
} else {
  console.log('Usage : node partout.mjs installer | retirer');
}
