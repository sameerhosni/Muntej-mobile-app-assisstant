import { randomUUID } from 'node:crypto';
// Muntej QA — the check that runs before every update is published (owner, 28 Oct: "create a tool to test any
// enhancement before applying it, tell you the bugs, fix, and loop until everything is correct").
//   node scripts/qa/run.mjs            everything
//   node scripts/qa/run.mjs --no-ui    code + server only (no browser)
//   node scripts/qa/run.mjs --only ui  only the screens
//   node scripts/qa/run.mjs --only cases  only the real cases
//   node scripts/qa/run.mjs --only tasks  only the task cases
// What it does:
//   1. code: app type-check, every edge function type-check
//   2. resets the separate test company "Muntej QA" (scripts/qa/seed.sql; real companies are never touched) and signs
//      in as its manager with a one-time test link (no shared code, no real person)
//   3. server: Saree3 chat, the three reports, reading a team, confirming it, WhatsApp turns (dry, nothing sent),
//      WhatsApp sign-in, ideas
//   3b. real cases (scripts/qa/cases.mjs): the owner's complaints as tests, judged against the database: inbox
//      messages that must (not) become tasks, Hoda's chat replayed, counts that must match, channels that must send
//   4. screens: runs the app in a browser on this PC, opens every screen (errors, blank screens, crashes) and the key
//      flows (build a team → review → edit someone; send an idea; Customize Home), with screenshots
// Writes qa-out/report.md and qa-out/*.png; exits 1 when anything failed.
// Needs: SUPABASE_ACCESS_TOKEN (user env var, as db-apply), .env (public URL + key), Playwright's Chromium.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { cases } from './cases.mjs';
import { inviteCases } from './invite-cases.mjs';
import { taskCases } from './task-cases.mjs';
import { dateCases } from './date-cases.mjs';
import { activityCases } from './activity-cases.mjs';
import { lateCases } from './late-cases.mjs';
import { escalationCases } from './escalation-cases.mjs';
import { chatCases } from './chat-cases.mjs';
import { ownerCases } from './owner-cases.mjs';
import { calendarCases } from './calendar-cases.mjs';
import { doneEvidenceCases } from './done-evidence-cases.mjs';
import { taskEditCases } from './task-edit-cases.mjs';
import { askManagerCases } from './ask-manager-cases.mjs';
import { finishedLeavesCases } from './finished-leaves-cases.mjs';
import { AREA_PATHS, areasFor, CORE } from './core.mjs';
import { stopBackground } from './background.mjs';

// the company network re-signs HTTPS; without the system certificates every call to Supabase fails ("fetch failed")
if (!process.execArgv.includes('--use-system-ca') && !(process.env.NODE_OPTIONS ?? '').includes('--use-system-ca')) {
  const r = spawnSync(process.execPath, ['--use-system-ca', ...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

const ROOT = join(import.meta.dirname, '..', '..');
const OUT = join(ROOT, 'qa-out');
mkdirSync(OUT, { recursive: true });
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const want = (part) => !only || only === part;
const noUi = args.includes('--no-ui');
// a background round after a test release uses the same QA company and web port: it stops first, after saying how far
// it got (reviewer, 4 Dec 2026)
if (!args.includes('--rest')) stopBackground(ROOT);

const env = Object.fromEntries(
  readFileSync(join(ROOT, '.env'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^\w+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^"|"$/g, '')]),
);
const URL_ = env.EXPO_PUBLIC_SUPABASE_URL;
const ANON = env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const REF = env.SUPABASE_PROJECT_REF || 'katwiedukkvssuxbjbqf';
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN;
const QA_ACCOUNT = 'a0000000-0000-4000-b000-000000000001';
const QA_BOSS = 'a0000000-0000-4000-b000-000000000010';
const QA_PHONE = '966500000010';
/** SQL for "later today in Riyadh": an hour from now, or 23:59 when that would already be tomorrow (checks at night) */
const TODAY_LATER = `least(now() + interval '1 hour', (date_trunc('day', now() at time zone 'Asia/Riyadh') + interval '23 hours 59 minutes') at time zone 'Asia/Riyadh')`;

// ─── every request: a time limit, and where the minutes go (owner, 2 Dec 2026: "its 37 min, what a huge time") ────────
// one check hung 641 s that day: nothing limited a request. A request over its limit is a failure with its name (never
// retried: not a network blip). AI functions may take long, the rest may not
const spent = { database: [0, 0], functions: [0, 0], other: [0, 0] };
const plainFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('http://localhost')) return plainFetch(url, opts);
  const kind = u.includes('/database/query') ? 'database' : u.includes('/functions/v1/') ? 'functions' : 'other';
  const limit = kind === 'functions' ? 170_000 : 75_000;
  const t0 = Date.now();
  try {
    // the limit covers the whole reply: the body is read here, so a cut one can't come back later as an empty success (R180)
    const res = await plainFetch(url, { ...opts, signal: opts.signal ?? AbortSignal.timeout(limit) });
    const body = await res.arrayBuffer();
    return new Response([101, 204, 205, 304].includes(res.status) ? null : body, { status: res.status, statusText: res.statusText, headers: res.headers });
  } catch (e) {
    if (e?.name === 'TimeoutError') throw new Error(`no reply in ${limit / 1000} s: ${new URL(u).pathname}`);
    throw e;
  } finally {
    spent[kind][0] += Date.now() - t0;
    spent[kind][1]++;
  }
};

// ─── results ──────────────────────────────────────────────────────────────────
const results = [];
const ok = (area, name, detail = '') => results.push({ area, name, pass: true, detail });
const bad = (area, name, detail = '') => results.push({ area, name, pass: false, detail: String(detail).slice(0, 600) });
// setup only the owner can do (a DNS record, an account): shown as a warning, doesn't stop a release
const WARN_ONLY = new Set(['delivery']);

// ─── which checks run (owner, 11 Nov: "choose the most important test cases and run it every time … the other minor
// and low priority cases … if we are testing anything related to it"): the core ones always; an area's others when a
// file of that area changed since the last test release (tag `testing`); a check added or edited since then; all of
// them with --full (ship --live runs --full) ─────────────────────────────────
// --gate (owner, 4 Dec 2026: "only the high, the critical test case scenarios … which is actually showstopper", before a
// test release): the core checks and the checks added or edited since the last test release, nothing else.
// --rest: the other checks of what changed, run in the background after that release (the gate already ran the core).
// --since <commit>: compare with this commit instead of the tag `testing` (the background run, after the tag moved)
const gate = args.includes('--gate');
const rest = args.includes('--rest');
const full = (args.includes('--full') || !!only) && !gate && !rest;
const since = (() => {
  const ref = args.includes('--since') ? args[args.indexOf('--since') + 1] : 'testing';
  const r = spawnSync('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? ref : null;
})();
const git = (...a) => spawnSync('git', a, { cwd: ROOT, encoding: 'utf8' }).stdout ?? '';
// everything since the test release, the working tree and new files included
const changedFiles = since
  ? [...new Set([...git('diff', '--name-only', since).split('\n'), ...git('ls-files', '--others', '--exclude-standard').split('\n')].map((f) => f.trim()).filter(Boolean))]
  : [];
const changedAreas = areasFor(changedFiles);
// a QA check added or edited (any line of it, the working tree too) runs its whole area, with the checks that set up and
// undo its data (reviewer, 11 Nov, R146)
if (since) for (const a of qaScriptAreas(since, changedFiles)) changedAreas.add(a);
/** the areas whose QA checks changed since `base` (a changed line inside a check selects its area; one outside every
 *  check, a helper or setup, selects every area that file has) */
function qaScriptAreas(base, files) {
  const out = new Set();
  for (const f of files.filter((x) => /^scripts\/qa\/.*\.mjs$/.test(x) && existsSync(join(ROOT, x)))) {
    const lines = readFileSync(join(ROOT, f), 'utf8').split('\n');
    // each check's span: from its `check('area'` line until its braces close (reviewer, 11 Nov). A changed line inside
    // a span selects that area; one outside every span (a helper, a shared list, setup) selects every area the file has
    const spans = [];
    lines.forEach((l, i) => {
      const m = /check\('(\w+)'/.exec(l);
      if (!m) return;
      let depth = 0;
      let opened = false;
      for (let j = i; j < lines.length; j++) {
        for (const ch of lines[j].slice(j === i ? m.index : 0)) {
          if (ch === '{') (depth++, (opened = true));
          else if (ch === '}') depth--;
        }
        if (opened && depth <= 0) return void spans.push({ area: m[1], from: i, to: j });
      }
      spans.push({ area: m[1], from: i, to: lines.length - 1 });
    });
    const fileAreas = [...new Set(spans.map((s) => s.area))];
    const diff = git('diff', '-U0', base, '--', f);
    const touched = diff ? [...diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)].flatMap((m) => Array.from({ length: Math.max(1, Number(m[2] ?? 1)) }, (_, k) => Number(m[1]) - 1 + k)) : lines.map((_, i) => i);
    for (const n of touched) {
      const inside = spans.filter((s) => n >= s.from && n <= s.to);
      for (const a of inside.length ? inside.map((s) => s.area) : fileAreas) out.add(a);
    }
  }
  return out;
}
/** what the gate runs with the core (owner, 4 Dec 2026): every check of the same file and area as a check added or
 *  edited since `base` («file|area»), so a new check runs with the checks that set up and undo its data (R146; reviewer,
 *  4 Dec). A changed line outside every check (a data row a loop of checks reads, a helper) selects the next check's
 *  group when it comes within 40 lines, else every group of that file (the runner's own code: none, it is not a check) */
function touchedGroups(base, files) {
  const out = new Set();
  if (!base) return out;
  for (const f of files.filter((x) => /^scripts\/qa\/.*\.mjs$/.test(x) && existsSync(join(ROOT, x)))) {
    const file = f.split('/').pop();
    const lines = readFileSync(join(ROOT, f), 'utf8').split('\n');
    // a file new since then (not in `base`): all of it is new
    const isNew = spawnSync('git', ['cat-file', '-e', `${base}:${f}`], { cwd: ROOT }).status !== 0;
    const touched = isNew
      ? lines.map((_, i) => i)
      : [...git('diff', '-U0', base, '--', f).matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)].flatMap((m) =>
          // a hunk that only deletes (+N,0): the lines around where it was
          m[2] === '0' ? [Number(m[1]) - 1, Number(m[1])] : Array.from({ length: Number(m[2] ?? 1) }, (_, k) => Number(m[1]) - 1 + k),
        );
    const spans = [];
    lines.forEach((l, i) => {
      const m = /check\('(\w+)'/.exec(l);
      if (!m) return;
      let depth = 0;
      let opened = false;
      for (let j = i; j < lines.length; j++) {
        for (const ch of lines[j].slice(j === i ? m.index : 0)) {
          if (ch === '{') (depth++, (opened = true));
          else if (ch === '}') depth--;
        }
        if (opened && depth <= 0) return void spans.push({ area: m[1], from: i, to: j });
      }
      spans.push({ area: m[1], from: i, to: lines.length - 1 });
    });
    for (const n of touched) {
      const inside = spans.filter((s) => n >= s.from && n <= s.to);
      if (inside.length) {
        for (const s of inside) out.add(`${file}|${s.area}`);
        continue;
      }
      const next = spans.find((s) => s.from > n);
      if (next && next.from - n <= 40) out.add(`${file}|${next.area}`);
      else if (file !== 'run.mjs') for (const s of spans) out.add(`${file}|${s.area}`);
    }
  }
  return out;
}
const touchedSet = gate || rest ? touchedGroups(since, changedFiles) : new Set();
/** which file called check(), for its «file|area» group */
const callerFile = () => {
  // frames: Error, callerFile, check, the caller
  const m = /scripts[\/]qa[\/]([\w-]+\.mjs):\d+:\d+/.exec((new Error().stack ?? '').split('\n').slice(3, 4).join('\n'));
  return m ? m[1] : '';
};
// exact names; one ending in * matches by its start
const isCore = (name) => CORE.some((c) => (c.endsWith('*') ? name.startsWith(c.slice(0, -1)) : name === c));

// ─── what already passed (owner, 20 Nov: "saving … as QA complete, then … testing only new things and related
// updates"): every area that came out all green is saved with its commit in qa-out/green.json. A later run skips that
// area while it is still green: under 24 h old, it covered what this run needs (all its checks, or only its core ones),
// and nothing of the area changed since that commit (its files, its QA checks; for `code`, nothing at all). So a run
// after a failure repeats only the failed areas, and --live reuses what the test release already proved. Always run:
// the reset and sign-ins (every other check stands on them) and the live wires (WhatsApp number, email). --fresh: no reuse
const GREEN = join(OUT, 'green.json');
const state = (() => {
  try {
    return JSON.parse(readFileSync(GREEN, 'utf8'));
  } catch {
    return { areas: {}, streak: {} };
  }
})();
state.areas ??= {};
state.streak ??= {};
const second = args.includes('--second');
const HEAD = git('rev-parse', 'HEAD').trim();
const NOT_CODE = (f) => f.startsWith('docs/') || f.startsWith('qa-out/') || f.startsWith('scripts/release/') || /^[^/]+\.md$/.test(f);
// the working tree as it is (uncommitted and new files included) against a commit
const filesSince = (base) =>
  [...new Set([...git('diff', '--name-only', base).split('\n'), ...git('ls-files', '--others', '--exclude-standard').split('\n')].map((f) => f.trim()).filter(Boolean))].filter((f) => !NOT_CODE(f));
const clean = !filesSince('HEAD').length;
const ALWAYS = ['Reset the test company', 'Test sign-in (one-time link)', 'Sign in with the test link', 'Muntej’s WhatsApp number is alive at Meta', 'Email can reach people*'];
const isAlways = (name) => ALWAYS.some((c) => (c.endsWith('*') ? name.startsWith(c.slice(0, -1)) : name === c));
const need = (area) => (gate ? 'core' : full || !since || changedAreas.has(area) ? 'all' : 'core');
const reused = new Map();
if (!args.includes('--fresh') && !only && !rest)
  for (const [area, rec] of Object.entries(state.areas)) {
    if (!rec?.commit || Date.now() - Date.parse(rec.at) > 24 * 3600_000) continue;
    if (rec.level !== 'all' && need(area) === 'all') continue;
    if (git('cat-file', '-t', rec.commit).trim() !== 'commit') continue;
    const files = filesSince(rec.commit);
    // a changed file no area rule explains (package.json, app.json, assets, a config…) may change anything: reuse
    // nothing (reviewer, 20 Nov)
    const unexplained = files.some((f) => !f.startsWith('scripts/qa/') && !f.startsWith('supabase/') && !AREA_PATHS.some(([re]) => re.test(f)));
    if (unexplained) continue;
    if (area === 'code' ? files.length : areasFor(files).has(area) || qaScriptAreas(rec.commit, files).has(area)) continue;
    reused.set(area, rec);
  }
// --name <words>: only the checks whose name has them (with the sign-in ones), to dry-run a new check against the server
const nameOnly = args.includes('--name') ? args[args.indexOf('--name') + 1] : null;
const runs = (area, name, site = '') =>
  isAlways(name) ||
  (nameOnly ? name.includes(nameOnly) : false) ||
  (!nameOnly &&
  (gate
    ? !reused.has(area) && (isCore(name) || touchedSet.has(`${site}|${area}`))
    : rest
      ? changedAreas.has(area) || touchedSet.has(`${site}|${area}`)
      : !reused.has(area) && (full || !since || isCore(name) || changedAreas.has(area))));
const skipped = [];
const reusedChecks = [];
const secondTry = [];

// checks the AI judges (inbox: each reads its own fresh message and the suggestions it returns), and network blips:
// one second try before they stop a release. Never a 500 from our own functions (a crash in our code, R137)
const RETRY_AREAS = new Set(['inbox', 'evidence']);
// «Failed to fetch» / net::ERR_ is the browser's own word for a request the network dropped (12 Nov: the office
// network drops some HeadlessChrome requests after their OPTIONS)
// «no answer from the network»: a request to our server still open after 10 s that never reached it (12 Nov: the
// idea POST hung after its OPTIONS; the gateway log had no POST at all)
const blip = (m) => /fetch failed|Failed to fetch|net::ERR_|ECONNRESET|socket hang up|no answer from the network|\b(502|503|504|52[0-4])\b/i.test(m);
const RUN_STARTED = Date.now();
const took = {};
/** one line per check as it ends (the log was silent for 40 minutes), and qa-out/progress.txt: where it is, how long is left
 *  (from how long each check took last time) */
function progress(area, name, pass, secs) {
  took[`${area}|${name}`] = secs;
  // (one group only: the others' times say nothing)
  const known = only ? [] : Object.entries(state.times ?? {}).filter(([k]) => runs(k.split('|')[0], k.slice(k.indexOf('|') + 1)));
  const left = known.filter(([k]) => !(k in took)).reduce((n, [, s]) => n + s, 0);
  const fails = results.filter((x) => !x.pass && !WARN_ONLY.has(x.area)).length;
  const line = `${results.length}${known.length ? `/${Math.max(known.length, results.length)}` : ''} · ${area} · ${fails} failed · ${Math.round((Date.now() - RUN_STARTED) / 60_000)} min so far${known.length ? ` · about ${Math.max(1, Math.round(left / 60))} min left` : ''}`;
  console.log(`${pass ? '✓' : '✖'} ${area} · ${name} (${secs}s)   [${line}]`);
  try {
    writeFileSync(join(OUT, 'progress.txt'), `${new Date().toISOString()} ${line}\n`);
  } catch {
    // only for reading along
  }
}
let blips = 0;
let downInRow = 0;
async function check(area, name, fn) {
  // the type checks run from the start beside everything: broken types stop the run in a couple of minutes
  if (early.broken && area !== 'code') throw new Error(early.broken);
  // the network or the server is down: hours of waiting would prove nothing
  if (downInRow >= 5) throw new Error('stopped: 5 checks in a row failed on the network or a busy server, even after a retry');
  if (!runs(area, name, callerFile())) return void (reused.has(area) ? reusedChecks.push({ area, name }) : skipped.push({ area, name }));
  const t0 = Date.now();
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const d = await fn();
      if (attempt > 1) secondTry.push(name);
      ok(area, name, `${d ?? ''} (${Math.round((Date.now() - t0) / 100) / 10}s)${attempt > 1 ? ' · on the second try' : ''}`);
      blips = 0;
      downInRow = 0;
      progress(area, name, true, Math.round((Date.now() - t0) / 1000));
      return;
    } catch (e) {
      const m = String(e?.message ?? e);
      if (attempt === 1 && (RETRY_AREAS.has(area) || blip(m))) {
        // a busy server gets a moment before the one retry (it got it at once, and failed again), longer when it goes on
        if (blip(m)) await new Promise((r) => setTimeout(r, ++blips >= 3 ? 60_000 : 15_000));
        continue;
      }
      downInRow = blip(m) ? downInRow + 1 : 0;
      bad(area, name, m);
      progress(area, name, false, Math.round((Date.now() - t0) / 1000));
      return;
    }
  }
}
const expect = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// ─── helpers ──────────────────────────────────────────────────────────────────
async function sql(query) {
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  const text = await r.text();
  let out;
  try {
    out = JSON.parse(text);
  } catch {
    if (r.ok) throw new Error(`sql: the reply is not readable: ${text.slice(0, 120)}`);
    out = text.slice(0, 300);
  }
  if (!r.ok) throw new Error(`sql ${r.status}: ${JSON.stringify(out).slice(0, 300)}`);
  return out;
}
const sha = (s) => createHash('sha256').update(s).digest('hex');

/** a one-time test link for the QA manager (an invites row with only its hash; used once) */
async function qaLinkToken() {
  const token = randomBytes(24).toString('base64url');
  await sql(
    `insert into public.invites (account_id, profile_id, channel, token_hash, status) values ('${QA_ACCOUNT}', '${QA_BOSS}', 'email', '${sha(token)}', 'sent')`,
  );
  return token;
}

/** a full run takes over an hour and a login lasts one: every token is renewed with its refresh token near its end */
const SESSIONS = new Map(); // first access token → { access, refresh, exp }
const expOf = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).exp;
function keep(s) {
  SESSIONS.set(s.access_token, { access: s.access_token, refresh: s.refresh_token, exp: expOf(s.access_token) });
  return s.access_token;
}
async function live(jwt) {
  const k = jwt && SESSIONS.get(jwt);
  if (!k) return jwt;
  if (k.exp * 1000 - Date.now() > 5 * 60 * 1000) return k.access;
  const r = await fetch(`${URL_}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: k.refresh }),
  });
  const s = await r.json();
  if (!s.access_token) return k.access;
  Object.assign(k, { access: s.access_token, refresh: s.refresh_token, exp: expOf(s.access_token) });
  return k.access;
}

async function fn(name, body, jwt, extra = {}) {
  if (jwt) jwt = await live(jwt);
  const r = await fetch(`${URL_}/functions/v1/${name}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt ?? ANON}`, apikey: ANON, 'Content-Type': 'application/json', ...extra },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not json
  }
  if (!r.ok) throw new Error(`${name} ${r.status}: ${text.slice(0, 300)}`);
  return json;
}

/** sign in as anyone in a test company through a one-time link → access token */
async function jwtFor(profile, account) {
  const token = randomBytes(24).toString('base64url');
  await sql(`insert into public.invites (account_id, profile_id, channel, token_hash, status) values ('${account}', '${profile}', 'email', '${sha(token)}', 'sent')`);
  const { token_hash } = await fn('phone-auth', { action: 'redeem', token });
  const r = await fetch(`${URL_}/auth/v1/verify`, {
    method: 'POST',
    headers: { apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'magiclink', token_hash }),
  });
  const s = await r.json();
  expect(s.access_token, `verify failed: ${JSON.stringify(s).slice(0, 200)}`);
  return keep(s);
}

/** a database function, as a signed-in person */
async function rpc(name, args, jwt) {
  jwt = await live(jwt);
  const r = await fetch(`${URL_}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}`, apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${name} ${r.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function insert(table, row, jwt) {
  jwt = await live(jwt);
  const r = await fetch(`${URL_}/rest/v1/${table}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}`, apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify(row),
  });
  if (!r.ok) throw new Error(`${table} ${r.status}: ${(await r.text()).slice(0, 300)}`);
}

/** a REST read as someone (their row-level rules decide what comes back) */
async function get(path, jwt) {
  jwt = await live(jwt);
  const r = await fetch(`${URL_}/rest/v1/${path}`, { headers: { Authorization: `Bearer ${jwt}`, apikey: ANON } });
  if (!r.ok) throw new Error(`${path} ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

/** sign in as the QA manager through the test link → access token */
async function signIn() {
  const token = await qaLinkToken();
  const { token_hash } = await fn('phone-auth', { action: 'redeem', token });
  const r = await fetch(`${URL_}/auth/v1/verify`, {
    method: 'POST',
    headers: { apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'magiclink', token_hash }),
  });
  const s = await r.json();
  expect(s.access_token, `verify failed: ${JSON.stringify(s).slice(0, 200)}`);
  return keep(s);
}

function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { cwd: ROOT, shell: true, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '--use-system-ca' }, ...opts });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
/** the same, in the background: tsc and deno start with the run and work while the server checks wait on the AI */
function runAsync(cmd, argv, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, argv, { cwd: ROOT, shell: true, env: { ...process.env, NODE_OPTIONS: '--use-system-ca' }, ...opts });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    const timer = opts.timeout ? setTimeout(() => p.kill(), opts.timeout) : null;
    p.on('close', (code) => (clearTimeout(timer), resolve({ code, out })));
    p.on('error', (e) => (clearTimeout(timer), resolve({ code: 1, out: String(e) })));
  });
}
const DENO_ARGS = () => ['-y', 'deno', 'check', '--node-modules-dir=none', ...readdirSync(join(ROOT, 'supabase', 'functions')).filter((d) => existsSync(join(ROOT, 'supabase', 'functions', d, 'index.ts'))).map((f) => `${f}/index.ts`)];
const early = {};

// ─── 1. code ──────────────────────────────────────────────────────────────────
async function code() {
  await check('code', 'App type-check (tsc)', async () => {
    const r = await (early.tsc ?? runAsync('npx', ['tsc', '--noEmit']));
    expect(r.code === 0, r.out.split('\n').filter((l) => /error TS/.test(l)).slice(0, 8).join('\n') || r.out.slice(-500));
    return 'no errors';
  });
  await check('code', 'Every app string has Hindi', async () => {
    const r = run('node', ['scripts/i18n/hi.mjs', '--check']);
    expect(r.code === 0, `${r.out.slice(0, 500)} Run: npm run i18n:hi`);
    return r.out.split('\n')[0];
  });
  // Nouran, 11 Nov (iOS): the Alerts screen kept a spinner on top and sat pushed down after every save and each return
  // to the app — `refreshing` followed the query, not a pull. R141: no spinner unless you pulled
  await check('code', 'No pull-to-refresh spinner unless you pulled', async () => {
    const files = [...readdirSync(join(ROOT, 'app'), { recursive: true }), ...readdirSync(join(ROOT, 'src'), { recursive: true }).map((f) => join('..', 'src', String(f)))]
      .map(String)
      .filter((f) => f.endsWith('.tsx'));
    // (a pull flag in it is fine: «pulled && q.isRefetching»); comments are not code; a name set from isRefetching and
    // then used as `refreshing={name}` counts too (reviewer, 11 Nov, R140)
    const bad = files.filter((f) => {
      const code = readFileSync(join(ROOT, 'app', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      if (/refreshing=\{(?![^}]*pull)[^}]*(isRefetching|isFetching)/.test(code)) return true;
      const names = [...code.matchAll(/const\s+(\w+)\s*=\s*[^;\n]*\b(isRefetching|isFetching)\b/g)].map((m) => m[1]);
      return names.some((n) => new RegExp(`refreshing=\\{\\s*${n}\\s*\\}`).test(code));
    });
    expect(!bad.length, `refreshing follows the query in: ${bad.join(', ')}`);
    return `${files.length} screens checked`;
  });
  // owner, 19 Nov: "more formal to fit with big clients" → Saree3 is the Muntej mark (R155): no face, arms, tears or
  // confetti, no bouncing; calm motion that stops under reduce motion; each status has its own shape, not colour alone
  await check('code', 'Saree3 is the formal Muntej mark (no robot, calm motion, a shape per status)', async () => {
    const code = readFileSync(join(ROOT, 'src', 'features', 'munti', 'Munti.tsx'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const robot = ['Eyes', 'Arm', 'CONFETTI', 'Ellipse', 'spring('].filter((w) => code.includes(w));
    expect(!robot.length, `the robot is back in Munti.tsx: ${robot.join(', ')}`);
    // owner, 20 Nov: the white spark "seems like star" → Saree3's bolt (option 8), drawn as a path (R157)
    expect(!/\bspark\(/.test(code) && /d=\{BOLT\}/.test(code), 'Saree3 is not the bolt: the star-like spark is back or the bolt is gone');
    // … in light colours (option D): the orb is gradients.saree3, not the old dark navy
    expect(/gradients\.saree3\[0\]/.test(code) && !/colors\.navy/.test(code), 'Saree3’s orb is not the light turquoise → blue (gradients.saree3)');
    const loop = code.indexOf('Animated.loop(');
    const guard = code.lastIndexOf('if (reduce) return', loop);
    expect(loop > 0 && guard > 0 && guard > code.lastIndexOf('useEffect(', loop), 'the mood motion starts without checking reduce motion first');
    const sign = code.slice(code.indexOf('function Sign('));
    const missing = ['gold', 'green', 'amber', 'red', 'purple'].filter((c) => !sign.includes(`case '${c}'`));
    expect(!missing.length && /default:/.test(sign), `the status sign has no own shape for: ${missing.join(', ') || 'default (grey)'}`);
    return 'mark, calm motion, 6 status shapes';
  });
  await check('code', 'Edge functions type-check (deno)', async () => {
    const argv = DENO_ARGS();
    const r = await (early.deno ?? runAsync('npx', argv, { cwd: join(ROOT, 'supabase', 'functions'), timeout: 900_000 }));
    expect(r.code === 0, r.out.split('\n').filter((l) => /ERROR|error:/.test(l)).slice(0, 8).join('\n') || r.out.slice(-500));
    return `${argv.length - 4} functions`;
  });
}

// ─── 2–3. server ──────────────────────────────────────────────────────────────
let JWT = null;
async function server() {
  await check('server', 'Reset the test company', async () => {
    await sql(readFileSync(join(ROOT, 'scripts', 'qa', 'seed.sql'), 'utf8'));
    return '6 people, 7 tasks, 1 decision';
  });
  await check('server', 'Test sign-in (one-time link)', async () => {
    JWT = await signIn();
    return 'signed in as the QA manager';
  });
  if (!JWT) return;
  // alone, before everything else: they must not measure this run's own load (789 ms once, 2 Dec 2026)
  if (want('server') || want('cases') || want('tasks')) await activityCases({ check, expect, sql, jwt: JWT, get, ids: { QA_ACCOUNT, QA_BOSS } });

  await check('server', 'Saree3 chat answers a question', async () => {
    const r = await fn('muntej-chat', { message: 'وش المتأخر عند الفريق؟', source: 'text' }, JWT);
    const bot = r.messages?.at(-1);
    expect(bot?.content?.length > 10, 'empty reply');
    return bot.content.slice(0, 80);
  });
  for (const kind of ['daily', 'midday', 'evening'])
    await check('server', `Report: ${kind}`, async () => {
      const r = await fn('daily-summary', { test: true, kind, dry: true }, JWT);
      expect(r.preview || r.skipped, 'no preview and no reason');
      if (r.preview) expect(!/undefined|NaN|\{\w+\}/.test(r.preview), `bad text in report: ${r.preview.match(/undefined|NaN|\{\w+\}/)?.[0]}`);
      return r.preview ? `${r.preview.split('\n').length} lines` : `skipped: ${r.skipped}`;
    });
  let draft = null;
  await check('server', 'Read a team from a sentence', async () => {
    const r = await fn('team-import', { action: 'read', text: 'عندنا ماجد مدير التسويق وتحته ريم وسلطان، ولينا مسؤولة الموارد البشرية' }, JWT);
    draft = r.draft;
    expect(draft?.people?.length >= 4, `expected 4 people, got ${draft?.people?.length}`);
    const kids = draft.people.filter((p) => p.manager_ref).length;
    expect(kids >= 2, 'managers not linked');
    return `${draft.people.length} people, ${kids} under a manager`;
  });
  if (draft)
    await check('server', 'Confirm the team', async () => {
      const r = await fn('team-import', { action: 'apply', draft_id: draft.id, people: draft.people }, JWT);
      expect(r.created >= 4 && !r.failed.length, `created ${r.created}, failed ${JSON.stringify(r.failed)}`);
      return `${r.created} added`;
    });
  await check('server', 'Ideas: send one', async () => {
    const r = await fetch(`${URL_}/rest/v1/ideas`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await live(JWT)}`, apikey: ANON, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ profile_id: QA_BOSS, account_id: QA_ACCOUNT, kind: 'idea', body: 'QA test idea', screen: 'qa' }),
    });
    expect(r.ok, `${r.status} ${await r.text()}`);
    return 'saved';
  });

  // deleting people (owner, 27 Oct): a manager takes their team, someone under a deleted manager can still be
  // changed, and Restore brings everyone back
  const QA_FAISAL = 'a0000000-0000-4000-b000-000000000011';
  const QA_ABDULLAH = 'a0000000-0000-4000-b000-000000000012';
  const rpc = async (name, body) => {
    const r = await fetch(`${URL_}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await live(JWT)}`, apikey: ANON, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`${name} ${r.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  const statusOf = async (id) => (await sql(`select status from public.profiles where id = '${id}'`))[0]?.status;
  await check('server', 'Delete a manager with their team', async () => {
    const r = await rpc('delete_people', { ids: [QA_FAISAL], with_branch: true });
    expect(r.deleted >= 2, `deleted ${r.deleted}`);
    expect((await statusOf(QA_ABDULLAH)) === 'deleted', 'the person under the manager was not deleted');
    return `${r.deleted} deleted in one step`;
  });
  await check('server', 'Change someone whose manager was deleted', async () => {
    // this failed with "Manager not found" before the fix
    await sql(`update public.profiles set status = 'active' where id = '${QA_ABDULLAH}'`);
    await rpc('upsert_person', { p: { id: QA_ABDULLAH, title: 'Sales Rep (QA)' } });
    await rpc('upsert_person', { p: { id: QA_ABDULLAH, status: 'deleted' } });
    return 'edited and deleted';
  });
  await check('server', 'Restore brings the team back', async () => {
    await sql(`update public.profiles set deleted_batch = (select deleted_batch from public.profiles where id = '${QA_FAISAL}') where id = '${QA_ABDULLAH}'`);
    const n = await rpc('restore_person', { person: QA_FAISAL, with_batch: true });
    expect(n >= 2, `restored ${n}`);
    expect((await statusOf(QA_ABDULLAH)) !== 'deleted', 'the person under the manager stayed deleted');
    return `${n} back`;
  });
  await check('server', 'Proof: adding it re-checks the work', async () => {
    const [task] = await sql("select t.id, r.ai_check->>'at' as at from public.tasks t join public.reviews r on r.task_id = t.id where t.title = 'Send the signed contract' and t.assigner_id = '" + QA_BOSS + "' order by r.created_at desc limit 1");
    expect(task, 'seeded task missing');
    const r = await fetch(`${URL_}/rest/v1/evidence`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await live(JWT)}`, apikey: ANON, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ task_id: task.id, type: 'link', url: 'https://example.com/signed-contract.pdf', title: 'signed-contract.pdf', uploaded_by: QA_BOSS }),
    });
    expect(r.ok, `${r.status} ${await r.text()}`);
    for (let i = 0; i < 30; i++) {
      await new Promise((ok) => setTimeout(ok, 2000));
      const [now] = await sql(`select ai_check->>'at' as at, ai_check->>'verdict' as v from public.reviews where task_id = '${task.id}' order by created_at desc limit 1`);
      if (now?.at && now.at !== task.at) return `checked again: ${now.v}`;
    }
    throw new Error('the check did not run again after adding proof (60 s)');
  });
  await check('server', 'Proof is optional by default', async () => {
    const [x] = await sql(`select count(*)::int as n from public.tasks where proof_required <> 'none' and assigner_id = '${QA_BOSS}'`);
    expect(x.n === 0, `${x.n} QA tasks require proof`);
    return 'none required';
  });

  // WhatsApp, dry (the server answers into the test, nothing is sent)
  const secret = (await sql("select decrypted_secret as s from vault.decrypted_secrets where name='cron_secret'"))[0]?.s;
  await sql(`update public.profiles set phone = '${QA_PHONE}' where id = '${QA_BOSS}'`);
  const wa = async (text) => (await fn('whatsapp', { simulate: { from: QA_PHONE, text } }, null, { 'x-cron-secret': secret })).sent ?? [];
  const texts = (msgs) => msgs.map((m) => m.text?.body ?? m.interactive?.body?.text ?? JSON.stringify(m)).join(' | ');
  for (const [say, need] of [
    ['مساعدة', /سريع|Saree3/],
    // (the one «يحتاجك» list says «عندك 2 تنتظرك» / «فيه شي واحد ينتظرك» since 11 Nov — QA, 20 Nov)
    ['وش يحتاجني', /يحتاج|تحتاج|تنتظرك|ينتظرك|need/],
    ['وش المتأخر؟', /.{10}/],
    ['رمز الدخول', /رمز|code/],
  ])
    await check('whatsapp', `“${say}”`, async () => {
      const msgs = await wa(say);
      expect(msgs.length, 'no reply');
      expect(need.test(texts(msgs)), `unexpected reply: ${texts(msgs).slice(0, 200)}`);
      return `${msgs.length} message(s)`;
    });
  // owner, 21 Nov, on «وش المتأخر» in WhatsApp: "I didn't understand anything and why only one action" (option 1, R160):
  // the lines come from the data (Arabic, «متأخرة N»; no model English), «📋 شوف المهام» lists the tasks, a tap gives
  // that task's card «1 من N» with its own buttons, and the walk goes on to the next one
  await check('whatsapp', 'Late tasks on WhatsApp: Arabic lines from the data, a list, a card per task with its own buttons, then the next', async () => {
    const tag = Date.now().toString(36);
    const FA = 'a0000000-0000-4000-b000-000000000011';
    // two late tasks, the oldest of all (first on the list): one to move, one to remind
    // (older than anything else, so they are cards 1 and 2; titles may show translated, so they're found by position)
    const [late] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, due_at) values ('QA brief late ${tag}', '${FA}', '${QA_BOSS}', 'in_progress', now() - interval '500 days') returning id`);
    const [late2] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, due_at) values ('QA brief remind ${tag}', '${FA}', '${QA_BOSS}', 'in_progress', now() - interval '499 days') returning id`);
    // a third, cancelled from «⋯ خيارات» (owner, 21 Nov: "Add cancel option here")
    const [late3] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, due_at) values ('QA brief cancel ${tag}', '${FA}', '${QA_BOSS}', 'in_progress', now() - interval '498 days') returning id`);
    const tap = async (id) => (await fn('whatsapp', { simulate: { from: QA_PHONE, tap: id } }, null, { 'x-cron-secret': secret })).sent ?? [];
    const buttonsOf = (msgs) => msgs.flatMap((m) => m.interactive?.action?.buttons ?? []).map((b) => b.reply);
    try {
      // (owner, 21 Nov: "A lot of discussion with no quick action": the answer comes straight, no "thinking…" lines)
      const msgs = await wa('اعطيني كل المتاخر');
      const all = texts(msgs);
      expect(!/أفكر|سريع على الخط|شوي بس/.test(all), `"thinking…" lines before the answer: ${all.slice(0, 160)}`);
      // the answer (a short summary + the list) and right after it the first task's card with its buttons (owner, 21 Nov:
      // "Duplicate the view with no actions, how can I control tasks here?")
      expect(msgs.length === 2, `${msgs.length} messages; the summary + the first card expected`);
      const firstCard = msgs[1]?.interactive;
      expect(firstCard?.type === 'button' && /1 من \d/.test(firstCard.body.text) && firstCard.action.buttons.length >= 2, `no first card with buttons right after the answer: ${texts(msgs.slice(1)).slice(0, 160)}`);
      expect(!/QA brief late/.test(msgs[0].interactive?.body?.text ?? ''), 'the summary lists the tasks again (they are in the cards and the list)');
      expect(!/\bdays? late\b|\bon track\b|\boverloaded\b|\bblocked\b/i.test(all), `English inside the Arabic answer: ${all.slice(0, 200)}`);
      const list = msgs.find((m) => m.interactive?.type === 'list');
      expect(list, `no «شوف المهام» list: ${all.slice(0, 200)}`);
      expect(/متأخرة/.test(list.interactive.body.text), `no «متأخرة …» on the lines: ${list.interactive.body.text.slice(0, 200)}`);
      const rows = list.interactive.action.sections.flatMap((s) => s.rows);
      expect(rows.length <= 10 && rows.every((r) => r.title.length <= 24), `list too long or a row over 24: ${rows.map((r) => r.title).join(' | ')}`);
      const first = rows.find((r) => r.id.startsWith('bc:'));
      expect(first && /500/.test(first.description ?? ''), `my 500-days-late task is not first on the list: ${rows.map((r) => `${r.title} (${r.description})`).join(' | ')}`);
      const card = (await tap(first.id)).find((m) => m.interactive?.type === 'button');
      const body = card?.interactive.body.text ?? '';
      const btns = card?.interactive.action.buttons ?? [];
      expect(/1 من \d/.test(body), `the card has no «1 من N»: ${body.slice(0, 160)}`);
      expect(btns.length >= 2 && btns.every((b) => b.reply.title.length <= 20) && new Set(btns.map((b) => b.reply.id)).size === btns.length, `card buttons: ${btns.map((b) => b.reply.title).join(' | ')}`);
      // the new-date button: the date really moves, the result comes with Undo, then «2 من N»
      const move = btns.find((b) => b.reply.title.startsWith('⏰'));
      expect(move, `no new-date button: ${btns.map((b) => b.reply.title).join(' | ')}`);
      const after = await tap(move.reply.id);
      const [{ due }] = await sql(`select due_at > now() as due from public.tasks where id = '${late.id}'`);
      expect(due, 'the date did not move');
      expect(buttonsOf(after).some((b) => /تراجع/.test(b.title)), `no Undo after the change: ${texts(after).slice(0, 160)}`);
      expect(/2 من \d/.test(texts(after)), `no next card («2 من N») after the change: ${texts(after).slice(-160)}`);
      // the next card is the other task: remind once, and a second tap says it's done today (judged in the database)
      const remind = buttonsOf(after).find((b) => b.title.startsWith('🔔'));
      expect(remind, `no remind button on the second card: ${buttonsOf(after).map((b) => b.title).join(' | ')}`);
      const third = await tap(remind.id);
      // the third card: «⋯ خيارات» has «🛑 ألغها»; it cancels the task (judged in the database), then «4 من N»
      const opts = buttonsOf(third).find((b) => b.title.startsWith('⋯'));
      expect(/3 من \d/.test(texts(third)) && opts, `no third card with «⋯ خيارات»: ${texts(third).slice(-160)}`);
      const optRows = (await tap(opts.id)).flatMap((m) => m.interactive?.action?.sections ?? []).flatMap((s) => s.rows);
      const cancelRow = optRows.find((r) => r.title.startsWith('🛑'));
      expect(cancelRow, `no cancel in the options: ${optRows.map((r) => r.title).join(' | ')}`);
      // with the login last opened in ANOTHER company (one login, two seats: reviewer, 21 Nov): it still cancels as this seat
      const [{ user_id: bossUser }] = await sql(`select user_id from public.profiles where id = '${QA_BOSS}'`);
      const [session] = await sql(`select account_id, updated_at from public.account_sessions where user_id = '${bossUser}'`);
      const DEMO = 'c0000000-0000-4000-b000-000000000001';
      const [twin] = await sql(`insert into public.profiles (account_id, full_name, role, status, user_id) values ('${DEMO}', 'QA boss other seat ${tag}', 'manager', 'active', '${bossUser}') returning id`);
      await sql(`insert into public.account_sessions (user_id, account_id, updated_at) values ('${bossUser}', '${DEMO}', now()) on conflict (user_id) do update set account_id = excluded.account_id, updated_at = now()`);
      try {
        const afterCancel = await tap(cancelRow.id);
        const [{ status }] = await sql(`select status from public.tasks where id = '${late3.id}'`);
        expect(status === 'cancelled', `the task is ${status}, not cancelled: ${texts(afterCancel).slice(0, 160)}`);
        expect(/ألغيت/.test(texts(afterCancel)) && /(4 من \d|خلصت كلها)/.test(texts(afterCancel)), `no «ألغيت» then the next card: ${texts(afterCancel).slice(-200)}`);
        // «↩️ رجّعها» under the result (R160): the task is back as it was
        const back = buttonsOf(afterCancel).find((b) => b.title.startsWith('↩️'));
        expect(back, `no «↩️ رجّعها» after the cancel: ${buttonsOf(afterCancel).map((b) => b.title).join(' | ')}`);
        await tap(back.id);
        const [{ status: s2 }] = await sql(`select status from public.tasks where id = '${late3.id}'`);
        expect(s2 === 'in_progress', `after «رجّعها» the task is ${s2}, not back in progress`);
      } finally {
        if (session) await sql(`update public.account_sessions set account_id = '${session.account_id}', updated_at = '${session.updated_at}' where user_id = '${bossUser}'`);
        else await sql(`delete from public.account_sessions where user_id = '${bossUser}'`);
        await sql(`delete from public.profiles where id = '${twin.id}'`);
      }
      // (found by its key: the alert's text is translated, so the English title isn't in it)
      const [{ n }] = await sql(`select count(*)::int n from public.alerts where task_id = '${late2.id}' and profile_id = '${FA}' and kind = 'task_comment' and dedupe_key like 'brief:${late2.id}:%'`);
      expect(n === 1, `${n} reminders reached the doer (one expected)`);
      const again = await tap(`bc:${first.id.split(':')[1]}:1`);
      expect(!buttonsOf(again).some((b) => b.title.startsWith('🔔')), 'the card still offers a second reminder today');
      return `${rows.length} row(s); date moved, Undo, next card; one reminder; cancelled from Options (other company open) and brought back`;
    } finally {
      await sql(`delete from public.alerts where task_id in ('${late.id}', '${late2.id}', '${late3.id}')`);
      await sql(`delete from public.tasks where id in ('${late.id}', '${late2.id}', '${late3.id}')`);
    }
  });
  // nearby messages that are NOT asks to see: they still reach Saree3 (reviewer, 20 Nov, R161)
  await check('whatsapp', 'Messages near «المتأخر» / «الأدوات» that ask something else still reach Saree3', async () => {
    for (const q of ['ليش المهمة متأخرة؟', 'انا متأخر شوي على الاجتماع', 'وش أحسن طريقة أرد على الإيميل؟']) {
      const msgs = await wa(q);
      // Saree3's own answer may carry the brief's list (bc: rows) too, so the list alone doesn't tell them apart (9 Dec:
      // «ليش المهمة متأخرة؟» got Saree3's brief): the «المتأخر» shortcut's cards are saved under source 'wa-late'
      const rows = msgs.flatMap((m) => (m.interactive?.type === 'list' ? m.interactive.action.sections.flatMap((s) => s.rows.map((r) => r.id)) : []));
      const keys = rows.filter((id) => id.startsWith('bc:')).map((id) => id.split(':')[1]);
      const late = keys.length ? await sql(`select 1 from public.wa_pending where key in (${[...new Set(keys)].map((k) => `'${k.replace(/'/g, "''")}'`).join(',')}) and body->'brief_cards'->>'source_id' = 'wa-late'`) : [];
      const shortcut = late.length > 0 || rows.some((id) => id.startsWith('tc:'));
      expect(!shortcut, `«${q}» opened a list instead of reaching Saree3`);
    }
    return '3 messages reached Saree3';
  });
  // Saree3's own brief (the AI path): its numbers are the server's, in Arabic (R160)
  await check('whatsapp', 'Saree3’s team brief on WhatsApp has the server’s Arabic numbers, no model English', async () => {
    const all = texts(await wa('كيف وضع الفريق اليوم؟'));
    expect(!/\bdays? late\b|\bon track\b|\boverloaded\b|\bh\s*\/\s*\d+h\b/i.test(all), `English inside the Arabic brief: ${all.slice(0, 200)}`);
    return all.slice(0, 80);
  });
  // owner, 21 Nov: «شوف المهام ف الادوات» → "ما عندي مهمة باسم الأدوات…" ("Why it doesn't know the tools", R161):
  // asking to see the tools' tasks opens their list straight away, no AI round
  await check('whatsapp', 'Asking for the tasks in your tools opens their list, no question back', async () => {
    const msgs = await wa('شوف المهام ف الادوات');
    const all = texts(msgs);
    expect(!/أفكر|سريع على الخط|ما عندي مهمة باسم|وش المطلوب/.test(all), `thinking lines or a question back: ${all.slice(0, 160)}`);
    const list = msgs.some((m) => m.interactive?.type === 'list' && m.interactive.action.sections.some((s) => s.rows.some((r) => r.id.startsWith('tc:'))));
    expect(list || /ما فيه شي ينتظرك من أدواتك/.test(all), `no tools list: ${all.slice(0, 160)}`);
    return list ? 'the tools list' : 'nothing waiting (said so)';
  });
  await check('whatsapp', 'Sign in with WhatsApp (key flow)', async () => {
    const s = await fn('phone-auth', { action: 'wa_start' });
    const before = await fn('phone-auth', { action: 'wa_poll', token: s.nonce });
    expect(before.waiting, 'should wait before the message');
    await sql(`update public.wa_logins set profile_id = '${QA_BOSS}', phone = '${QA_PHONE}', approved_at = now() where nonce = '${s.nonce}'`);
    const after = await fn('phone-auth', { action: 'wa_poll', token: s.nonce });
    expect(after.token_hash, 'no sign-in after the message');
    return 'waits, then signs in';
  });
  // The owner, 10 Nov: Nouran tapped «↩️ رجّعها» on one seat, typed why, and the answer reached her other seat on the
  // same number, which didn't know which task. Two seats on one number: the typed answer goes to the seat that asked.
  await check('whatsapp', 'A typed answer goes to the seat that asked for it (two seats, one number)', async () => {
    // the second seat is in another company (one number holds one seat per company): the demo company's person
    const DEMO = 'c0000000-0000-4000-b000-000000000001';
    const OTHER = 'c0000000-0000-4000-b000-000000000011';
    const [{ ai_consent: otherAi, phone: otherPhone }] = await sql(`select ai_consent, phone from public.profiles where id = '${OTHER}'`);
    // the QA seed removes test logins: the second seat needs one to be found on WhatsApp (reviewer, 10 Nov, R100)
    await jwtFor(OTHER, DEMO);
    const [task] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA two seats answer', '${OTHER}', '${OTHER}', 'in_progress') returning id`);
    // Nouran's state: other cards came after her tap (a newer pending row on the other seat), and the asking seat may
    // not have allowed AI (reviewer, 10 Nov: without these the case passed on the old code too)
    const newer = `qa${Date.now().toString(36)}`;
    await sql(`update public.profiles set phone = '${QA_PHONE}' where id = '${OTHER}'`);
    try {
      const answerAs = async (consent) => {
        await sql(`update public.profiles set ai_consent = ${consent} where id = '${OTHER}'`);
        await sql(`insert into public.wa_pending (key, profile_id, body, created_at) values ('cm:${OTHER}', '${OTHER}', '{"task_id":"${task.id}"}', now())
                   on conflict (key) do update set body = excluded.body, created_at = now()`);
        await sql(`insert into public.wa_pending (key, profile_id, body, created_at) values ('${newer}', '${QA_BOSS}', '{}', now() + interval '1 second')
                   on conflict (key) do update set created_at = now() + interval '1 second'`);
        const word = `QA جواب ${Date.now()}`;
        const msgs = await wa(word);
        const [c] = await sql(`select author_id from public.task_comments where task_id = '${task.id}' and body = '${word}'`);
        expect(c, `${consent ? 'with' : 'without'} AI: the answer didn’t land on the task: ${texts(msgs).slice(0, 140)}`);
        expect(c.author_id === OTHER, 'the answer landed as the other seat');
      };
      await answerAs(true);
      await answerAs(false);
      return 'answered as the seat that asked, with or without AI consent, after other cards';
    } finally {
      await sql(`update public.profiles set phone = ${otherPhone ? `'${otherPhone}'` : 'null'}, ai_consent = ${otherAi === null ? 'null' : otherAi} where id = '${OTHER}'`);
      await sql(`delete from public.wa_pending where key in ('cm:${OTHER}', '${newer}')`);
      await sql(`delete from public.tasks where id = '${task.id}'`);
    }
  });
  // The owner, 10 Nov: "Muntej must understand whatever you type or say («بكرة»، «الخميس الساعة 3»)". «✍️ جاوب» on a
  // due-date question, then the words: the task's due date is set from them.
  await check('whatsapp', 'A due date answered in words («بكرة الساعة 3») is set on the task', async () => {
    const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA due by words', '${QA_FAISAL}', '${QA_BOSS}', 'in_progress') returning id`);
    try {
      await sql(`insert into public.wa_pending (key, profile_id, body, created_at) values ('da:${QA_BOSS}', '${QA_BOSS}', '{"task_id":"${t.id}","what":"due"}', now())
                 on conflict (key) do update set body = excluded.body, created_at = now()`);
      const msgs = await wa('بكرة الساعة 3');
      const [row] = await sql(`select to_char(due_at at time zone 'Asia/Riyadh', 'YYYY-MM-DD HH24') d from public.tasks where id = '${t.id}'`);
      const tomorrow = new Date(Date.now() + 3 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
      expect(row.d === `${tomorrow} 15`, `due is ${row.d ?? 'not set'}: ${texts(msgs).slice(0, 140)}`);
      return `${row.d}:00 · ${texts(msgs).slice(0, 60)}`;
    } finally {
      await sql(`delete from public.wa_pending where key = 'da:${QA_BOSS}'`);
      await sql(`delete from public.alerts where task_id = '${t.id}'`);
      await sql(`delete from public.tasks where id = '${t.id}'`);
    }
  });
  // The owner, 10 Nov: "unclear" — Nouran got «من أدواتك: لقيت مهمة وحدة لك، تنتظر موافقتك» (no name, no buttons), asked
  // «ايه هي؟», and the chat answered about another task. Read as the user: the next «ايه هي؟» shows that task's card.
  await check('whatsapp', 'After «found a task in your tools», «ايه هي؟» shows exactly that task with Approve / Ignore', async () => {
    const sug = (title) => `[{"title":"${title}","owner_id":null,"due_at":null,"priority":"medium","state":"new","task_id":null,"duplicate_of":null,"confidence":0.9,"quote":"please confirm the push status today","description":null,"definition_of_done":null,"proof_required":"none","budget":null,"estimate_hours":null,"requested_by":"Mohammed QA","amends_earlier":false,"owner_name":null,"outside":false,"asked_by_user":false,"asked_of_user":true}]`;
    const item = async (owner, title, ago) =>
      (await sql(`insert into public.incoming_items (owner_id, source, external_id, body, summary, status, suggestions, received_at)
        values ('${owner}', 'gmail', 'qa-${Math.random().toString(36).slice(2)}', 'QA', 'QA', 'new', '${sug(title)}'::jsonb, now() - interval '${ago}') returning id`))[0];
    const alert = async (owner, itemId) =>
      (await sql(`insert into public.alerts (profile_id, kind, title, body, title_ar, body_ar, dedupe_key, delivered_at)
        values ('${owner}', 'tools_found', 'From your tools', 'x', 'من أدواتك', 'x', 'tools_found:qa:${Date.now()}:${itemId}', now()) returning id`))[0];
    const made = { items: [], alerts: [], tasks: [] };
    let bossSession = null;
    const DEMO = 'c0000000-0000-4000-b000-000000000001';
    const OTHER = 'c0000000-0000-4000-b000-000000000011';
    const [{ phone: otherPhone }] = await sql(`select phone from public.profiles where id = '${OTHER}'`);
    try {
      // the alert's task is older than another waiting one: the reply must show the alert's, not the newest
      const tag = Date.now().toString(36);
      const found = await item(QA_BOSS, `QA found ${tag}`, '3 days');
      const newer = await item(QA_BOSS, `QA newer other ${tag}`, '1 minute');
      made.items.push(found.id, newer.id);
      made.alerts.push((await alert(QA_BOSS, found.id)).id);
      const msgs = await wa('ايه هي؟');
      const all = JSON.stringify(msgs);
      expect(all.includes(`QA found ${tag}`), `the alert's task wasn't shown: ${texts(msgs).slice(0, 140)}`);
      expect(!all.includes(`QA newer other ${tag}`), 'showed another waiting task instead');
      // Approve and a way to say no: «✖️ تجاهل», or «⋯ خيارات» (found_task_choices, testers first)
      expect(all.includes(`ok:${found.id}:0`) && (all.includes(`no:${found.id}:0`) || all.includes(`tx:${found.id}:0`)), 'no Approve / Ignore on it');
      // enough to decide right there (owner, 10 Nov: "from whom and when or any other important things"): who, their words
      expect(all.includes('Mohammed QA') && all.includes('please confirm the push status today'), `the card doesn't say who asked or what they wrote: ${texts(msgs).slice(0, 160)}`);
      // …and when (the day it was sent, as the card writes it)
      const sentDay = new Intl.DateTimeFormat('ar-SA-u-nu-latn-ca-gregory', { day: 'numeric', month: 'short', timeZone: 'Asia/Riyadh' }).format(new Date(Date.now() - 3 * 86_400_000));
      expect(all.includes(sentDay), `the card doesn't say when it was sent (${sentDay}): ${texts(msgs).slice(0, 160)}`);
      // a chat space / DM in the sender field is a place, never "who asked" (reviewer, 10 Nov)
      const placeItem = (await sql(`insert into public.incoming_items (owner_id, source, external_id, body, summary, status, sender, subject, suggestions, received_at)
        values ('${QA_BOSS}', 'google_chat', 'qa-${Math.random().toString(36).slice(2)}', 'QA', 'QA', 'new', 'QA Space ${tag}', 'QA Space ${tag}',
        '${sug(`QA place ${tag}`).replace('"requested_by":"Mohammed QA"', '"requested_by":null')}'::jsonb, now() - interval '2 days') returning id`))[0];
      made.items.push(placeItem.id);
      made.alerts.push((await alert(QA_BOSS, placeItem.id)).id);
      const pm = JSON.stringify(await wa('ايه هي؟'));
      expect(pm.includes(`QA place ${tag}`), 'the place item’s card wasn’t shown');
      expect(!pm.includes(`من QA Space ${tag}`) && !pm.includes('من Direct message'), 'a chat space was shown as the person who asked');
      // the alert's items are settled: it says so, and shows nothing else (R117)
      // (the place item's alert is the newest now: settle both, so either way the answer is "nothing waiting")
      await sql(`update public.incoming_items set status = 'done' where id in ('${found.id}', '${placeItem.id}')`);
      const settled = await wa('ايه هي؟');
      const sj = JSON.stringify(settled);
      expect(/ما عاد فيه شي ينتظرك|nothing from them is waiting/.test(texts(settled)), `settled items, but: ${texts(settled).slice(0, 120)}`);
      expect(!sj.includes('ok:') && !sj.includes('no:') && !sj.includes(`QA newer other ${tag}`), 'showed other waiting items');
      // the alert on the number's OTHER seat (two companies): still found
      await jwtFor(OTHER, DEMO);
      await sql(`update public.profiles set phone = '${QA_PHONE}' where id = '${OTHER}'`);
      // QA_BOSS is the seat WhatsApp picks (its session is the newest, no pending answers): the alert sits on the other
      // one, so only the across-seats lookup can find it (reviewer, 10 Nov, R99)
      await sql(`delete from public.wa_pending where profile_id in ('${QA_BOSS}', '${OTHER}') and created_at > now() - interval '2 hours'`);
      bossSession = (await sql(`select s.account_id, s.updated_at from public.account_sessions s join public.profiles p on p.user_id = s.user_id where p.id = '${QA_BOSS}'`))[0] ?? null;
      await sql(`insert into public.account_sessions (user_id, account_id, updated_at) select user_id, account_id, now() + interval '1 minute' from public.profiles where id = '${QA_BOSS}'
                 on conflict (user_id) do update set account_id = excluded.account_id, updated_at = excluded.updated_at`);
      const theirs = await item(OTHER, `QA other seat ${tag}`, '2 days');
      made.items.push(theirs.id);
      made.alerts.push((await alert(OTHER, theirs.id)).id);
      const msgs2 = await wa('ايه هي؟');
      expect(JSON.stringify(msgs2).includes(`QA other seat ${tag}`), `the other seat's alert was missed: ${texts(msgs2).slice(0, 140)}`);
      await sql(`update public.profiles set phone = ${otherPhone ? `'${otherPhone}'` : 'null'} where id = '${OTHER}'`);
      // no card for the alert's task: the task itself. Their own open task → its buttons; one they gave → its line
      const mineT = (await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA wii m${tag}', '${QA_BOSS}', '${QA_BOSS}', 'in_progress') returning id`))[0];
      const gaveT = (await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA wii g${tag}', '${QA_FAISAL}', '${QA_BOSS}', 'in_progress') returning id`))[0];
      // a task with a card of its own (waiting for their review): that card
      const reviewT = (await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA wii r${tag}', '${QA_FAISAL}', '${QA_BOSS}', 'submitted') returning id`))[0];
      made.tasks.push(mineT.id, gaveT.id, reviewT.id);
      for (const [t, own] of [[mineT, true], [gaveT, false], [reviewT, 'card']]) {
        made.alerts.push((await sql(`insert into public.alerts (profile_id, kind, task_id, title, body, title_ar, body_ar, dedupe_key, delivered_at)
          values ('${QA_BOSS}', 'task_comment', '${t.id}', 'QA comment', 'x', 'تعليق', 'x', 'qa-wii-${t.id}', now() + interval '5 seconds') returning id`))[0].id);
        const r = await wa('ايه هي؟');
        const j = JSON.stringify(r);
        if (own === 'card') {
          expect(j.includes(`r:ok:${t.id}`) && j.includes(`r:back:${t.id}`), `no review card: ${texts(r).slice(0, 140)}`);
          expect(!j.includes('h:done:') && !/تفاصيلها في منتج/.test(texts(r)), 'the card branch fell through');
          continue;
        }
        // titles get translated for the reader («سوي QA: what is it mine …»): match the unique tag, not the words
        expect(j.includes(`${own ? 'm' : 'g'}${tag}`), `the task wasn't shown (${own ? 'own' : 'given'}): ${texts(r).slice(0, 140)}`);
        if (own) expect(j.includes(`h:done:${t.id}`), 'no Done / Need time / Need help on their own task');
        else expect(!j.includes('h:done:') && /تفاصيلها في منتج|Details in Muntej/.test(texts(r)), `a given task should just say where to see it: ${texts(r).slice(0, 120)}`);
      }
      return 'that exact task, on either seat; the task itself when there is no card';
    } finally {
      await sql(`update public.profiles set phone = ${otherPhone ? `'${otherPhone}'` : 'null'} where id = '${OTHER}'`);
      if (bossSession) await sql(`update public.account_sessions s set account_id = '${bossSession.account_id}', updated_at = '${bossSession.updated_at}' from public.profiles p where p.user_id = s.user_id and p.id = '${QA_BOSS}'`);
      else await sql(`delete from public.account_sessions s using public.profiles p where p.user_id = s.user_id and p.id = '${QA_BOSS}'`);
      if (made.tasks.length) {
        await sql(`delete from public.alerts where task_id in (${made.tasks.map((x) => `'${x}'`).join(',')})`);
        await sql(`delete from public.tasks where id in (${made.tasks.map((x) => `'${x}'`).join(',')})`);
      }
      if (made.alerts.length) await sql(`delete from public.alerts where id in (${made.alerts.map((x) => `'${x}'`).join(',')})`);
      if (made.items.length) await sql(`delete from public.incoming_items where id in (${made.items.map((x) => `'${x}'`).join(',')})`);
    }
  });  // The owner, 10 Nov (option 2): the tools list as WhatsApp's drop-down — one row per task with who · when, a row
  // opens that task's full card. Read as the person: rows say who asked, and the tap shows that task with its buttons
  await check('whatsapp', 'The tools list is a drop-down: each row says who asked, and a tap shows that task', async () => {
    const tag = Date.now().toString(36);
    const [it] = await sql(`insert into public.incoming_items (owner_id, source, external_id, body, summary, status, suggestions, received_at)
      values ('${QA_BOSS}', 'gmail', 'qa-list-${tag}', 'QA', 'QA', 'new',
      '[{"title":"QA list row ${tag}","short_title":"QA list row ${tag}","owner_id":null,"due_at":null,"priority":"medium","state":"new","task_id":null,"duplicate_of":null,"confidence":0.9,"quote":"send the signed contract","description":null,"definition_of_done":null,"proof_required":"none","budget":null,"estimate_hours":null,"requested_by":"Khalid QA","amends_earlier":false,"owner_name":null,"outside":false,"asked_by_user":false,"asked_of_user":true}]'::jsonb, now()) returning id`);
    try {
      const msgs = await wa('وش يحتاجني');
      const list = msgs.find((m) => m.interactive?.type === 'list');
      expect(list, `no drop-down list: ${texts(msgs).slice(0, 120)}`);
      const row = list.interactive.action.sections.flatMap((s) => s.rows).find((r) => r.id === `tc:${it.id}:0`);
      expect(row, 'the task has no row in the list');
      expect(/QA list row/.test(row.title) && /Khalid QA/.test(row.description ?? ''), `the row doesn't say what and who: ${JSON.stringify(row)}`);
      const tapped = await fn('whatsapp', { simulate: { from: QA_PHONE, tap: row.id } }, null, { 'x-cron-secret': secret });
      const card = JSON.stringify(tapped.sent ?? []);
      expect(card.includes(`QA list row ${tag}`) && card.includes(`ok:${it.id}:0`) && card.includes('send the signed contract'), `the tap didn't show the card: ${card.slice(0, 160)}`);
      // a row of a task handled meanwhile: says so (R117)
      await sql(`update public.incoming_items set status = 'done' where id = '${it.id}'`);
      const gone = await fn('whatsapp', { simulate: { from: QA_PHONE, tap: row.id } }, null, { 'x-cron-secret': secret });
      expect(/انحسمت قبل|already handled/.test(texts(gone.sent ?? [])), `a handled row: ${texts(gone.sent ?? []).slice(0, 120)}`);
      return 'rows with who and when; a tap opens the card; a handled one says so';
    } finally {
      await sql(`delete from public.incoming_items where id = '${it.id}'`);
    }
  });
  // The owner, 11 Nov: "how can I agree or approve any task without any details of it? … I need to have multiple actions
  // on it". Read as the person: a short name in the row, the full card with three buttons, and every choice does what it
  // says and replies with «↩️ تراجع»
  await check('whatsapp', 'A found task shows all its details, three buttons, and every choice works (and undoes)', async () => {
    const tag = Date.now().toString(36);
    const sug = (title, extra = {}) => ({ title, owner_id: null, due_at: null, priority: 'urgent', state: 'new', task_id: null, duplicate_of: null, confidence: 0.9, quote: 'please look at it', description: `Details for ${title}: new users get no tasks`, definition_of_done: 'every new user gets their tasks within a minute', proof_required: 'image', budget: null, estimate_hours: null, requested_by: 'Khalid QA', amends_earlier: false, owner_name: null, outside: false, asked_by_user: false, asked_of_user: true, ...extra });
    const sugs = [sug(`QA details ${tag} investigate AI assignment failing for new users`), sug(`QA give ${tag}`, { short_title: 'QA give' }), sug(`QA done ${tag}`, { short_title: 'QA done' })];
    const [it] = await sql(`insert into public.incoming_items (owner_id, source, external_id, sender, subject, body, summary, status, suggestions, received_at)
      values ('${QA_BOSS}', 'gmail', 'qa-details-${tag}', 'Khalid QA', 'Re: AI assignment', 'Hi Ahmed, the full message about AI assignment ${tag}.', 'QA', 'new', '${JSON.stringify(sugs).replace(/'/g, "''")}'::jsonb, now()) returning id`);
    const tap = async (id) => (await fn('whatsapp', { simulate: { from: QA_PHONE, tap: id } }, null, { 'x-cron-secret': secret })).sent ?? [];
    const state = async (i) => (await sql(`select suggestions->${i}->>'state' st, suggestions->${i}->>'task_id' task, suggestions->${i}->>'due_at' due from public.incoming_items where id = '${it.id}'`))[0];
    try {
      // the row: a name that reads whole (never cut mid-word), ≤24
      const msgs = await wa('وش يحتاجني');
      const rows = msgs.find((m) => m.interactive?.type === 'list')?.interactive.action.sections.flatMap((s) => s.rows) ?? [];
      const row = rows.find((r) => r.id === `tc:${it.id}:0`);
      expect(row && row.title.length <= 24, `no row, or too long: ${JSON.stringify(row)}`);
      // Muntej's own short name, or the title cut where a word ends
      const shown = row.title.replace(/^\d+\.\s/, '');
      const base = shown.replace(/…$/, '').trim();
      expect(!shown.endsWith('…') || (sugs[0].title.startsWith(base) && sugs[0].title[base.length] === ' '), `the row is cut mid-word: «${row.title}»`);
      // the card: what, who, what's needed, when it's done, flags, for whom; three distinct buttons
      const card = (await tap(row.id)).find((m) => m.interactive?.type === 'button');
      const body = card?.interactive.body.text ?? '';
      const ids = (card?.interactive.action.buttons ?? []).map((b) => b.reply.id);
      expect(/Details for/.test(body) && /every new user/.test(body) && /عاجلة|urgent/.test(body) && /صورة|photo/.test(body) && /Khalid/.test(body), `the card lacks details: ${body.slice(0, 200)}`);
      expect(ids.length === 3 && new Set(ids).size === 3 && ids[0] === `ok:${it.id}:0` && ids[1] === `tg:${it.id}:0` && ids[2] === `tx:${it.id}:0`, `buttons: ${ids.join(' | ')}`);
      // «⋯ خيارات»: exactly these four
      const opts = (await tap(`tx:${it.id}:0`)).find((m) => m.interactive?.type === 'list')?.interactive.action.sections.flatMap((s) => s.rows).map((r) => r.id.split(':')[0]) ?? [];
      expect(opts.join(',') === 'no,td,tt,tf', `options: ${opts.join(',')}`);
      // the full message, with the same three buttons
      const full = (await tap(`tf:${it.id}:0`)).find((m) => m.interactive?.type === 'button');
      expect(full && full.interactive.body.text.includes(`full message about AI assignment ${tag}`) && full.interactive.action.buttons.length === 3, 'the full message is missing');
      // change the date: a quick one
      const dates = (await tap(`tt:${it.id}:0`)).find((m) => m.interactive?.type === 'list')?.interactive.action.sections.flatMap((s) => s.rows) ?? [];
      const pick = dates.find((r) => r.id.startsWith('tu:'));
      expect(pick, 'no quick dates');
      await tap(pick.id);
      expect((await state(0)).due, 'the date wasn’t saved');
      // ignore, then undo: back in the list
      const ignored = await tap(`no:${it.id}:0`);
      expect((await state(0)).st === 'ignored' && JSON.stringify(ignored).includes(`tz:${it.id}:0`), 'ignore has no «تراجع»');
      await tap(`tz:${it.id}:0`);
      expect((await state(0)).st === 'new', 'undo didn’t bring it back');
      // «👤 لغيري» → Faisal: his task, and the reply says so
      const team = (await tap(`tg:${it.id}:1`)).find((m) => m.interactive?.type === 'list')?.interactive.action.sections.flatMap((s) => s.rows) ?? [];
      const faisal = team.find((r) => r.id === `tw:${it.id}:1:${QA_FAISAL}`);
      expect(faisal, `Faisal isn't in the list: ${team.map((r) => r.title).join(', ')}`);
      const gave = texts(await tap(faisal.id));
      const g = await state(1);
      const [owner] = g.task ? await sql(`select owner_id from public.tasks where id = '${g.task}'`) : [{}];
      expect(g.st === 'accepted' && owner.owner_id === QA_FAISAL && /فيصل|Faisal/.test(gave), `not given to Faisal: ${g.st} ${owner.owner_id} «${gave.slice(0, 80)}»`);
      // undo right after: the task is cancelled the normal way and Faisal is told, the suggestion is back
      await tap(`tz:${it.id}:1`);
      const [gt] = await sql(`select status from public.tasks where id = '${g.task}'`);
      const [told] = await sql(`select title_ar from public.alerts where profile_id = '${QA_FAISAL}' and task_id = '${g.task}' and title_ar like '%ألغى%'`);
      expect(gt.status === 'cancelled' && told && (await state(1)).st === 'new', `undo after approve: ${gt.status}, told ${!!told}`);
      // given again, then Faisal finishes it: an old «↩️ تراجع» never undoes his work (R133)
      await tap(faisal.id);
      const g2 = await state(1);
      await sql(`update public.tasks set status = 'done' where id = '${g2.task}'`);
      const refused = texts(await tap(`tz:${it.id}:1`));
      const [still] = await sql(`select status from public.tasks where id = '${g2.task}'`);
      expect(still.status === 'done' && /مشت من بعدها|moved on/.test(refused), `an old undo touched finished work: ${still.status} «${refused.slice(0, 80)}»`);
      // «✔️ خلصتها قبل»: a task that is already done, and its own undo takes it back — with the login last opened in
      // ANOTHER company (one login, two seats: reviewer, 11 Nov, R98/R99), and a card that asks for proof
      const [{ user_id: bossUser }] = await sql(`select user_id from public.profiles where id = '${QA_BOSS}'`);
      const [session] = await sql(`select account_id, updated_at from public.account_sessions where user_id = '${bossUser}'`);
      const DEMO = 'c0000000-0000-4000-b000-000000000001';
      const [twin] = await sql(`insert into public.profiles (account_id, full_name, role, status, user_id) values ('${DEMO}', 'QA boss other seat ${tag}', 'manager', 'active', '${bossUser}') returning id`);
      await sql(`insert into public.account_sessions (user_id, account_id, updated_at) values ('${bossUser}', '${DEMO}', now()) on conflict (user_id) do update set account_id = excluded.account_id, updated_at = now()`);
      try {
      await tap(`td:${it.id}:2`);
      const d = await state(2);
      const [dt] = d.task ? await sql(`select status from public.tasks where id = '${d.task}'`) : [{}];
      expect(d.st === 'accepted' && dt.status === 'done', `not done before: ${d.st} ${dt.status}`);
      await tap(`tz:${it.id}:2`);
      const [du] = await sql(`select status from public.tasks where id = '${d.task}'`);
      expect(du.status === 'cancelled' && (await state(2)).st === 'new', `undo after already done: ${du.status}`);
      } finally {
        if (session) await sql(`update public.account_sessions set account_id = '${session.account_id}', updated_at = '${session.updated_at}' where user_id = '${bossUser}'`);
        else await sql(`delete from public.account_sessions where user_id = '${bossUser}'`);
        await sql(`delete from public.profiles where id = '${twin.id}'`);
      }
      return 'short row, full card, 3 buttons, 4 options; date, ignore/approve/done-before undo, old undo refused, give to Faisal';
    } finally {
      await sql(`delete from public.tasks where id in (select (s->>'task_id')::uuid from public.incoming_items i, jsonb_array_elements(i.suggestions) s where i.id = '${it.id}' and s->>'task_id' is not null)`);
      await sql(`delete from public.incoming_items where id = '${it.id}'`);
      await sql(`delete from public.wa_pending where key = 'tools:${QA_BOSS}'`);
    }
  });
  // «شوف الباقي» keeps the first list's numbers, and a typed number is that same task (reviewer, 10 Nov)
  await check('whatsapp', 'The tools list’s next page keeps its numbers, and «10» approves the task shown as 10', async () => {
    const tag = Date.now().toString(36);
    const sugs = Array.from({ length: 11 }, (_, k) => ({ title: `QA page ${tag} n${k + 1}`, short_title: `QA p${k + 1}`, owner_id: null, due_at: null, priority: 'medium', state: 'new', task_id: null, duplicate_of: null, confidence: 0.9, quote: '', description: null, definition_of_done: null, proof_required: 'none', budget: null, estimate_hours: null, requested_by: 'Saad QA', amends_earlier: false, owner_name: null, outside: false, asked_by_user: false, asked_of_user: true }));
    // «10» approves 10 and ignores the rest of the list: set the QA manager's other waiting items aside so only this
    // one is in the list, and put them back after (reviewer, 10 Nov)
    const aside = (await sql(`update public.incoming_items set status = 'nothing' where owner_id = '${QA_BOSS}' and status = 'new' returning id`)).map((r) => r.id);
    const [it] = await sql(`insert into public.incoming_items (owner_id, source, external_id, body, summary, status, suggestions, received_at)
      values ('${QA_BOSS}', 'gmail', 'qa-page-${tag}', 'QA', 'QA', 'new', '${JSON.stringify(sugs)}'::jsonb, now() + interval '1 minute') returning id`);
    try {
      const first = await wa('وش يحتاجني');
      const rows = first.find((m) => m.interactive?.type === 'list')?.interactive.action.sections.flatMap((s) => s.rows) ?? [];
      const moreRow = rows.find((r) => r.id.startsWith('tl:'));
      expect(rows.length === 10 && moreRow, `expected 9 rows + «شوف الباقي»: ${rows.map((r) => r.title).join(' | ').slice(0, 160)}`);
      const page = await fn('whatsapp', { simulate: { from: QA_PHONE, tap: moreRow.id } }, null, { 'x-cron-secret': secret });
      const rows2 = (page.sent ?? []).find((m) => m.interactive?.type === 'list')?.interactive.action.sections.flatMap((s) => s.rows) ?? [];
      const ten = rows2.find((r) => r.title.startsWith('10.'));
      expect(ten && ten.id === `tc:${it.id}:9`, `the next page's «10.» isn't the 10th task: ${rows2.map((r) => `${r.title}=${r.id}`).join(' | ').slice(0, 160)}`);
      await wa('10');
      const [row] = await sql(`select suggestions->9->>'state' s9, suggestions->8->>'state' s8 from public.incoming_items where id = '${it.id}'`);
      // «10» = approve the 10th, ignore the rest of the list (as the list says)
      expect(row.s9 === 'accepted' && row.s8 === 'ignored', `«10» approved the wrong one (9th: ${row.s8}, 10th: ${row.s9})`);
      return 'page 2 starts at 10, and «10» is that task';
    } finally {
      await sql(`delete from public.tasks where id in (select (s->>'task_id')::uuid from public.incoming_items i, jsonb_array_elements(i.suggestions) s where i.id = '${it.id}' and s->>'task_id' is not null)`);
      await sql(`delete from public.incoming_items where id = '${it.id}'`);
      await sql(`delete from public.wa_pending where key = 'tools:${QA_BOSS}'`);
      if (aside.length) await sql(`update public.incoming_items set status = 'new' where id in (${aside.map((x) => `'${x}'`).join(',')})`);
    }
  });
  // Nouran, 10 Nov: «جاوب» on a due date sent nothing — two quick dates fell on the same Sunday, and WhatsApp refuses
  // repeated button ids. Read as the person: the date buttons arrive, all different
  await check('whatsapp', '«جاوب» on a due date always sends the date buttons, never two of the same', async () => {
    const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA due buttons', '${QA_FAISAL}', '${QA_BOSS}', 'in_progress') returning id`);
    try {
      const r = await fn('whatsapp', { simulate: { from: QA_PHONE, tap: `da:${t.id}:due` } }, null, { 'x-cron-secret': secret });
      const ids = (r.sent ?? []).flatMap((m) => m.interactive?.action?.buttons ?? []).map((b) => b.reply.id);
      expect(ids.length >= 2, `no date buttons: ${texts(r.sent ?? []).slice(0, 120)}`);
      expect(new Set(ids).size === ids.length, `repeated buttons: ${ids.join(' ')}`);
      return `${ids.length} different dates`;
    } finally {
      await sql(`delete from public.wa_pending where key = 'da:${QA_BOSS}'`);
      await sql(`delete from public.tasks where id = '${t.id}'`);
    }
  });
  // The owner, 10 Nov: "Is it only 1 needs me or 23?" — the midday report said «1 تحتاجك» (30 tools tasks counted as one
  // line) and «وش يحتاجني» a tap later said «فيه 23 شي يحتاجك». The same number, from the same list.
  await check('whatsapp', 'The report’s “need you” number is what «وش يحتاجني» lists', async () => {
    const r = await fn('daily-summary', { test: true, kind: 'midday', dry: true }, JWT);
    if (r.skipped) return `no report today (${r.skipped})`;
    const inReport = /(\d+) تحتاجك|(\d+) need you/.exec(r.preview ?? '');
    expect(inReport, `no “need you” number in the report: ${(r.preview ?? '').slice(0, 120)}`);
    const msgs = await wa('وش يحتاجني');
    // only the first reply holds the count (the late-team lines after it have numbers of their own — reviewer, 10 Nov)
    const first = texts(msgs.slice(0, 1));
    // (one «يحتاجك», testers first: «عندك N تنتظرك»)
    const listed = /عندك (\d+) تنتظرك/.exec(first)?.[1] ?? /فيه (\d+)/.exec(first)?.[1] ?? (/شي واحد/.test(first) ? '1' : /شيئين/.test(first) ? '2' : /ما فيه شي|ما فيه قرار ينتظرك/.test(first) ? '0' : null);
    expect(listed !== null, `«وش يحتاجني» gave no count: ${first.slice(0, 120)}`);
    expect(Number(inReport[1] ?? inReport[2]) === Number(listed), `report says ${inReport[1] ?? inReport[2]}, «وش يحتاجني» lists ${listed}`);
    return `${listed} in both`;
  });
  // «ما فيه ميزانية» after «✍️ جاوب» on a budget question closes it without a budget (reviewer, 10 Nov: the Arabic
  // never matched and was saved as the budget)
  for (const [answer, isNone] of [['ما فيه ميزانية', true], ['ما فيها شي', true], ['لا تتجاوز 5000', false], ['No more than 5000', false]])
  await check('whatsapp', isNone ? `«${answer}» closes a budget question without saving a budget` : `«${answer}» is saved as the budget, not read as none`, async () => {
    const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA no budget', '${QA_FAISAL}', '${QA_BOSS}', 'in_progress') returning id`);
    try {
      // the question as ask_task_detail writes it (Faisal's login may be on another seat after the delete/restore cases)
      await sql(`insert into public.alerts (profile_id, kind, task_id, subject_id, title, body, title_ar, body_ar, dedupe_key)
                 values ('${QA_BOSS}', 'detail_asked', '${t.id}', '${QA_FAISAL}', 'Faisal asks about the budget', '"QA no budget": add the budget', 'يسأل فيصل عن الميزانية', '«QA no budget»: أضف الميزانية', 'ask:${t.id}:budget:${new Date().toISOString().slice(0, 10)}')
                 on conflict (dedupe_key) do nothing`);
      await sql(`insert into public.wa_pending (key, profile_id, body, created_at) values ('da:${QA_BOSS}', '${QA_BOSS}', '{"task_id":"${t.id}","what":"budget"}', now())
                 on conflict (key) do update set body = excluded.body, created_at = now()`);
      const msgs = await wa(answer);
      const [row] = await sql(`select budget from public.tasks where id = '${t.id}'`);
      if (isNone) expect(!row.budget, `saved «${row.budget}» as the budget`);
      else expect(/5000/.test(row.budget ?? ''), `the budget wasn’t saved: «${row.budget ?? 'nothing'}» · ${texts(msgs).slice(0, 80)}`);
      const [open] = await sql(`select id from public.alerts where profile_id = '${QA_BOSS}' and kind = 'detail_asked' and task_id = '${t.id}' and read_at is null`);
      expect(!open, `the question still waits: ${texts(msgs).slice(0, 120)}`);
      return texts(msgs).slice(0, 70);
    } finally {
      await sql(`delete from public.wa_pending where key = 'da:${QA_BOSS}'`);
      await sql(`delete from public.alerts where task_id = '${t.id}'`);
      await sql(`delete from public.activity_log where task_id = '${t.id}'`);
      await sql(`delete from public.tasks where id = '${t.id}'`);
    }
  });
  await sql(`update public.profiles set phone = null where id = '${QA_BOSS}'`);
}

// ─── 4. screens ───────────────────────────────────────────────────────────────
const ROUTES = [
  '/', '/38-tasks', '/04-decisions', '/17-summaries', '/18-alerts', '/39-team', '/40-objectives', '/42-incoming', '/44-more',
  '/50-whats-new', '/53-profile', '/54-saree3', '/56-overview', '/58-home-sections', '/59-ideas', '/60-wishlist', '/61-build-team',
  '/16-dashboard', '/32-receipt', '/settings', '/security', '/48-invite', '/12-sources', '/03-autopilot', '/09-reverse-followup',
  '/64-shortcuts',
];
const NOISE = /favicon|DevTools|Download the React DevTools|expo-notifications|push token|Intercom|posthog|ResizeObserver|Unable to resolve host|net::ERR|Failed to load resource/i;

// a leftover web server from an earlier run holds the port and answers nothing; close it first
function freePort(port) {
  const r = spawnSync('netstat', ['-ano'], { encoding: 'utf8', shell: true });
  const pids = new Set(
    (r.stdout ?? '')
      .split('\n')
      .filter((l) => l.includes(`:${port} `) && l.includes('LISTENING'))
      .map((l) => l.trim().split(' ').filter(Boolean).pop()),
  );
  for (const pid of pids) if (pid && pid !== '0') spawnSync('taskkill', ['/pid', pid, '/T', '/F'], { shell: true });
  return pids.size;
}

/** the web app starts with the run (owner, 20 Nov: QA too long): it builds while the server checks run, and its
 *  bundle is asked for once it answers, so the first screen doesn't wait for the build */
function startWeb() {
  freePort(8099);
  const web = { log: '', exited: null, t0: Date.now() };
  web.proc = spawn('npx', ['expo', 'start', '--web', '--port', '8099', '--offline'], {
    cwd: ROOT,
    shell: true,
    env: { ...process.env, NODE_OPTIONS: '--use-system-ca', BROWSER: 'none', CI: '1' },
  });
  web.proc.stdout.on('data', (d) => (web.log += d));
  web.proc.stderr.on('data', (d) => (web.log += d));
  web.proc.on('exit', (c) => (web.exited = c));
  web.ready = (async () => {
    for (;;) {
      try {
        const r = await fetch('http://localhost:8099');
        if (r.ok) {
          // warm the bundle in the background (a failed warm-up changes nothing: the browser asks again)
          const src = (await r.text()).match(/<script[^>]+src="([^"]+)"/)?.[1];
          if (src) fetch(new URL(src, 'http://localhost:8099')).then((b) => b.arrayBuffer()).catch(() => {});
          return true;
        }
      } catch {
        // not up yet
      }
      if (web.exited !== null || Date.now() - web.t0 > 240_000) return false;
      await new Promise((r) => setTimeout(r, 2000));
    }
  })();
  return web;
}

async function screens() {
  // the run can take over an hour, longer than one sign-in lasts (QA, 2 Dec 2026: «Not signed in» at the end)
  if (JWT) JWT = await signIn();
  let browser;
  const web = early.web ?? startWeb();
  const server = web.proc;
  try {
    if (!(await web.ready)) throw new Error(`web app didn't start:\n${web.log.slice(-800)}`);
    const { chromium } = await import('playwright');
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'ar' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && !NOISE.test(m.text()) && errors.push(m.text()));
    // requests to our server: a dropped one shows as net::ERR_…, a hung one as «no answer from the network» (blip)
    const ours = (r) => r.url().includes('.supabase.co/');
    const inFlight = new Map();
    page.on('request', (r) => ours(r) && r.method() !== 'OPTIONS' && inFlight.set(r, Date.now()));
    page.on('requestfinished', (r) => inFlight.delete(r));
    // kept apart from `errors`: a page.goto cancels requests (net::ERR_ABORTED), which must not fail other checks;
    // only the idea check reads this list (reviewer, 12 Nov)
    const netErrors = [];
    page.on('requestfailed', (r) => {
      inFlight.delete(r);
      const why = r.failure()?.errorText ?? 'net::ERR_UNKNOWN';
      if (ours(r) && why !== 'net::ERR_ABORTED') netErrors.push(`request failed: ${why} ${r.method()} ${new URL(r.url()).pathname}`);
    });
    const hung = () =>
      [...inFlight]
        .filter(([, at]) => Date.now() - at > 10_000)
        .map(([r]) => `no answer from the network: ${r.method()} ${new URL(r.url()).pathname}`);

    /** loaded AND quiet: no request of ours open for a second, no spinner on screen (a progress BAR stays: it has no aria-valuemax); never "a text appeared" (late errors
     *  would slip by). At most `max` */
    const settled = async (max = 9000) => {
      const t0 = Date.now();
      let quietSince = 0;
      await page.waitForTimeout(700);
      while (Date.now() - t0 < max) {
        const busy = inFlight.size > 0 || (await page.evaluate(() => !!document.querySelector('[role="progressbar"][aria-valuemax]') || (document.body.innerText ?? '').trim().length < 20).catch(() => true));
        if (busy) quietSince = 0;
        else if (!quietSince) quietSince = Date.now();
        else if (Date.now() - quietSince >= 1000) return;
        await page.waitForTimeout(150);
      }
    };
    await check('screens', 'Sign in with the test link', async () => {
      const token = await qaLinkToken();
      await page.goto(`http://localhost:8099/join?t=${token}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
      await page.waitForFunction(() => !location.pathname.startsWith('/join'), null, { timeout: 180_000 }).catch(async (e) => {
        const body = await page.evaluate(() => document.body.innerText).catch(() => '');
        throw new Error(`${e.message} · web app ${web.exited === null ? 'still running' : 'exited ' + web.exited} · page: ${body.slice(0, 200)} · log: ${web.log.slice(-600)}`);
      });
      await page.waitForTimeout(4000);
      return page.url();
    });

    // signed out, every screen is just the sign-in page and would pass for the wrong reason
    if (!results.at(-1).pass) throw new Error('not signed in, so the screens were not checked');

    // the owner, 5 Nov: "Text in Arabic should be rtl and English ltr" (Arabic sat on the left of every screen)
    await check('screens', 'Arabic reads from the right, an English sentence from the left', async () => {
      await page.goto('http://localhost:8099/42-incoming', { waitUntil: 'domcontentloaded', timeout: 120_000 });
      await page.waitForTimeout(3500);
      const lines = await page.evaluate(() => {
        const out = { ar: null };
        for (const el of document.querySelectorAll('div[dir], div')) {
          const text = el.childElementCount ? '' : (el.textContent ?? '').trim();
          if (text.length < 12 || !/[\u0600-\u06FF]/.test(text)) continue;
          const s = getComputedStyle(el);
          out.ar = { text: text.slice(0, 30), direction: s.direction, align: s.textAlign };
          break;
        }
        return out;
      });
      expect(lines.ar, 'no Arabic line found on the screen');
      expect(lines.ar.direction === 'rtl', `«${lines.ar.text}» is ${lines.ar.direction}`);
      expect(!['left'].includes(lines.ar.align), `«${lines.ar.text}» is aligned ${lines.ar.align}`);
      return lines.ar.text;
    });

    // the owner's screenshot, 5 Nov: "Empty button and I don't know what to do". White label, and the gradient behind
    // it didn't paint on the phone; a main button must have a solid colour of its own under the gradient.
    await check('screens', 'A task’s main button keeps its label readable', async () => {
      const [other] = await sql(`select id from public.profiles where account_id = '${QA_ACCOUNT}' and id <> '${QA_BOSS}' and status = 'active' limit 1`);
      const [task] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA main button', '${QA_BOSS}', '${other.id}', 'assigned') returning id`);
      try {
        await page.goto(`http://localhost:8099/14-task-detail?id=${task.id}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
        // (the QA boss is an admin: his Done closes it, «خلصتها، قفّلها»; anyone else's sends it, «خلصتها، أرسلها»)
        const button = page.getByRole('button', { name: /خلصتها، (أرسلها|قفّلها)|Done, (send it|close it)/ });
        await button.waitFor({ timeout: 30_000 });
        const under = await button.evaluate((el) => getComputedStyle(el.firstElementChild).backgroundColor);
        expect(!['transparent', 'rgba(0, 0, 0, 0)'].includes(under), `nothing solid under the white label (${under})`);
        // owner, 9 Nov (N2): the doer also asks for more time or comments, in their own words, right from the page
        const bar = await page.evaluate(() => document.body.innerText);
        expect(/أبي وقت أكثر/.test(bar) && /أكتب تعليق/.test(bar) && /عدّلها بالكلام/.test(bar), 'the doer has no «أبي وقت أكثر» / «أكتب تعليق» / «عدّلها بالكلام»');
        await page.getByRole('button', { name: 'أبي وقت أكثر' }).click();
        await page.getByText('الموعد الجديد:').waitFor({ timeout: 5_000 });
        return under;
      } finally {
        await sql(`delete from public.tasks where id = '${task.id}'`);
      }
    });

    // The owner, 9 Nov: "if task already done so let the user finish it from this page, not assign then transfer it to
    // the tasks page then approve it"
    await check('flows', 'Decisions: «خلصت أصلاً» closes the task from the card', async () => {
      // Arabic text throughout: an English title gets translated on screen and can't be found again
      const [task] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('مهمة فحص منتهية', null, '${QA_BOSS}', 'draft') returning id`);
      await sql(`insert into public.decisions (task_id, manager_id, type, title, title_ar, recommendation, recommendation_ar) values ('${task.id}', '${QA_BOSS}', 'reassignment', '«مهمة فحص منتهية» للحين بدون مسؤول', '«مهمة فحص منتهية» للحين بدون مسؤول', 'عطها أحد', 'عطها أحد')`);
      try {
        await page.goto('http://localhost:8099/04-decisions', { waitUntil: 'domcontentloaded', timeout: 120_000 });
        // (the title is shown in the reader's language: «QA already done» can read «تم عمل الـ QA»)
        await page.getByText(/مهمة فحص منتهية/).first().waitFor({ timeout: 30_000 }).catch(async (e) => {
          await page.screenshot({ path: join(OUT, 'flow_already_done.png'), fullPage: true });
          throw new Error(`${e.message.split('\n')[0]} · page: ${(await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 300)}`);
        });
        // the header (owner, 9 Nov, option 1): «القرارات · N», one line, no "follow-ups saved" pills (waits for its
        // number: «يحتاجك» shows it only once its list is in)
        await page.getByText(/(القرارات|يحتاجك) · [\d٠-٩]+/).first().waitFor({ timeout: 20_000 }).catch(() => {});
        const head = await page.evaluate(() => document.body.innerText);
        // («ملاحقات» is still on each card's chip; the old header's own pills were «دقيقة ·» and «بس N قرارات»)
        // («يحتاجك · N» once one_needs_you is on for this seat, owner, 11 Nov)
        expect(/(القرارات|يحتاجك) · /.test(head) && !/دقيقة · /.test(head) && !/بس \d+ قرار/.test(head), 'the old Decisions header is still there');
        await page.getByRole('button', { name: '✓ خلصت أصلاً' }).first().click();
        await page.waitForTimeout(4000);
        const [after] = await sql(`select status, owner_id from public.tasks where id = '${task.id}'`);
        expect(after.status === 'done', `the task is ${after.status}, not done`);
        return 'closed from the card';
      } finally {
        await sql(`delete from public.decisions where task_id = '${task.id}'; delete from public.tasks where id = '${task.id}'`);
      }
    });

    // The owner, 9 Nov: "why many tasks with no assignee, from where you get it" — a task from a tool says who sent it
    await check('screens', 'A task from email says who sent it, not «لسه ما أحد»', async () => {
      const [task] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, source, external_from) values ('QA from sender', '${QA_BOSS}', '${QA_BOSS}', 'assigned', 'email', 'QA Sender') returning id`);
      try {
        await page.goto(`http://localhost:8099/14-task-detail?id=${task.id}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await page.getByText('QA Sender · إيميل').first().waitFor({ timeout: 30_000 });
        return 'QA Sender · إيميل';
      } finally {
        await sql(`delete from public.tasks where id = '${task.id}'`);
      }
    });

    // Nouran, 9 Nov (N20): "add a tab under المهام called يحتاجك… her questions, the due date ask and the refusal didn't
    // show on the manager's side"
    await check('screens', 'Tasks opens on «يحتاجك» with what waits on you', async () => {
      const [doer] = await sql(`select id from public.profiles where account_id = '${QA_ACCOUNT}' and id <> '${QA_BOSS}' and status = 'active' order by full_name limit 1`);
      const [task] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA needs you review', '${doer.id}', '${QA_BOSS}', 'submitted') returning id`);
      try {
        await page.goto('http://localhost:8099/38-tasks', { waitUntil: 'domcontentloaded', timeout: 120_000 });
        // a manager with one «يحتاجك» (owner, 11 Nov): Tasks has one line «N تحتاجك» that opens the «يحتاجك» tab
        const line = page.getByText(/[\d٠-٩]+ (أشياء|شي) (تحتاجك|يحتاجك)|شي واحد يحتاجك|شيئين يحتاجونك/).first();
        // the number shows only once the shared list is in (QA, 12 Nov): wait for it rather than a fixed 4 s
        await line.waitFor({ timeout: 20_000 }).catch(() => {});
        if (await line.isVisible().catch(() => false)) await line.click();
        await page.getByText('QA needs you review').first().waitFor({ timeout: 30_000 }).catch(async (e) => {
          throw new Error(`${e.message.split('\n')[0]} · page: ${(await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 300)}`);
        });
        const text = await page.evaluate(() => document.body.innerText);
        expect(/يحتاجك/.test(text) && /تنتظر اعتمادك/.test(text), 'no «يحتاجك» with the review waiting');
        return 'review waiting, on its row';
      } finally {
        await sql(`delete from public.tasks where id = '${task.id}'`);
      }
    });

    // Nouran, 9 Nov (N16): "tab تنتظر منهم is showing a task that is pending, but unclickable"
    await check('screens', '«تنتظر منهم» cards open their task', async () => {
      const src = readFileSync(new URL('../../app/09-reverse-followup.tsx', import.meta.url), 'utf8');
      const card = src.slice(src.indexOf('function WaitCard('));
      expect(/<Pressable[\s\S]{0,200}14-task-detail[\s\S]{0,80}item\.taskId/.test(card), 'a waiting card still can’t be tapped');
      return 'tap opens the task';
    });

    // Nouran, 9 Nov (N13): "when I am in the chat and click on المهام it redirects to an empty screen". A list Saree3
    // opened on a few tasks (?ids=) stuck to the tab.
    await check('screens', 'The Tasks tab opens fresh, not on an old filtered list', async () => {
      await page.goto('http://localhost:8099/38-tasks?ids=00000000-0000-4000-8000-000000000000', { waitUntil: 'domcontentloaded', timeout: 120_000 });
      await page.getByRole('tab', { name: 'المهام' }).first().waitFor({ timeout: 30_000 });
      await page.getByRole('tab', { name: 'المهام' }).first().click();
      await page.waitForTimeout(1500);
      expect(!/ids=/.test(page.url()), `still filtered after tapping the tab (${page.url()})`);
      return 'fresh';
    });

    // Nouran, 9 Nov (N4): "I tried the busy flow, it wrote auto reply from the AI, I want to be able to write in my own
    // words". Her words go to whoever gave the task.
    await check('flows', 'Busy: your own reason reaches whoever gave the task', async () => {
      const [giver] = await sql(`select id from public.profiles where account_id = '${QA_ACCOUNT}' and id <> '${QA_BOSS}' and status = 'active' order by full_name limit 1`);
      const [task] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA busy words', '${QA_BOSS}', '${giver.id}', 'assigned') returning id`);
      const words = 'عندي تسليم كبير هالأسبوع، أبدأ فيها الأحد';
      try {
        await page.goto(`http://localhost:8099/08-pushback?task=${task.id}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await page.getByRole('button', { name: /مشغول، خلني أبلّغه/ }).click({ timeout: 30_000 });
        // N5 (owner, 9 Nov): the 3 fixed design tiles ("30 s", "awkward talks", "protected") don't make sense: gone
        // («إحراج» is also in the subtitle «قل "لا" بدون إحراج»: look for the tiles' own words)
        expect(!/حميت |30 ث\b|\n\s*وتعتذر\s*\n/.test(await page.evaluate(() => document.body.innerText)), 'the 3 design tiles are still on the Busy screen');
        await page.getByLabel('السبب بكلامك…').fill(words);
        await page.getByRole('button', { name: /^أرسل$/ }).click();
        await page.waitForTimeout(2500);
        const [d] = await sql(`select manager_id, recommendation_reason from public.decisions where task_id = '${task.id}'`);
        expect(d, 'no request was saved');
        expect(d.manager_id === giver.id, 'it went to someone other than whoever gave the task');
        expect(d.recommendation_reason === words, `sent «${d.recommendation_reason}», not her words`);
        return 'her words, to the giver';
      } finally {
        await sql(`delete from public.decisions where task_id = '${task.id}'; delete from public.tasks where id = '${task.id}'`);
      }
    });

    // the owner, 2 Dec 2026, on the super admin's Home: "Where is logout or home", and «الخميس» broke onto two lines. The QA
    // manager's own profile is answered as a super admin's in this page only (nothing is saved), on a 360 px phone.
    await check('screens', 'The super admin’s Home has a gear to Settings and sign out, and one-line day names (360 px)', async () => {
      const asSuper = async (r) => {
        const res = await r.fetch();
        const j = await res.json().catch(() => null);
        if (!j || Array.isArray(j) || !j.role) return r.fulfill({ response: res });
        return r.fulfill({ response: res, json: { ...j, role: 'super_admin' } });
      };
      // another origin: without these the page refuses the answer, and its first (OPTIONS) request too
      const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info, content-profile, accept-profile, prefer, x-supabase-api-version' };
      // the app puts an invisible right-to-left mark before Arabic and a no-break space after it
      const only = (text) => new RegExp(`^[\\s\\u200f]*${text}\\s*$`);
      let broken = false;
      const numbers = (r) =>
        r.request().method() === 'OPTIONS'
          ? r.fulfill({ status: 204, headers: CORS })
          : broken
          ? r.fulfill({ status: 500, headers: CORS, json: { message: 'QA' } })
          : r.fulfill({
              headers: CORS,
              json: {
                at: new Date().toISOString(),
                totals: { companies: 17, new_companies_7d: 2, idle_companies_7d: 14, active: 31, invited: 16, tasks_7d: 194, tasks_prev_7d: 24, open: 320, late: 67 },
                per_day: ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'].map((day, i) => ({ day, n: [7, 0, 3, 83, 21, 13, 67][i] })),
                companies: [],
                health: { alerts: 1, pushed: 1, wa_sent: 1, wa_failed: 0, reports: 1, jobs_run: 1, jobs_failed: 0 },
              },
            });
      const profiles = /\/rest\/v1\/profiles\?/;
      await page.setViewportSize({ width: 360, height: 800 });
      await page.route(profiles, asSuper);
      await page.route('**/rest/v1/rpc/system_overview', numbers);
      try {
        await page.goto('http://localhost:8099/01-home', { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await page.getByText('لوحة النظام').first().waitFor({ timeout: 60_000 });
        await page
          .getByText(only('الخميس'))
          .first()
          .waitFor({ timeout: 30_000 })
          .catch(async () => expect(false, `no chart on screen: ${(await page.evaluate(() => document.body.innerText)).slice(0, 300)}`));
        const gear = page.getByRole('button', { name: 'افتح الإعدادات', exact: true }).first();
        const box = await gear.boundingBox();
        expect(box && box.width >= 44 && box.x >= 0 && box.x + box.width <= 360, `gear at ${JSON.stringify(box)}`);
        const title = await page.getByText('لوحة النظام').first().boundingBox();
        expect(title.height < 40 && title.x + title.width <= 360, `the title is cut or wrapped: ${JSON.stringify(title)}`);
        for (const d of ['الخميس', 'الجمعة', 'السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'اليوم']) {
          const l = page.getByText(only(d)).last();
          const m = await l.evaluate((e) => ({ h: e.getBoundingClientRect().height, cut: e.scrollWidth > e.clientWidth + 1 }));
          expect(m.h < 22 && !m.cut, `«${d}»: ${JSON.stringify(m)}`);
        }
        if (process.env.QA_SHOT) await page.screenshot({ path: process.env.QA_SHOT });
        await gear.click();
        await page.getByText(only('تسجيل خروج')).first().waitFor({ timeout: 30_000 });
        // and when the numbers fail
        broken = true;
        await page.goto('http://localhost:8099/01-home', { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await page.getByText('لوحة النظام').first().waitFor({ timeout: 60_000 });
        await page.getByText('ما قدرت أجيب الأرقام').first().waitFor({ timeout: 60_000 });
        expect(await page.getByRole('button', { name: 'افتح الإعدادات', exact: true }).first().isVisible(), 'no gear when the numbers fail');
        return 'gear, sign out, one line each';
      } finally {
        await page.unroute(profiles, asSuper);
        await page.unroute('**/rest/v1/rpc/system_overview', numbers);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto('http://localhost:8099/01-home', { waitUntil: 'domcontentloaded', timeout: 120_000 });
      }
    });

    // the owner, 5 Nov: "Everything takes time to be applied". The card sat on a spinner through every save; it must
    // answer the tap at once and only come back if the save fails (the save is held, then refused: nothing changes).
    await check('screens', 'A decision answers the tap at once, and comes back if the save fails', async () => {
      await page.goto('http://localhost:8099/04-decisions', { waitUntil: 'domcontentloaded', timeout: 120_000 });
      const approve = page.getByRole('button', { name: 'وافق', exact: true });
      await approve.first().waitFor({ timeout: 30_000 });
      const before = await approve.count();
      const held = async (r) => {
        if (r.request().method() !== 'PATCH') return r.continue();
        await new Promise((done) => setTimeout(done, 3000));
        return r.abort();
      };
      await page.route('**/rest/v1/decisions*', held);
      try {
        await approve.first().click();
        await page.waitForTimeout(600);
        // the spinner also hides the buttons, so only the finished line proves it answered
        // 3.00c (owner, 2 Dec): with «اللي خلص، يختفي» on, the card answers with «… أحفظها» and keeps its place until saved
        const answered = (await page.getByText('تمام ·').first().isVisible()) || (await page.getByText('… أحفظها').first().isVisible());
        expect(answered, '0.6s after the tap the card is still waiting');
        await page.getByText(/ما مشت|ما انحفظت/).first().waitFor({ timeout: 15_000 });
        await page.waitForTimeout(300);
        expect((await approve.count()) === before, 'the save failed but the card did not come back');
        return 'instant, and back on failure';
      } finally {
        await page.unroute('**/rest/v1/decisions*', held);
      }
    });

    // the owner, 8 Nov: "In Google meet sync let's group every meeting tasks under one section group with mention of the
    // meeting title and attendees then tasks to everyone" (design/examples/meeting-group.png, approved)
    await check('screens', 'A meeting’s tasks show under its title, attendees and each person', async () => {
      const body = [
        'Google Meet meeting: QA weekly deliverables (2026-11-08T11:07:09Z → 2026-11-08T11:29:36Z)',
        'Organiser: Ahmed QA',
        'Invited: Meeting Room - QA (5), Ahmed QA, mbadawy.qa@gmail.com',
        'Lines are "speaker: words". Whoever asks someone to do something is who assigned it.',
        '',
        'Ahmed QA: The content plan and the newsletter this week.',
        'Mohamed Badawy: OK.',
      ].join('\n');
      const sug = (title, owner) =>
        `jsonb_build_object('title', '${title}', 'owner_id', ${owner ? `'${owner}'` : 'null'}, 'owner_name', ${owner ? 'null' : `'Mohamed Badawy'`}, 'outside', ${!owner}, 'state', 'new', 'confidence', 0.8, 'priority', 'medium', 'quote', 'x', 'task_id', null, 'duplicate_of', null, 'due_at', null, 'definition_of_done', null, 'estimate_hours', null)`;
      const [item] = await sql(`insert into public.incoming_items (owner_id, source, external_id, sender, subject, received_at, body, status, suggestions)
        values ('${QA_BOSS}', 'meet', 'qa-meet-group', 'Ahmed QA', 'QA weekly deliverables', now(), '${body.replace(/'/g, "''")}', 'new',
          jsonb_build_array(${sug('QA content plan')}, ${sug('QA newsletter')}, ${sug('QA approve budget', QA_BOSS)})) returning id`);
      try {
        // the messages themselves are on each tool's own page
        await page.goto('http://localhost:8099/55-tool?tool=meet', { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await page.getByText('QA weekly deliverables').first().waitFor({ timeout: 30_000 }).catch(async () => {
          throw new Error(`not on the Meet page: ${(await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 300)}`);
        });
        const text = await page.evaluate(() => document.body.innerText);
        expect(/Mohamed Badawy/.test(text), 'the attendee isn’t shown');
        expect(/أضف كل مهام الاجتماع/.test(text), 'no “add all the meeting’s tasks”');
        expect(/مو في فريقك/.test(text), 'the person outside the team isn’t marked');
        // the owner, 8 Nov: "Add assignee near each task and also from whom"
        const tos = await page.getByRole('button', { name: /^إلى/ }).count();
        expect(tos >= 3, `${tos} of 3 meeting tasks show who they're for`);
        return 'grouped by person';
      } finally {
        await sql(`delete from public.incoming_items where id = '${item.id}'`);
      }
    });

    // the owner, 8 Nov: "make it clear from where task came and to whom assigned... and make it easy to change". He
    // picked option A: a "من … ← إلى …" row on the task page, "إلى" tappable, and the same line in the Tasks list
    await check('screens', 'A task shows who it’s from and who it’s for, and “to” can be changed', async () => {
      const [other] = await sql(`select id, full_name_ar, full_name from public.profiles where account_id = '${QA_ACCOUNT}' and id <> '${QA_BOSS}' and status = 'active' order by full_name limit 1`);
      const [task] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('QA from to', '${other.id}', '${QA_BOSS}', 'assigned') returning id`);
      try {
        await page.goto(`http://localhost:8099/14-task-detail?id=${task.id}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
        const to = page.getByRole('button', { name: /^إلى/ });
        await to.waitFor({ timeout: 30_000 });
        // the sections need who you are and the team, which can arrive a moment after the boxes
        await page.getByText('الحالة الآن').first().waitFor({ timeout: 20_000 }).catch(() => {});
        await page.waitForTimeout(1500);
        const text = await page.evaluate(() => document.body.innerText);
        const name = (other.full_name_ar || other.full_name).split(' ')[0];
        expect(/من\s/.test(text) && text.includes(name), `no clear "from … to ${name}" on the page`);
        // the owner, 8 Nov: "one for current state and if any action required to be in different section"; and the
        // steps only on a tap ("make these steps by clicking on a button not auto")
        expect(/مطلوب منك/.test(text) && /أضف الموعد/.test(text), 'no «مطلوب منك» with «أضف الموعد» for the one who gave it (no due date)');
        // owner, 8 Nov: "Budget should be optional"
        expect(!/أضف الميزانية|حدد الميزانية/.test(text), 'the task asks for a budget');
        expect(/الحالة الآن/.test(text), 'no «الحالة الآن» section');
        await page.waitForTimeout(3000);
        const later = await page.evaluate(() => document.body.innerText);
        expect(!/لو عليّ، أقسّمها كذا/.test(later) && /خلني أقسّمها/.test(later), 'steps were suggested without a tap');
        // owner, 9 Nov: "خليني اقسمها, let's make it optional" (one white row with ✕; gone for this task after ✕)
        await page.getByRole('button', { name: 'ما أحتاجها' }).click();
        await page.waitForTimeout(500);
        expect(!/خلني أقسّمها/.test(await page.evaluate(() => document.body.innerText)), '✕ did not hide «خلني أقسّمها»');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await to.waitFor({ timeout: 30_000 });
        await page.waitForTimeout(2500);
        const after = await page.evaluate(() => document.body.innerText);
        expect(!/خلني أقسّمها/.test(after), '«خلني أقسّمها» came back after ✕');
        // owner, 9 Nov (N2): whoever gave it closes or cancels it from the page; the chat button says what it does
        expect(/قفّلها، خلصت/.test(after) && /ألغها/.test(after) && /عدّلها بالكلام/.test(after), 'the giver has no «قفّلها» / «ألغها» / «عدّلها بالكلام»');
        await to.click();
        await page.getByText('مين يسويها؟').waitFor({ timeout: 10_000 });
        // someone else's task: on the Team tab
        await page.goto('http://localhost:8099/38-tasks?filter=team', { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await page.getByText('QA from to').first().waitFor({ timeout: 30_000 }).catch(async () => {
          await page.screenshot({ path: join(OUT, 'flow_from_to_list.png') });
          throw new Error(`not in the list: ${(await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 300)}`);
        });
        const row = await page.evaluate(() => document.body.innerText);
        expect(new RegExp(`إلى ${name}`).test(row), 'the Tasks list doesn’t say who it’s for');
        return `to ${name}, changeable`;
      } finally {
        await sql(`delete from public.tasks where id = '${task.id}'`);
      }
    });
    // the owner, 8 Nov, on a task found in a chat: "Here also should be from and to option"
    await check('screens', 'A task found in a message shows from → to, and “to” can be changed', async () => {
      const [item] = await sql(`insert into public.incoming_items (owner_id, source, external_id, sender, subject, received_at, body, status, suggestions)
        values ('${QA_BOSS}', 'gmail', 'qa-found-from-to', 'Faisal QA', 'QA found from to', now(), 'From: Faisal QA <qa-faisal@qa.muntej.test>\n\nPlease send the price list', 'new',
          jsonb_build_array(jsonb_build_object('title', 'QA send the price list', 'owner_id', '${QA_BOSS}', 'requested_by', 'Faisal QA', 'state', 'new', 'confidence', 0.8, 'priority', 'medium', 'quote', 'x', 'task_id', null, 'duplicate_of', null, 'due_at', null, 'definition_of_done', null, 'estimate_hours', null))) returning id`);
      try {
        await page.goto('http://localhost:8099/55-tool?tool=gmail', { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await page.getByText('QA send the price list').first().waitFor({ timeout: 30_000 });
        const to = page.getByRole('button', { name: /^إلى/ }).first();
        await to.waitFor({ timeout: 10_000 });
        // "you" needs your profile, which can land a moment after the team's names
        await page.getByRole('button', { name: /^إلى أنت/ }).first().waitFor({ timeout: 15_000 }).catch(() => {});
        const text = await page.evaluate(() => document.body.innerText);
        if (!(/Faisal QA/.test(text) && /أنت/.test(text))) await page.screenshot({ path: join(OUT, 'found_from_to.png') });
        expect(/Faisal QA/.test(text) && /أنت/.test(text), 'no «من Faisal QA ← إلى أنت»');
        await to.click();
        await page.getByText('مين يسويها؟').first().waitFor({ timeout: 10_000 });
        return 'from Faisal → to you, changeable';
      } finally {
        await sql(`delete from public.incoming_items where id = '${item.id}'`);
      }
    });

    // The owner's screenshots, 8 Nov ("approve or reject one by one … emails out of the company domain apart") and 11 Dec
    // ("45 big cards", Sherouk added with no email, Nouranemira under herself): short rows with a tick, «علّم الكل», a
    // person with no email is asked for one before being added, «هذا نفس …؟» first, outside people apart
    await check('screens', 'People from your mail: tick rows, «علّم الكل», no email asks first, «هذا نفس …؟», outside apart', async () => {
      const person = (ref, name, email, outside, extra = '') =>
        `jsonb_build_object('ref','${ref}','full_name','${name}','full_name_ar',null,'title',null,'email',${email ? `'${email}'` : 'null'},'phone',null,'department',null,'manager_ref',null,'manager_id',null,'existing_id',null,'role','employee','confidence',0.7,'unsure',${email ? "'[]'::jsonb" : "'[\"email\"]'::jsonb"},'skip',${outside},'outside',${outside}${email && !extra ? ",'is_new',true" : ''}${extra})`;
      const [d] = await sql(`insert into public.team_drafts (account_id, created_by, source, people, company_name, result)
        values ((select account_id from public.profiles where id = '${QA_BOSS}'), '${QA_BOSS}', 'mail',
          jsonb_build_array(${person('m1', 'QA Inside Person', 'inside@qa.muntej.test', false)}, ${person('m5', 'QA Inside Two', 'inside2@qa.muntej.test', false)},
            ${person('m3', 'QA Chat Person', null, false)},
            ${person('m4', 'QA Twin Person', 'faisalqa@qa-home.test', false, `,'maybe',jsonb_build_array(jsonb_build_object('id','a0000000-0000-4000-b000-000000000011','name','Faisal QA'))`)},
            ${person('m2', 'QA Client Person', 'buyer@client-co.test', true)}), null, '{"directory":"off"}'::jsonb) returning id`);
      try {
        await page.goto(`http://localhost:8099/62-team-review?id=${d.id}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await page.getByText('QA Inside Person').first().waitFor({ timeout: 30_000 });
        const text = await page.evaluate(() => document.body.innerText);
        expect(/من برّا شركتك/.test(text), 'no «من برّا شركتك» section');
        expect(!/أضفه QA/.test(text), 'still a big «أضفه» card per person');
        const box = (name) => page.getByRole('checkbox', { name: new RegExp(`^${name}`) });
        // «علّم الكل» ticks the two plain colleagues, not the ones that need an answer
        await page.getByText('علّم كل اللي من شركتك').first().click();
        await page.waitForFunction(() => document.querySelectorAll('[role=checkbox][aria-checked=true]').length === 2, null, { timeout: 10_000 }).catch(async () => {
          await page.screenshot({ path: join(OUT, 'mail_review_failed.png') });
          const boxes = await page.evaluate(() => [...document.querySelectorAll('[role=checkbox]')].map((e) => `${(e.getAttribute('aria-label') ?? '').slice(0, 20)}=${e.getAttribute('aria-checked')}`));
          throw new Error(`«علّم الكل» didn't tick the two: ${boxes.join(' | ') || 'no checkbox rows'}`);
        });
        expect((await box('QA Chat Person').getAttribute('aria-checked')) !== 'true', '«علّم الكل» added the person with no email');
        // no email: asked for one, and the typed mobile adds them
        await box('QA Chat Person').click();
        await page.getByText(/عشان أوصل QA Chat Person/).first().waitFor({ timeout: 10_000 });
        await page.getByRole('textbox').last().fill('0500000917');
        await page.getByText('أضفه وأرسل له الدعوة').last().click();
        await page.waitForFunction(() => [...document.querySelectorAll('[role=checkbox]')].some((e) => /^QA Chat Person/.test(e.getAttribute('aria-label') ?? '') && e.getAttribute('aria-checked') === 'true'), null, { timeout: 10_000 });
        // an address that spells a teammate's name: «هذا نفس …؟» before anything
        await box('QA Twin Person').click();
        await page.getByText(/هذا نفس «Faisal QA»/).last().waitFor({ timeout: 10_000 });
        await page.getByText('✓ إيه، نفسه').last().click();
        await page.getByText(/نفس Faisal QA/).first().waitFor({ timeout: 10_000 });
        expect((await box('QA Client Person').getAttribute('aria-checked')) !== 'true', 'the outside client was ticked');
        await page.screenshot({ path: join(OUT, 'mail_review.png') });
        return '«علّم الكل» 2, no-email asked then added, twin «نفس», outside apart';
      } finally {
        await sql(`delete from public.team_drafts where id = '${d.id}'`);
      }
    });

    // The owner's screenshot, 11 Dec (Team, «بالانتظار»): «انبلّغ في التطبيق» said nothing, 148 tasks sat with someone who
    // hadn't joined, «ورّني إياهم» opened everyone waiting. Each waiting person says what happened and when, the tasks
    // waiting for them and one button; the card names the one it can't reach and opens them.
    await check('screens', 'Team: a waiting person says what happened, when, the tasks waiting, and one button', async () => {
      const [w] = await sql(`insert into public.profiles (account_id, full_name, email, role, manager_id, status) values ('${QA_ACCOUNT}', 'QA Waiting Person', 'qa-waiting@qa.muntej.test', 'employee', '${QA_BOSS}', 'pending') returning id`);
      const [u] = await sql(`insert into public.profiles (account_id, full_name, role, manager_id, status) values ('${QA_ACCOUNT}', 'QA Unreachable Person', 'employee', '${QA_BOSS}', 'pending') returning id`);
      await sql(`insert into public.invites (account_id, profile_id, channel, token_hash, status) values ('${QA_ACCOUNT}', '${w.id}', 'email', md5(random()::text), 'sent');
        insert into public.tasks (title, owner_id, assigner_id, status) values ('QA waiting 1', '${w.id}', '${QA_BOSS}', 'assigned'), ('QA waiting 2', '${w.id}', '${QA_BOSS}', 'assigned');`);
      try {
        await page.goto('http://localhost:8099/39-team', { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await page.getByText('QA Waiting Person').first().waitFor({ timeout: 30_000 });
        await page.getByText(/انرسلت له دعوة بالإيميل · .+ · ما فتحها/).first().waitFor({ timeout: 15_000 });
        // the button and the card need your profile, which can land a moment after the list: wait for both, then read
        await page.getByRole('button', { name: /^ذكّره QA Waiting Person/ }).first().waitFor({ timeout: 15_000 }).catch(async () => {
          await page.screenshot({ path: join(OUT, 'team_waiting_failed.png') });
          throw new Error('no «ذكّره» on the waiting person');
        });
        await page.getByText(/ما عندي جوال ولا إيميل لـ/).first().waitFor({ timeout: 15_000 });
        expect((await page.getByRole('button', { name: /^ذكّره QA Waiting Person/ }).count()) === 1, 'not exactly one «ذكّره» on the waiting person');
        const text = await page.evaluate(() => document.body.innerText);
        expect(/مهمتين تنتظره يدخل/.test(text), 'no «مهمتين تنتظره يدخل» on the waiting person');
        expect(!/انبلّغ في التطبيق|ما أقدر أوصله\b/.test(text), 'an old state word is still shown');
        // the card names the one it can't reach and opens them, not the whole waiting list
        expect(/QA Unreachable Person/.test(text.split('\n').filter((l) => /ما عندي جوال ولا إيميل لـ/.test(l)).join(' ')), 'the card doesn’t name who it can’t reach');
        await page.getByText(/أضف رقم QA Unreachable Person/).first().click();
        await page.getByText('شارك رابط الدخول').first().waitFor({ timeout: 10_000 });
        await page.screenshot({ path: join(OUT, 'team_waiting.png') });
        return 'line with the date, «مهمتين تنتظره يدخل», «ذكّره», the card opens the one person';
      } finally {
        await sql(`delete from public.tasks where owner_id in ('${w.id}', '${u.id}'); delete from public.invites where profile_id in ('${w.id}', '${u.id}'); delete from public.profiles where id in ('${w.id}', '${u.id}')`);
      }
    });

    // The owner's screenshots, 8 Nov: "Asked to make task completed and design crashed". On Android the Undo button under
    // the card grew down into a screen-tall empty pill and the cards drew over other messages: a chat button made to share
    // a row (flex: 1) stood in a column. The web doesn't show it, so the source is read: every chat button under another
    // one must be `stacked`.
    await check('screens', 'Chat buttons stacked one under another don’t stretch (Android)', async () => {
      const bad = [];
      for (const f of ['TaskCard.tsx', 'ActionCards.tsx', 'OrgProposalCard.tsx', 'ObjectiveProposalCard.tsx']) {
        const lines = readFileSync(new URL(`../../src/features/chat/${f}`, import.meta.url), 'utf8').split('\n');
        lines.forEach((l, i) => {
          if (!/<CardButton\b/.test(l)) return;
          let k = i - 1;
          while (k >= 0 && !/<View\b/.test(lines[k])) k--;
          const inRow = k >= 0 && /flexDirection: 'row'/.test(lines[k]);
          const stacked = /<CardButton\s+stacked\b/.test(l) || (/<CardButton\s*$/.test(l) && /^\s*stacked\b/.test(lines[i + 1] ?? ''));
          if (!inRow && !stacked) bad.push(`${f}:${i + 1}`);
        });
      }
      expect(!bad.length, `a chat button in a column isn't stacked: ${bad.join(', ')}`);
      return 'every column button is stacked';
    });

    for (const route of ROUTES)
      await check('screens', `Open ${route}`, async () => {
        errors.length = 0;
        inFlight.clear();
        await page.goto(`http://localhost:8099${route}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await settled();
        const text = await page.evaluate(() => document.body.innerText || '');
        const name = route === '/' ? 'home' : route.replace(/^\//, '').replace(/\//g, '_');
        await page.screenshot({ path: join(OUT, `${name}.png`) });
        expect(!/Something went wrong|Unexpected error|undefined is not|Cannot read propert|Unmatched Route|This screen doesn't exist/i.test(text), `error on screen: ${text.match(/Something went wrong|Unexpected error|undefined is not[^\n]*|Cannot read propert[^\n]*|Unmatched Route|This screen doesn't exist/i)?.[0]}`);
        expect(text.replace(/\s+/g, '').length > 40, 'blank screen');
        expect(!/\{\{\w+\}\}|undefined|NaN/.test(text), `raw text on screen: ${text.match(/\{\{\w+\}\}|undefined|NaN/)?.[0]}`);
        expect(!errors.length, errors.slice(0, 3).join('\n'));
        return 'ok';
      });

    // Hindi is a choice, not the default (owner, 5 Nov): the main screens in it, then back to Arabic for the flows below
    await page.evaluate(() => localStorage.setItem('muntej.language', 'hi'));
    for (const route of ['/01-home', '/38-tasks', '/04-decisions', '/18-alerts', '/17-summaries', '/39-team', '/53-profile', '/settings'])
      await check('hindi', `Open ${route} in Hindi`, async () => {
        errors.length = 0;
        inFlight.clear();
        await page.goto(`http://localhost:8099${route}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await settled(12_000);
        const text = await page.evaluate(() => document.body.innerText || '');
        await page.screenshot({ path: join(OUT, `hi_${route.replace(/^\//, '')}.png`) });
        expect(!/Something went wrong|Unexpected error|undefined is not|Cannot read propert|Unmatched Route/i.test(text), `error on screen: ${text.slice(0, 200)}`);
        expect(!/\{\{\w+\}\}|undefined|NaN/.test(text), `raw text on screen: ${text.match(/\{\{\w+\}\}|undefined|NaN/)?.[0]}`);
        const hindi = text.match(/[\u0900-\u097F]/g)?.length ?? 0;
        expect(hindi >= 30, `only ${hindi} Hindi letters on screen: ${text.slice(0, 160)}`);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(wide <= 1, `the page is ${wide}px too wide`);
        expect(!errors.length, errors.slice(0, 3).join('\n'));
        return `${hindi} Hindi letters`;
      });
    await page.evaluate(() => localStorage.setItem('muntej.language', 'ar'));
    await page.goto('http://localhost:8099/01-home', { waitUntil: 'domcontentloaded', timeout: 120_000 });
    await page.waitForTimeout(3000);

    await check('flows', 'Build a team → Review → edit a person', async () => {
      errors.length = 0;
      await page.goto('http://localhost:8099/61-build-team', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2500);
      await page.getByText('اكتبها أو الصق قائمة').first().click();
      await page.getByPlaceholder(/اكتب مين يتبع مين/).fill('عندنا هند مديرة المالية وتحتها بدر وجود');
      await page.getByRole('button', { name: /اقرأها/ }).click();
      await page.waitForURL(/62-team-review/, { timeout: 90_000 });
      await page.waitForTimeout(2500);
      await page.screenshot({ path: join(OUT, 'flow_review.png') });
      await page.getByRole('button', { name: /تعديل/ }).first().click();
      await page.waitForTimeout(800);
      expect(await page.getByText('المسمى الوظيفي').first().isVisible(), 'edit fields did not open');
      await page.screenshot({ path: join(OUT, 'flow_review_edit.png') });
      expect(!errors.length, errors.slice(0, 3).join('\n'));
      return 'tree + inline edit work';
    });
    // Nouran, 10 Nov: "I still don't see my definition of done on the UI … I can't answer the definition of done or see
    // that question on the task itself". Read the task page as the giver: the details as words, the question bar
    await check('flows', 'A task shows its definition of done, and the giver sees the question with «جاوب»', async () => {
      const tag = Date.now().toString(36);
      const [t] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, definition_of_done) values ('QA details ${tag}', 'a0000000-0000-4000-b000-000000000011', '${QA_BOSS}', 'in_progress', 'QA done when signed ${tag}') returning id`);
      await sql(`insert into public.alerts (profile_id, kind, task_id, subject_id, title, body, title_ar, body_ar, dedupe_key)
        values ('${QA_BOSS}', 'detail_asked', '${t.id}', 'a0000000-0000-4000-b000-000000000011', 'asks', 'x', 'يسأل', 'x', 'ask:${t.id}:due:${new Date().toISOString().slice(0, 10)}')`);
      try {
        await page.goto(`http://localhost:8099/14-task-detail?id=${t.id}`, { waitUntil: 'domcontentloaded' });
        await page.getByText(`QA done when signed ${tag}`).waitFor({ timeout: 25_000 });
        await page.getByText(/يسأل عن الموعد/).waitFor({ timeout: 10_000 });
        await page.getByRole('button', { name: 'جاوب' }).first().waitFor({ timeout: 5_000 });
        await page.screenshot({ path: join(OUT, 'flow_task_details.png') });
        return 'definition of done shown; question bar with «جاوب»';
      } finally {
        await sql(`delete from public.alerts where task_id = '${t.id}'`);
        await sql(`delete from public.tasks where id = '${t.id}'`);
      }
    });
    // The owner, 11 Nov: "I have many of the tasks should be approved… if I went to the page of the decisions, I have
    // nothing there". Read as the manager: finished work, a more-time request, a question and a cancel request all wait
    // on «يحتاجك», and the tab title, the Tasks line and WhatsApp's «عندك N تنتظرك» say the same N
    await check('flows', '«يحتاجك» holds everything waiting on you, and the tab, Tasks and WhatsApp show one number', async () => {
      const tag = Date.now().toString(36);
      const FA = 'a0000000-0000-4000-b000-000000000011';
      const made = [];
      for (const [title, status] of [[`فحص يحتاجك مراجعة ${tag}`, 'submitted'], [`فحص يحتاجك وقت ${tag}`, 'in_progress'], [`فحص يحتاجك سؤال ${tag}`, 'in_progress'], [`فحص يحتاجك إلغاء ${tag}`, 'in_progress']])
        made.push((await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('${title}', '${FA}', '${QA_BOSS}', '${status}') returning id`))[0].id);
      await sql(`insert into public.decisions (task_id, manager_id, requested_by, type, title, status) values ('${made[1]}', '${QA_BOSS}', '${FA}', 'extension_request', 'QA nyou more time ${tag}', 'pending')`);
      // every branch of the scope (reviewer, 11 Nov): finished work someone ELSE gave, with a review round naming the
      // manager; and a comment
      const AB = 'a0000000-0000-4000-b000-000000000012';
      made.push((await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('فحص يحتاجك معطي ثاني ${tag}', '${FA}', '${AB}', 'submitted') returning id`))[0].id);
      await sql(`insert into public.reviews (task_id, round, submitted_by, reviewer_id) values ('${made[4]}', 1, '${FA}', '${QA_BOSS}')`);
      made.push((await sql(`insert into public.tasks (title, owner_id, assigner_id, status) values ('فحص يحتاجك تعليق ${tag}', '${FA}', '${QA_BOSS}', 'in_progress') returning id`))[0].id);
      await sql(`insert into public.alerts (profile_id, kind, task_id, subject_id, title, body, title_ar, body_ar, dedupe_key) values
        ('${QA_BOSS}', 'detail_asked', '${made[2]}', '${FA}', 'asks', 'x', 'يسأل عن الموعد', 'x', 'ask:${made[2]}:due:${tag}'),
        ('${QA_BOSS}', 'cancel_asked', '${made[3]}', '${FA}', 'cancel?', '', 'تلغيها؟ ${tag}', '', 'cancel_ask:${made[3]}:${FA}'),
        ('${QA_BOSS}', 'task_comment', '${made[5]}', '${FA}', 'comment', 'x', 'تعليق ${tag}', 'x', 'qa-nyou-c-${tag}')`);
      // the manager's own task due today: «ومهامك اليوم» on WhatsApp, never in the number
      // (due later TODAY in Riyadh: "in an hour" after 11 pm is tomorrow, and the check failed at night — QA, 20 Nov)
      made.push((await sql(`insert into public.tasks (title, owner_id, assigner_id, status, due_at) values ('فحص يحتاجك مهمتي ${tag}', '${QA_BOSS}', '${QA_BOSS}', 'assigned', ${TODAY_LATER}) returning id`))[0].id);
      try {
        await page.goto('http://localhost:8099/04-decisions', { waitUntil: 'domcontentloaded' });
        const title = page.getByText(/يحتاجك · [\d٠-٩]+/).first();
        await title.waitFor({ timeout: 25_000 });
        await page.getByText(`فحص يحتاجك مراجعة ${tag}`).first().waitFor({ timeout: 15_000 });
        await page.getByText(`فحص يحتاجك إلغاء ${tag}`).first().waitFor({ timeout: 10_000 });
        const toN = (s) =>
          /شي واحد|^وحدة/.test(s) ? 1 : /شيئين|ثنتين/.test(s) ? 2 : Number((s.match(/[\d٠-٩]+/)?.[0] ?? '').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)));
        await page.getByText(`فحص يحتاجك معطي ثاني ${tag}`).first().waitFor({ timeout: 10_000 });
        const n = toN(await title.innerText());
        expect(n >= 6, `«يحتاجك» counts ${n}, it should hold at least the 6 made here`);
        const body = await page.evaluate(() => document.body.innerText);
        expect(!/ما فيه شي ينتظرك/.test(body), '«ما فيه شي ينتظرك» shows while things wait');
        // the tab badge carries the same number
        const badge = await page.getByRole('tab', { name: 'يحتاجك' }).innerText().catch(() => '');
        expect(toN(badge) === n, `the tab badge says «${badge}», the screen says ${n}`);
        await page.screenshot({ path: join(OUT, 'flow_needs_you.png') });
        // the Tasks line says the same
        await page.goto('http://localhost:8099/38-tasks', { waitUntil: 'domcontentloaded' });
        const line = page.getByText(/[\d٠-٩]+ (أشياء|شي) (تحتاجك|يحتاجك)|شي واحد يحتاجك|شيئين يحتاجونك/).first();
        await line.waitFor({ timeout: 20_000 }).catch(async (e) => {
          await page.screenshot({ path: join(OUT, 'flow_needs_tasks_failed.png'), fullPage: true });
          throw new Error(`${e.message.split('\n')[0]} · page: ${(await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 300)}`);
        });
        expect(toN(await line.innerText()) === n, `Tasks says «${await line.innerText()}», the tab says ${n}`);
        // Home's card too
        await page.goto('http://localhost:8099/01-home', { waitUntil: 'domcontentloaded' });
        const home = page.getByText(/يحتاجك · [\d٠-٩]+/).first();
        await home.waitFor({ timeout: 25_000 });
        expect(toN(await home.innerText()) === n, `Home says «${await home.innerText()}», the tab says ${n}`);
        // and the midday report
        const rep = await fn('daily-summary', { test: true, kind: 'midday', dry: true }, JWT);
        const inRep = /(\d+) تحتاجك/.exec(rep.preview ?? '');
        // (a skipped report would pass without comparing: it must be there — reviewer, 11 Nov)
        expect(!rep.skipped, `no midday report to compare (${rep.skipped})`);
        expect(inRep && Number(inRep[1]) === n, `the report says «${(rep.preview ?? '').slice(0, 80)}», the app says ${n}`);
        // and WhatsApp's opening line
        const [{ s: secret }] = await sql("select decrypted_secret as s from vault.decrypted_secrets where name='cron_secret'");
        // (the QA number on the manager for this step: outside the WhatsApp checks it has none — put back after)
        const [{ phone: hadPhone }] = await sql(`select phone from public.profiles where id = '${QA_BOSS}'`);
        await sql(`update public.profiles set phone = '${QA_PHONE}' where id = '${QA_BOSS}'`);
        const sent = await fn('whatsapp', { simulate: { from: QA_PHONE, text: 'وش يحتاجني' } }, null, { 'x-cron-secret': secret })
          .then((r) => r.sent ?? [])
          .finally(() => sql(`update public.profiles set phone = ${hadPhone ? `'${hadPhone}'` : 'null'} where id = '${QA_BOSS}'`));
        const said = sent.map((m) => m.text?.body ?? m.interactive?.body?.text ?? '').join(' | ');
        const opening = said.match(/عندك\s+([\d٠-٩]+)\s+تنتظرك/)?.[1] ?? (/فيه شي واحد ينتظرك/.test(said) ? '1' : null);
        expect(opening && toN(opening) === n, `WhatsApp says «${said.slice(0, 80)}», the app says ${n}`);
        // your own task due today still comes, after, and not in the number
        // (the first 3 by due date: another of today's tasks may come before this one)
        expect(/ومهامك اليوم/.test(said) && JSON.stringify(sent).includes('h:done:'), `no «ومهامك اليوم» with your own task: ${said.slice(-120)}`);
        return `one number everywhere: ${n}`;
      } finally {
        await sql(`delete from public.alerts where task_id in (${made.map((x) => `'${x}'`).join(',')})`);
        await sql(`delete from public.reviews where task_id in (${made.map((x) => `'${x}'`).join(',')})`);
        await sql(`delete from public.decisions where task_id in (${made.map((x) => `'${x}'`).join(',')})`);
        await sql(`delete from public.tasks where id in (${made.map((x) => `'${x}'`).join(',')})`);
      }
    });
    await check('flows', 'Send an idea', async () => {
      errors.length = 0;
      netErrors.length = 0;
      inFlight.clear();
      await page.goto('http://localhost:8099/59-ideas', { waitUntil: 'domcontentloaded' });
      // wait for the box itself (a fixed wait sometimes typed before the screen was ready: the text was lost)
      const box = page.getByPlaceholder(/وش اللي يخلي منتج أحسن لك/);
      await box.waitFor({ timeout: 30_000 });
      await page.waitForTimeout(800);
      // typed key by key: fill() can set the box without the app seeing it (it then sent an empty idea and failed)
      await box.click();
      await box.pressSequentially('فكرة من الاختبار الآلي', { delay: 15 });
      await page.getByRole('button', { name: 'أرسل' }).click();
      await page.getByText(/وصلت، شكرًا لك/).waitFor({ timeout: 20_000 }).catch(async (e) => {
        await page.screenshot({ path: join(OUT, 'flow_idea_failed.png'), fullPage: true });
        const stuck = hung();
        // let a hung request end here (up to 40 s), so its late «Failed to fetch» can't land in the next check
        for (let i = 0; i < 40 && [...inFlight.keys()].some((r) => r.method() === 'POST'); i++) await page.waitForTimeout(1000);
        // still open: end it here, so its abort and late error belong to this check, not Customize Home
        await page.goto('about:blank').catch(() => {});
        inFlight.clear();
        errors.unshift(...stuck, ...netErrors);
        // the page's own errors too, so the cause shows next time (it failed several runs while the server check passed)
        throw new Error(`${e.message.split('\n')[0]} · errors: ${errors.slice(0, 3).join(' | ').slice(0, 300) || 'none'} · page: ${(await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 200)}`);
      });
      await page.screenshot({ path: join(OUT, 'flow_idea.png') });
      return 'sent and thanked';
    });
    // owner, 2 Dec 2026: "I need to open new chat for new subject"
    await check('flows', 'Chat: ＋ starts clean, «محادثاتي» opens the old one', async () => {
      errors.length = 0;
      const c = randomUUID();
      const word = `QA chat ${Date.now().toString(36)}`;
      await sql(`insert into public.chats (id, profile_id) values ('${c}', '${QA_BOSS}'); insert into public.chat_messages (profile_id, chat_id, role, content) values ('${QA_BOSS}', '${c}', 'user', '${word}')`);
      try {
        await page.goto('http://localhost:8099/02-capture?mode=text', { waitUntil: 'domcontentloaded' });
        await page.getByText(word).first().waitFor({ timeout: 25_000 });
        await page.getByLabel('محادثة جديدة', { exact: true }).first().click();
        await page.getByText('كمّل آخر محادثة', { exact: false }).first().waitFor({ timeout: 10_000 });
        await page.getByLabel(/^محادثاتي/).first().click();
        await page.waitForTimeout(1500);
        await page.getByText(word).last().click();
        await page.getByText('هلا', { exact: false }).first().waitFor({ state: 'detached', timeout: 10_000 });
        expect(!errors.length, errors.slice(0, 3).join('\n'));
        return 'new, then back';
      } finally {
        await sql(`delete from public.chats where id = '${c}'`);
      }
    });
    await check('flows', 'Customize Home: preview and switch', async () => {
      errors.length = 0;
      await page.goto('http://localhost:8099/58-home-sections', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2500);
      await page.getByRole('button', { name: 'كل اللي يحتاجك' }).first().click();
      await page.getByText('أضفها للرئيسية').waitFor({ timeout: 10_000 });
      await page.screenshot({ path: join(OUT, 'flow_customize_preview.png') });
      expect(!errors.length, errors.slice(0, 3).join('\n'));
      return 'preview opens';
    });
    // owner, 19 Nov: "not urgent for me to see what Saree3 is doing": Home's Saree3 card has no «اللي عيني عليه عنك»
    // list, even with a late team task; that task is still in Tasks
    await check('flows', 'Home shows no «اللي عيني عليه عنك» list; the late task is still in Tasks', async () => {
      const tag = Date.now().toString(36);
      const FA = 'a0000000-0000-4000-b000-000000000011';
      const [late] = await sql(`insert into public.tasks (title, owner_id, assigner_id, status, due_at) values ('QA watched late ${tag}', '${FA}', '${QA_BOSS}', 'in_progress', now() - interval '3 days') returning id`);
      try {
        await page.goto('http://localhost:8099/01-home', { waitUntil: 'domcontentloaded' });
        await page.getByText('من سريع').first().waitFor({ timeout: 20_000 });
        await page.waitForTimeout(2500);
        const body = await page.evaluate(() => document.body.innerText);
        expect(!/اللي عيني عليه عنك/.test(body), 'Home still shows «اللي عيني عليه عنك»');
        // the removed list's own line («متأخرة: <title>», radarStrings `late`); Saree3's one-line status in the header may
        // still name the most urgent task, which is not the list (QA, 20 Nov)
        expect(!new RegExp(`متأخرة:\\s*\\u2068?QA watched late ${tag}`).test(body), 'the late task is listed on Home as «متأخرة: …»');
        await page.screenshot({ path: join(OUT, 'flow_home_no_watch.png') });
        // the same link What's new's "Show me" opens (FEATURE_PLACES.team_risks)
        await page.goto('http://localhost:8099/38-tasks?filter=late', { waitUntil: 'domcontentloaded' });
        await page.getByText(`QA watched late ${tag}`).first().waitFor({ timeout: 20_000 });
        return 'not on Home, still in Tasks → Late';
      } finally {
        await sql(`delete from public.tasks where id = '${late.id}'`);
      }
    });
    // owner, 20 Nov: "many icons in home page … like android user experience … open only selected one", then "Both
    // options in saree3 settings and the side bar one to be closed and opened easily" (R158): no shortcut row on Home;
    // one tap on the side tab opens your shortcuts, the same tab closes them; "From Saree3" in Settings → no tab
    await check('flows', 'Your shortcuts: one tap opens the side panel, one tap closes it; From Saree3 hides the tab', async () => {
      // on screen = inside the 390 px viewport (Playwright counts an off-screen element as "visible"); read from the DOM
      // so a closed panel (aria-hidden) is found too
      const box = (label) =>
        page.evaluate((l) => {
          const el = [...document.querySelectorAll(`[aria-label="${l}"]`)].at(-1);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.x, width: r.width, y: r.y, height: r.height };
        }, label);
      const onScreen = (b) => !!b && b.width > 0 && b.x + b.width > 1 && b.x < 389 && b.y < 844 && b.y + b.height > 0;
      await sql(`update public.app_prefs set saree3 = coalesce(saree3, '{}'::jsonb) - 'launcher' - 'shortcuts' where profile_id = '${QA_BOSS}'`);
      try {
        await page.goto('http://localhost:8099/01-home', { waitUntil: 'domcontentloaded' });
        await page.getByText('من سريع').first().waitFor({ timeout: 20_000 });
        // the old shortcut row (Your week · Team · tools · More tiles) is gone from Home
        // (its last tile was the «المزيد» link; the panel's own is «كل شي»)
        const oldRow = await page.evaluate(() => document.querySelectorAll('[role="link"][aria-label="المزيد"]').length);
        expect(!oldRow, 'the old shortcut row is still on Home');
        const tab = page.getByRole('button', { name: 'اختصاراتك', exact: true });
        await tab.waitFor({ timeout: 20_000 });
        expect(!onScreen(await box('اختر اختصاراتك')), 'the panel is open before the tab was tapped');
        await tab.click();
        await page.waitForTimeout(700);
        expect(onScreen(await box('اختر اختصاراتك')), 'one tap on the tab did not open the panel');
        expect(onScreen(await box('كل شي')), '«كل شي» is not in the open panel');
        await page.screenshot({ path: join(OUT, 'flow_shortcuts_open.png') });
        await page.getByRole('button', { name: 'سكّر الاختصارات' }).last().click();
        await page.waitForTimeout(700);
        expect(!onScreen(await box('اختر اختصاراتك')), 'one tap on the tab did not close the panel');
        // Settings → From Saree3: the tab leaves Home, and a tap on Saree3 opens the same places, a second tap closes them
        await page.goto('http://localhost:8099/settings', { waitUntil: 'domcontentloaded' });
        await page.getByRole('radio', { name: 'من سريع', exact: true }).click({ timeout: 20_000 });
        await page.waitForTimeout(1500);
        await page.screenshot({ path: join(OUT, 'flow_shortcuts_setting.png') });
        await page.goto('http://localhost:8099/01-home', { waitUntil: 'domcontentloaded' });
        await page.getByText('من سريع').first().waitFor({ timeout: 20_000 });
        await page.waitForTimeout(1500);
        expect(!(await tab.count()), 'the side tab still shows with «From Saree3» chosen');
        const [{ launcher }] = await sql(`select saree3->>'launcher' as launcher from public.app_prefs where profile_id = '${QA_BOSS}'`);
        expect(launcher === 'saree3', `the choice was not saved (${launcher})`);
        const saree3 = page.getByRole('button', { name: /^سريع/ }).last();
        await saree3.click();
        await page.waitForTimeout(800);
        expect(onScreen(await box('كل شي')), 'a tap on Saree3 did not open your shortcuts');
        expect(onScreen(await box('عدّل')), '«عدّل» is not reachable in Saree3’s list');
        await page.screenshot({ path: join(OUT, 'flow_shortcuts_saree3.png') });
        await saree3.click({ force: true });
        await page.waitForTimeout(800);
        expect(!onScreen(await box('كل شي')), 'a second tap on Saree3 did not close your shortcuts');
        return 'no old row; tab opens and closes; From Saree3 saved, tab gone, Saree3 opens and closes them';
      } finally {
        await sql(`update public.app_prefs set saree3 = coalesce(saree3, '{}'::jsonb) - 'launcher' - 'shortcuts' where profile_id = '${QA_BOSS}'`);
      }
    });
  } catch (e) {
    bad('screens', 'Screen run', e?.message ?? e);
  } finally {
    await browser?.close().catch(() => {});
    server.kill();
    spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { shell: true });
  }
}

// ─── run ──────────────────────────────────────────────────────────────────────
expect(TOKEN, 'SUPABASE_ACCESS_TOKEN is not set (the same user env var db-apply uses)');
// the slow builds start now and work while the server checks wait on the AI; their checks read them at the end
const UI_AREAS = ['screens', 'flows', 'hindi'];
const uiNeeded = !noUi && (want('ui') || want('screens')) && !UI_AREAS.every((a) => reused.has(a));
if (uiNeeded) early.web = startWeb();
if (want('code') && !reused.has('code')) {
  early.tsc = runAsync('npx', ['tsc', '--noEmit']);
  early.deno = runAsync('npx', DENO_ARGS(), { cwd: join(ROOT, 'supabase', 'functions'), timeout: 900_000 });
  for (const [what, p] of [['tsc', early.tsc], ['deno', early.deno]])
    void p.then((r) => {
      if (r.code !== 0) early.broken = `${what} failed: ${(r.out ?? '').split('\n').filter((l) => /error|TS\d/i.test(l)).slice(0, 5).join(' · ').slice(0, 500) || (r.out ?? '').slice(-300)}`;
    });
}
// a throw outside any check (a setup query) stops the run: it's reported, the web app is closed, nothing is saved as
// green, and ship gives it no second try (reviewer, 20 Nov)
let crash = null;
try {
if (want('server') || want('ui') || want('screens') || want('cases') || want('invites') || want('tasks')) await server();
if (JWT && (want('server') || want('cases') || want('tasks'))) {
  await taskCases({ check, expect, fn, sql, jwt: JWT, jwtFor, rpc, insert, get, ids: { QA_ACCOUNT, QA_BOSS } });
  await dateCases({ check, expect, fn, sql, jwt: JWT, jwtFor, rpc, ids: { QA_ACCOUNT, QA_BOSS, QA_PHONE } });
  await lateCases({ check, expect, fn, sql, ids: { QA_ACCOUNT, QA_BOSS } });
  // the escalation matrix + snooze (backlog 3.00b): judged at a moment made from now, the same at any hour
  await escalationCases({ check, expect, fn, sql, rpc, jwtFor, ids: { QA_ACCOUNT, QA_BOSS } });
  await chatCases({ check, expect, fn, sql, rpc, jwt: JWT, ids: { QA_ACCOUNT, QA_BOSS, QA_PHONE } });
  await ownerCases({ check, expect, fn, sql, jwt: JWT, ids: { QA_BOSS } });
  await calendarCases({ check, expect, fn, sql, jwt: JWT, ids: { QA_ACCOUNT, QA_BOSS, QA_PHONE } });
  await doneEvidenceCases({ check, expect, fn, sql, rpc, get, jwt: JWT, jwtFor, ids: { QA_ACCOUNT, QA_BOSS } });
  // «✏️ عدّل المهمة» (owner, 7 Dec 2026): one path, one line to the doer, the doer can't edit, closed tasks don't change
  await taskEditCases({ check, expect, sql, rpc, insert, jwt: JWT, jwtFor, ids: { QA_ACCOUNT, QA_BOSS } });
  // «🙋 اطلبها من مديري» (owner, 8 Dec 2026): one request on the same task, his own answers move it, she hears back
  await askManagerCases({ check, expect, sql, rpc, fn, jwt: JWT, jwtFor, ids: { QA_ACCOUNT, QA_BOSS, QA_PHONE } });
  // «اللي خلص، يختفي» (backlog 3.00c, 8 Dec 2026): answered things leave, read wherever answered; your reply closes your ask
  await finishedLeavesCases({ check, expect, fn, sql, rpc, jwt: JWT, jwtFor, ids: { QA_ACCOUNT, QA_BOSS } });
}
if (JWT && (want('server') || want('cases') || want('invites'))) {
  await inviteCases({ check, expect, fn, sql, jwt: JWT, jwtFor, rpc, ids: { QA_ACCOUNT, QA_BOSS } });
}
if (JWT && (want('server') || want('cases'))) {
  const transcript = await cases({
    jwtFor,
    rpc,
    check,
    expect,
    fn,
    sql,
    jwt: JWT,
    ref: REF,
    token: TOKEN,
    ids: {
      QA_ACCOUNT,
      QA_BOSS,
      FAISAL: 'a0000000-0000-4000-b000-000000000011',
      ABDULLAH: 'a0000000-0000-4000-b000-000000000012',
      NOURA: 'a0000000-0000-4000-b000-000000000013',
      KHALID: 'a0000000-0000-4000-b000-000000000014',
      SAAD: 'a0000000-0000-4000-b000-000000000015',
    },
  }).catch((e) => (bad('cases', 'Real cases', e?.message ?? e), []));
  writeFileSync(join(OUT, 'chat-transcript.md'), transcript.join('\n\n'));
}
if (want('code')) await code();
if (uiNeeded) await screens();
} catch (e) {
  crash = String(e?.message ?? e);
  bad('run', 'QA run stopped', crash);
} finally {
  // screens() closes it too; once more for a run that never got there (taskkill on a closed one does nothing)
  if (early.web) spawnSync('taskkill', ['/pid', String(early.web.proc.pid), '/T', '/F'], { shell: true });
}

const failed = results.filter((r) => !r.pass && !WARN_ONLY.has(r.area));
const warned = results.filter((r) => !r.pass && WARN_ONLY.has(r.area));

// save what came out green (see «what already passed»): only from a clean tree (the commit is the code) and a whole run
// (not --only; a runner that crashed part-way saves nothing, its later checks never ran)
const crashed = !!crash || results.some((r) => !r.pass && ['Screen run', 'Real cases'].includes(r.name));
const ranAreas = [...new Set(results.map((r) => r.area))].filter((a) => !reused.has(a));
const failedAreas = [...new Set(failed.map((r) => r.area))];
// what failed on the first try, kept for the second try's report (R80: every check that passed only on a second try)
const firstFailed = second ? (state.last?.failed ?? []) : [];
if (clean && !only && !nameOnly && !crashed && !rest) {
  for (const a of ranAreas) {
    if (results.filter((r) => r.area === a).every((r) => r.pass)) {
      // an area that was all green before at "all" keeps "all" when this run only needed its core (same commit)
      const before = state.areas[a];
      const level = need(a) === 'all' || (before?.level === 'all' && before.commit === HEAD) ? 'all' : 'core';
      state.areas[a] = { commit: HEAD, at: new Date().toISOString(), level };
    } else delete state.areas[a];
  }
}
// the second-try streak, from clean whole runs only: an area that failed the first try and passed the second needed it
// once more in a row; one that passed its first try starts over (reviewer, 20 Nov: only the areas that failed count)
if (clean && !only && !nameOnly && !crashed) {
  const firstAreas = new Set(firstFailed.map((f) => f.area));
  for (const a of ranAreas) {
    if (failedAreas.includes(a)) continue;
    if (!second) state.streak[a] = 0;
    else if (firstAreas.has(a)) state.streak[a] = (state.streak[a] ?? 0) + 1;
  }
}
// a renamed or removed check is not «left» on every later run
const still = new Set([...skipped, ...reusedChecks].map((c) => `${c.area}|${c.name}`));
state.times = { ...Object.fromEntries(Object.entries(state.times ?? {}).filter(([k]) => only || crashed || still.has(k))), ...took };
state.last = {
  commit: HEAD,
  at: new Date().toISOString(),
  failedAreas,
  second,
  crashed,
  failed: failed.map((r) => ({ area: r.area, name: r.name, detail: r.detail.slice(0, 300) })),
};
writeFileSync(GREEN, JSON.stringify(state, null, 2) + '\n');
const lines = [
  `# Muntej QA — ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
  '',
  (failed.length ? `**${failed.length} failed** of ${results.length}` : `**All ${results.length - warned.length} passed** ✅`) +
    (warned.length ? ` · ⚠️ ${warned.length} need the owner's setup` : ''),
  '',
  // what this run left out, and why (owner, 11 Nov): core + what changed since the last test release, unless --full
  gate
    ? `Release gate: the core checks and the checks next to the ones added or edited since the last test release (${[...touchedSet].join(', ') || 'none'}) · ${skipped.length} other checks run in the background after the release.`
    : rest
      ? `Background run after the release: every check of what changed (${[...changedAreas].join(', ') || 'no area'}), the core ones again with the checks they set up for.`
      : full || !since
    ? 'Full run: every check.'
    : `Core + changed (${[...changedAreas].join(', ') || 'no area'}) since the last test release · ${skipped.length} other checks left out (run them with --full).`,
  ...(reused.size
    ? ['', `♻️ Already green, nothing changed since (${reusedChecks.length} checks not run again): ${[...reused].map(([a, r]) => `${a} @${r.commit.slice(0, 7)}`).join(' · ')}. Run with --fresh to repeat them.`]
    : []),
  ...(second
    ? [
        '',
        `🔁 Second try of only the areas that failed (${[...new Set(firstFailed.map((f) => f.area))].join(', ')}). The first try's report: qa-out/report-first-try.md. What failed the first time:`,
        ...firstFailed.map((f) => `- ${f.area} · ${f.name}: ${f.detail.replace(/\n/g, ' ').slice(0, 200)}`),
      ]
    : []),
  ...(secondTry.length ? ['', `⚠️ ${secondTry.length} passed only on the second try: ${secondTry.join(' · ')}`] : []),
  ...(skipped.length
    ? ['', '<details><summary>Left out this run</summary>', '', ...[...new Set(skipped.map((s) => s.area))].map((a) => `- **${a}**: ${skipped.filter((s) => s.area === a).map((s) => s.name).join(' · ')}`), '', '</details>']
    : []),
  '',
  '| | Area | Check | Detail |',
  '|---|---|---|---|',
  ...results.map((r) => `| ${r.pass ? '✅' : WARN_ONLY.has(r.area) ? '⚠️' : '❌'} | ${r.area} | ${r.name} | ${r.detail.replace(/\n/g, '<br>').replace(/\|/g, '/')} |`),
];
writeFileSync(join(OUT, rest ? 'report-background.md' : 'report.md'), lines.join('\n'));
console.log(lines.join('\n'));
console.log(`\nTook ${Math.round((Date.now() - RUN_STARTED) / 60_000)} min. Waiting on: ${Object.entries(spent).map(([k, [ms, n]]) => `${k} ${(ms / 60_000).toFixed(1)} min (${n})`).join(' · ')}`);
process.exit(failed.length ? 1 : 0);