#!/usr/bin/env node
// Naming rules for branches, commit messages and PR titles (rules in ../nommage.json).
// One script, three uses, Node only, no dependency:
//   node .github/scripts/nommage.mjs ci                 "Règles PR" CI check (env: HEAD_REF, BASE_REF, PR_NUMBER, REPO, GH_TOKEN)
//   node .github/scripts/nommage.mjs hook               Claude Code PreToolUse hook on Bash (JSON on stdin)
//   node .github/scripts/nommage.mjs branche|commit|titre <value>   manual check, exit 0 or 1
// User-facing messages are in French, like the rest of the team's tooling.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RULES_PATH = path.join(HERE, '..', 'nommage.json');
const SUBJECT_RE = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const DOC = 'docs/equipe/organisation-git.md';

/** @returns {any} rules read from .github/nommage.json */
export function loadRules(file = RULES_PATH) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** @returns {boolean} true when the branch is a temporary exception (created before the check existed) */
export function isException(rules, branch) {
  return (rules.exceptions?.branches ?? []).includes(branch);
}

/**
 * Checks a branch name against <type>/<domain>-<subject>.
 * @returns {string|null} a French explanation, or null when the name is valid
 */
export function checkBranch(rules, name) {
  const b = rules.branches;
  if (b.libres.includes(name) || b.prefixes_libres.some((p) => name.startsWith(p)) || isException(rules, name)) return null;
  const help =
    `Format attendu : <type>/<domaine>-<sujet>, type ${b.types.join(' ou ')}, domaine parmi ${b.domaines.join(', ')}, ` +
    `sujet en minuscules, chiffres, « - » ou « _ » (${b.sujet_max} caractères au plus). Exemple : feature/api-reservations.`;
  const slash = name.indexOf('/');
  if (slash < 0) return `Nom de branche « ${name} » hors convention. ${help}`;
  const type = name.slice(0, slash);
  if (!b.types.includes(type)) return `Branche « ${name} » : « ${type} » n'est pas un type de branche. ${help}`;
  const rest = name.slice(slash + 1);
  const dash = rest.indexOf('-');
  const domain = dash < 0 ? rest : rest.slice(0, dash);
  if (!b.domaines.includes(domain)) return `Branche « ${name} » : « ${domain} » n'est pas un domaine. ${help}`;
  const subject = dash < 0 ? '' : rest.slice(dash + 1);
  if (!SUBJECT_RE.test(subject) || subject.length > b.sujet_max) {
    return `Branche « ${name} » : sujet « ${subject} » invalide. ${help}`;
  }
  return null;
}

/**
 * Checks the first line of a commit message against type(scope): summary.
 * Merge and revert commits written by git are accepted as they are.
 * @returns {string|null} a French explanation, or null when the line is valid
 */
export function checkCommitSubject(rules, line) {
  const c = rules.commits;
  if (/^Merge /.test(line) || /^Revert "/.test(line)) return null;
  const help =
    `Format attendu : type(portée): summary, en anglais, à l'impératif, sans point final, ${c.resume_max} caractères ` +
    `au plus. Types : ${c.types.join(', ')}. Exemple : feat(api): add seat booking.`;
  const m = /^([a-z]+)\(([^()\s]+)\): (\S.*)$/.exec(line);
  if (!m) {
    let hint = '';
    if (/^[a-z]+\([^()]*\)\s+:/.test(line)) hint = " Pas d'espace avant les deux-points.";
    else if (/^[a-z]+:/.test(line)) hint = ' Il manque la portée entre parenthèses.';
    return `Message de commit « ${line} » hors convention.${hint} ${help}`;
  }
  if (!c.types.includes(m[1])) return `Message « ${line} » : « ${m[1]} » n'est pas un type de commit. ${help}`;
  if (line.length > c.resume_max) return `Message « ${line} » : ${line.length} caractères, ${c.resume_max} au plus. ${help}`;
  if (line.endsWith('.')) return `Message « ${line} » : pas de point final. ${help}`;
  return null;
}

/**
 * Checks a PR title (same rule as the "Règles PR" CI step).
 * @returns {string|null} a French explanation, or null when the title is valid
 */
export function checkPrTitle(rules, title) {
  const re = new RegExp(`^(${rules.commits.types.join('|')})\\([^()]+\\): [^ ](.*[^. ])?$`);
  if (re.test(title)) return null;
  return (
    `Titre de PR « ${title} » hors convention. Format attendu : type(portée): résumé, en français, sans point final. ` +
    `Exemple : feat(api): ajoute la réservation d'une place.`
  );
}

// ---------- Shell command parsing (hook) ----------

/** Removes here-document bodies from a command and returns them in order, with their delimiter word. */
export function stripHeredocs(command) {
  const lines = command.split('\n');
  const kept = [];
  const bodies = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i++];
    kept.push(line);
    for (const m of line.matchAll(/(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g)) {
      const word = m[2];
      const body = [];
      while (i < lines.length && lines[i].trim() !== word) body.push(lines[i++]);
      if (i < lines.length) i++; // drop the terminator line
      bodies.push({ word, body: body.join('\n'), used: false });
    }
  }
  return { text: kept.join('\n'), bodies };
}

/** Splits a shell command into simple commands (arrays of words), honouring quotes. */
export function tokenize(text) {
  const segments = [];
  let seg = [];
  let cur = null;
  let quote = null;
  const pushWord = () => {
    if (cur !== null) seg.push(cur);
    cur = null;
  };
  const endSegment = () => {
    pushWord();
    if (seg.length) segments.push(seg);
    seg = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < text.length && '"\\$`\n'.includes(text[i + 1])) cur += text[++i];
      else if (ch === '"') quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      if (cur === null) cur = '';
    } else if (ch === '\\' && i + 1 < text.length) {
      if (text[i + 1] !== '\n') cur = (cur ?? '') + text[i + 1];
      i++;
    } else if (ch === ' ' || ch === '\t') {
      pushWord();
    } else if ('\n;|&()'.includes(ch)) {
      endSegment();
    } else {
      cur = (cur ?? '') + ch;
    }
  }
  endSegment();
  return segments;
}

const BRANCH_LIST_FLAGS = new Set([
  '-d', '-D', '--delete', '-l', '--list', '-a', '--all', '-r', '--remotes', '--show-current', '-v', '-vv', '--verbose',
  '--contains', '--no-contains', '--merged', '--no-merged', '-u', '--set-upstream-to', '--unset-upstream',
  '--edit-description', '--format', '--sort', '--points-at',
]);
const BRANCH_MOVE_FLAGS = new Set(['-m', '-M', '--move', '-c', '-C', '--copy']);

/** Reads a commit message given to `git commit` (-m, --message, -F, here-document); null when unknown. */
function commitMessage(args, bodies, cwd) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--fixup' || a.startsWith('--fixup=') || a === '--squash' || a.startsWith('--squash=')) return null;
    if (a === '-C' || a === '-c' || a.startsWith('--reuse-message') || a.startsWith('--reedit-message')) return null;
    let value = null;
    if (a === '--message' || /^-[a-zA-Z]*m$/.test(a)) value = args[i + 1] ?? null;
    else if (a.startsWith('--message=')) value = a.slice('--message='.length);
    else if (a === '-F' || a === '--file') value = readMessageFile(args[i + 1], cwd);
    else if (a.startsWith('--file=')) value = readMessageFile(a.slice('--file='.length), cwd);
    else continue;
    if (value === null) return null;
    if (value.includes('<<')) {
      const word = /<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)/.exec(value)?.[1];
      const doc = bodies.find((b) => !b.used && b.word === word);
      if (!doc) return null;
      doc.used = true;
      value = doc.body;
    } else if (value.includes('$(') || value.includes('`')) {
      return null; // built by a sub-command: cannot know it before it runs
    }
    return value;
  }
  return null;
}

function readMessageFile(file, cwd) {
  if (!file || file === '-') return null;
  try {
    const text = readFileSync(path.resolve(cwd, file), 'utf8');
    return text
      .split('\n')
      .filter((l) => !l.startsWith('#'))
      .join('\n');
  } catch {
    return null;
  }
}

function firstLine(message) {
  return (message.split('\n').find((l) => l.trim() !== '') ?? '').trimEnd();
}

/** Finds the git sub-command and its arguments, skipping git's global options. */
function gitCall(words) {
  const start = words.findIndex((w) => w === 'git' || w.endsWith('/git'));
  if (start < 0) return null;
  let j = start + 1;
  while (j < words.length && words[j].startsWith('-')) {
    const w = words[j];
    j += ['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(w) ? 2 : 1;
  }
  if (j >= words.length) return null;
  return { sub: words[j], args: words.slice(j + 1) };
}

/** Branch names created or pushed by a git command. */
function branchesOf(sub, args) {
  const names = [];
  const next = (flags) => {
    for (let i = 0; i < args.length; i++) {
      if (flags.includes(args[i]) && args[i + 1]) names.push(args[i + 1]);
      for (const f of flags) if (f.startsWith('--') && args[i].startsWith(f + '=')) names.push(args[i].slice(f.length + 1));
    }
  };
  if (sub === 'switch') next(['-c', '-C', '--create', '--force-create']);
  else if (sub === 'checkout') next(['-b', '-B', '--orphan']);
  else if (sub === 'worktree' && args[0] === 'add') next(['-b', '-B']);
  else if (sub === 'branch') {
    const positional = args.filter((a) => !a.startsWith('-'));
    if (args.some((a) => BRANCH_MOVE_FLAGS.has(a))) {
      if (positional.length) names.push(positional[positional.length - 1]);
    } else if (!args.some((a) => BRANCH_LIST_FLAGS.has(a) || a.startsWith('--set-upstream-to=') || a.startsWith('--format=') || a.startsWith('--sort='))) {
      if (positional.length) names.push(positional[0]);
    }
  } else if (sub === 'push') {
    if (args.some((a) => a === '-d' || a === '--delete' || a === '--tags' || a === '--mirror')) return names;
    const positional = [];
    for (let i = 0; i < args.length; i++) {
      if (['-o', '--push-option', '--repo', '--receive-pack', '--exec'].includes(args[i])) i++;
      else if (!args[i].startsWith('-')) positional.push(args[i]);
    }
    for (const spec of positional.slice(1)) {
      const s = spec.replace(/^\+/, '');
      let dst = s.includes(':') ? s.slice(s.indexOf(':') + 1) : s;
      if (!dst || dst === 'HEAD' || /^v\d/.test(dst)) continue;
      if (dst.startsWith('refs/heads/')) dst = dst.slice('refs/heads/'.length);
      else if (dst.startsWith('refs/')) continue;
      names.push(dst);
    }
  }
  return names;
}

/**
 * Lists the naming problems of a Bash command run by Claude Code.
 * Anything it cannot read for sure is let through: the CI check catches it later.
 * @returns {string[]} French explanations, empty when the command is fine
 */
export function checkCommand(rules, command, cwd = process.cwd()) {
  const problems = [];
  const { text, bodies } = stripHeredocs(command);
  for (const words of tokenize(text)) {
    const git = gitCall(words);
    if (git) {
      for (const name of branchesOf(git.sub, git.args)) {
        const p = checkBranch(rules, name);
        if (p) problems.push(p);
      }
      if (git.sub === 'commit') {
        const message = commitMessage(git.args, bodies, cwd);
        if (message !== null) {
          const p = checkCommitSubject(rules, firstLine(message));
          if (p) problems.push(p);
        }
      }
      continue;
    }
    const gh = words.findIndex((w) => w === 'gh' || w.endsWith('/gh'));
    if (gh >= 0 && words[gh + 1] === 'pr' && words[gh + 2] === 'create') {
      const args = words.slice(gh + 3);
      if (args.includes('--fill') || args.includes('-f')) continue;
      for (let i = 0; i < args.length; i++) {
        let title = null;
        let head = null;
        if (args[i] === '--title' || args[i] === '-t') title = args[i + 1];
        else if (args[i].startsWith('--title=')) title = args[i].slice('--title='.length);
        else if (args[i] === '--head' || args[i] === '-H') head = args[i + 1];
        else if (args[i].startsWith('--head=')) head = args[i].slice('--head='.length);
        if (title && !title.includes('$(')) {
          const p = checkPrTitle(rules, title);
          if (p) problems.push(p);
        }
        if (head && !head.includes(':')) {
          const p = checkBranch(rules, head);
          if (p) problems.push(p);
        }
      }
    }
  }
  return problems;
}

// ---------- Entry points ----------

async function readStdin() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

async function runHook() {
  try {
    const data = JSON.parse(await readStdin());
    if (data.tool_name !== 'Bash' || typeof data.tool_input?.command !== 'string') return 0;
    const problems = checkCommand(loadRules(), data.tool_input.command, data.cwd ?? process.cwd());
    if (!problems.length) return 0;
    process.stderr.write(
      '[Nommage] Commande refusée : elle ne respecte pas les règles de nommage du projet.\n' +
        problems.map((p) => `- ${p}`).join('\n') +
        '\nCorrige le nom ou le message, puis relance la commande. Nouvelle branche : ' +
        '« node .claude/skills/saga-projet/scripts/saga.mjs branche <domaine> <sujet> » donne le bon nom. ' +
        `Règles : ${DOC}.\n`,
    );
    return 2;
  } catch {
    return 0; // a bug in this hook must never block Claude: the CI check remains
  }
}

function escapeCommand(s) {
  return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

async function listPrCommits(repo, pr, token) {
  const commits = [];
  for (let page = 1; page <= 3; page++) {
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'blablanosql-nommage' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`https://api.github.com/repos/${repo}/pulls/${pr}/commits?per_page=100&page=${page}`, { headers });
    if (!res.ok) throw new Error(`GitHub a répondu ${res.status} pour la liste des commits de la PR ${pr}`);
    const batch = await res.json();
    commits.push(...batch);
    if (batch.length < 100) break;
  }
  return commits;
}

async function runCi() {
  const { HEAD_REF, BASE_REF, PR_NUMBER, REPO, GH_TOKEN } = process.env;
  const rules = loadRules();
  if (isException(rules, HEAD_REF)) {
    console.log(`Branche « ${HEAD_REF} » en exception temporaire (.github/nommage.json) : nom et commits non vérifiés.`);
    return 0;
  }
  const errors = [];
  const branchProblem = checkBranch(rules, HEAD_REF ?? '');
  if (branchProblem) {
    errors.push(`${branchProblem} Pour renommer : créer une branche au bon nom depuis celle-ci, la pousser et ouvrir une nouvelle PR.`);
  }
  if (BASE_REF === 'main') {
    console.log('PR vers main : les commits ont déjà été vérifiés à leur arrivée dans develop.');
  } else {
    let checked = 0;
    for (const c of await listPrCommits(REPO, PR_NUMBER, GH_TOKEN)) {
      if ((c.parents?.length ?? 0) > 1) continue;
      checked++;
      const problem = checkCommitSubject(rules, firstLine(c.commit.message));
      if (problem) errors.push(`Commit ${c.sha.slice(0, 7)} : ${problem}`);
    }
    console.log(`${checked} commit(s) vérifié(s) sur la branche « ${HEAD_REF} ».`);
  }
  for (const e of errors) console.log(`::error::${escapeCommand(e)}`);
  if (errors.length) console.log(`Comment corriger : ${DOC}, section « Contrôle du nommage ».`);
  else console.log('Nom de branche et messages de commit conformes.');
  return errors.length ? 1 : 0;
}

function runManual(kind, value) {
  const rules = loadRules();
  const check = { branche: checkBranch, commit: checkCommitSubject, titre: checkPrTitle }[kind];
  if (!check || value === undefined) {
    console.error('Usage : node .github/scripts/nommage.mjs branche|commit|titre "<valeur>"');
    return 2;
  }
  const problem = check(rules, kind === 'commit' ? firstLine(value) : value);
  console.log(problem ?? 'Conforme.');
  return problem ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, value] = process.argv.slice(2);
  const run = mode === 'ci' ? runCi : mode === 'hook' ? runHook : async () => runManual(mode, value);
  run().then(
    (code) => process.exit(code),
    (err) => {
      console.log(`::error::${escapeCommand(String(err?.message ?? err))}`);
      process.exit(mode === 'hook' ? 0 : 1);
    },
  );
}
