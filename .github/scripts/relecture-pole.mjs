#!/usr/bin/env node
// "Relecture du pôle" status on every PR (teams in ../poles.json).
// The lead of the author's team must approve; when the author is a lead, anyone else of the team does.
// Node only, no dependency:
//   node .github/scripts/relecture-pole.mjs ci          run by relecture.yml (env: PR_NUMBER, REPO, GH_TOKEN)
//   node .github/scripts/relecture-pole.mjs essai <pr>  prints the decision for a real PR, changes nothing
// User-facing messages are in French, like the rest of the team's tooling.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONTEXT = 'Relecture du pôle';
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const has = (list, login) => list.some((l) => same(l, login));

/** @returns {any} teams read from .github/poles.json */
export function loadTeams(file = path.join(HERE, '..', 'poles.json')) {
  return JSON.parse(readFileSync(file, 'utf8')).poles;
}

/** Logins whose latest opinion is an approval (comments do not change an opinion). */
export function approvers(reviews) {
  const latest = new Map();
  for (const r of reviews) {
    if (r.user && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) latest.set(r.user.login, r.state);
  }
  return [...latest].filter(([, state]) => state === 'APPROVED').map(([login]) => login);
}

/**
 * Who may give the team approval, and whether it is already there.
 * @returns {{ ok: boolean, description: string, pool: string[] }}
 */
export function decide({ author, isBot = false, base, reviews, teams }) {
  if (isBot) return { ok: true, description: 'PR automatique : pas de relecture de pôle', pool: [] };
  if (base === 'main') return { ok: true, description: 'PR de version : pas de relecture de pôle', pool: [] };
  const team = teams.find((t) => has(t.membres, author));
  if (!team) return { ok: true, description: "L'auteur n'a pas de pôle", pool: [] };

  const leads = team.responsables.filter((l) => !same(l, author));
  const authorLeads = has(team.responsables, author);
  const others = team.membres.filter((m) => !same(m, author));
  const pool = authorLeads || leads.length === 0 ? others : leads;

  const approvedBy = approvers(reviews).find((login) => has(pool, login));
  if (approvedBy) return { ok: true, description: `${team.nom} : approuvée par ${approvedBy}`, pool };
  const who = authorLeads || leads.length === 0 ? 'une autre personne du pôle' : 'un responsable du pôle';
  return { ok: false, description: `${team.nom} : en attente d'${who} (${pool.join(', ')})`, pool };
}

async function github(pathname, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'blablanosql-relecture' };
  if (process.env.GH_TOKEN) headers.Authorization = `Bearer ${process.env.GH_TOKEN}`;
  const res = await fetch(`https://api.github.com${pathname}`, { method, headers, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`GitHub a répondu ${res.status} sur ${method} ${pathname}`);
  return res.status === 204 ? null : res.json();
}

async function readPr(repo, number) {
  const pr = await github(`/repos/${repo}/pulls/${number}`);
  const reviews = [];
  for (let page = 1; ; page++) {
    const batch = await github(`/repos/${repo}/pulls/${number}/reviews?per_page=100&page=${page}`);
    reviews.push(...batch);
    if (batch.length < 100) break;
  }
  const decision = decide({
    author: pr.user.login,
    isBot: pr.user.type === 'Bot',
    base: pr.base.ref,
    reviews,
    teams: loadTeams(),
  });
  return { pr, reviews, decision };
}

async function runCi() {
  const { PR_NUMBER, REPO } = process.env;
  const { pr, reviews, decision } = await readPr(REPO, PR_NUMBER);
  console.log(decision.description);
  await github(`/repos/${REPO}/statuses/${pr.head.sha}`, {
    method: 'POST',
    body: {
      context: CONTEXT,
      state: decision.ok ? 'success' : 'pending',
      description: decision.description.slice(0, 140),
      target_url: encodeURI(`https://github.com/${REPO}/blob/develop/docs/equipe/organisation-git.md#relecture-du-pôle`),
    },
  });

  // Ask someone of the pool, unless one of them is already asked or has already reviewed.
  if (decision.ok || pr.draft || pr.state !== 'open') return;
  const involved = [...pr.requested_reviewers, ...reviews.map((r) => r.user).filter(Boolean)].map((u) => u.login);
  if (involved.some((login) => has(decision.pool, login))) return;
  const pick = decision.pool[Math.floor(Math.random() * decision.pool.length)];
  try {
    await github(`/repos/${REPO}/pulls/${PR_NUMBER}/requested_reviewers`, { method: 'POST', body: { reviewers: [pick] } });
    console.log(`Relecture demandée à ${pick}`);
  } catch (err) {
    console.log(`::warning::Relecture non demandée à ${pick} : ${err.message}`); // the status is already posted
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, number] = process.argv.slice(2);
  if (mode === 'ci') {
    await runCi();
  } else if (mode === 'essai' && number) {
    const { pr, decision } = await readPr(process.env.REPO ?? 'BlaBlaNoSQL/BlaBlaNoSQL', number);
    console.log(`PR ${number} de ${pr.user.login} : ${decision.ok ? 'OK' : 'BLOQUÉE'} | ${decision.description}`);
  } else {
    console.error('Usage : node .github/scripts/relecture-pole.mjs ci | essai <numéro de PR>');
    process.exit(2);
  }
}
