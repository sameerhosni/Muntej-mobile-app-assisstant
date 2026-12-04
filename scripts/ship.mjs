// Muntej release in one step (owner, 27 Oct: "a lot of updates… waste of time to do all these actions every time"),
// tested before it goes live (owner, 6 Nov: "Let's create a new version for testing before going live and once updates
// approved we can go live").
//   npm run ship -- "what changed"            TEST: QA → database → server → app update to Muntej Test only → GitHub
//   npm run ship -- --live                    LIVE: the exact update that was tested → the store app; features on
//   npm run ship -- "what changed" --build    TEST, and a new Muntej Test app to install (native changes, or the first one)
//   npm run ship -- "what changed" --store    … and a Google Play bundle (.aab) from the same GitHub build
// Stops at the first failure.
// TEST releases everything since the last test (git tag `testing`, else `shipped`):
//   1. the work must be committed (nothing half-done goes out)
//   2. QA robot (scripts/qa/run.mjs --gate) must be all green: the core checks + the checks added or edited since the
//      last test release (owner, 4 Dec 2026: only the showstoppers block a test release); the other checks of what
//      changed run in the background after the release (qa-out/background.log); --live runs every check (--full) on exactly the tested code. An area already green on
//      unchanged code is reused, and a failed AI or browser area gets one second try of just that area (owner, 20 Nov)
//   3. new supabase/migrations are applied (scripts/db-apply.ps1)
//   4. edge functions whose code changed are type-checked and deployed (a change in _shared deploys every function
//      that imports it). There is one server for everyone: a new feature waits behind features.testing (only testers
//      see it) until --live
//   5. app code changed → over-the-air update to the preview channel only (the Muntej Test app); its update group is
//      kept in scripts/release/testing.json for --live
//   6. logs it under Done in docs/BACKLOG.md as "In testing" (its own commit)
//   7. push to GitHub; --build tags android-test-<version>-<n> (the Muntej Test APK), --store android-production-…
//   8. moves the `testing` tag here
// LIVE (--live): republishes that same update group to the production channel (nothing is rebuilt, so the store app
// gets exactly what was tested), turns on every feature in testing, logs "Live", moves `shipped` to `testing`, pushes.
// Needs: SUPABASE_ACCESS_TOKEN and EXPO_TOKEN (user env vars), GitHub sign-in already saved on this PC.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const REF = 'katwiedukkvssuxbjbqf';
const TESTING = join(ROOT, 'scripts', 'release', 'testing.json');
const args = process.argv.slice(2);
const live = args.includes('--live');
const store = args.includes('--store');
const build = store || args.includes('--build');
const message = args.filter((a) => !a.startsWith('--')).join(' ').trim();

// the company network re-signs HTTPS: every child (supabase, eas, node) needs the system certificates
const ENV = { ...process.env, NODE_OPTIONS: '--use-system-ca' };
const userEnv = (name) =>
  process.env[name] ||
  spawnSync('powershell', ['-NoProfile', '-Command', `[Environment]::GetEnvironmentVariable('${name}','User')`], { encoding: 'utf8' }).stdout.trim();

const say = (s) => console.log(`\n▶ ${s}`);
const fail = (s) => {
  console.error(`\n✖ ${s}\nNothing after this step was released.`);
  process.exit(1);
};
function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { cwd: ROOT, env: ENV, shell: true, encoding: 'utf8', stdio: opts.quiet ? 'pipe' : 'inherit', ...opts });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
const git = (...a) => run('git', a, { quiet: true }).out.trim();
/** QA, with one second try (owner, 20 Nov: "Loooooong time for testing"): when only AI-judged or browser areas failed,
 *  QA runs once more, and since every area that came out green is reused (qa-out/green.json), that second run repeats
 *  just the failed areas, a few minutes instead of the whole run. Never for the database and code areas (permissions,
 *  types: not luck), a 500 from our own functions (a crash, R137), a run that stopped part-way, or an area that already
 *  needed a second try twice in a row (a third time is a real "sometimes wrong") */
const SECOND_TRY_AREAS = ['inbox', 'chat', 'numbers', 'ai', 'translation', 'hindi', 'screens', 'flows', 'whatsapp'];
function qa(argv, failMsg) {
  const started = Date.now();
  if (run('node', ['scripts/qa/run.mjs', ...argv]).code === 0) return;
  let s = null;
  try {
    s = JSON.parse(readFileSync(join(ROOT, 'qa-out', 'green.json'), 'utf8'));
  } catch {
    // no saved state: no second try
  }
  const last = s?.last;
  // the state must be this run's (a run that died before writing it leaves an older one)
  const fresh = last && Date.parse(last.at) >= started && last.commit === git('rev-parse', 'HEAD');
  const failedAreas = last?.failedAreas ?? [];
  const tooOften = failedAreas.filter((a) => (s?.streak?.[a] ?? 0) >= 2);
  const why = !fresh
    ? 'the run stopped before saving its result'
    : last.crashed
      ? 'the run stopped part-way'
      : failedAreas.find((a) => !SECOND_TRY_AREAS.includes(a))
        ? `${failedAreas.filter((a) => !SECOND_TRY_AREAS.includes(a)).join(', ')} is not luck`
        : (last.failed ?? []).some((f) => /\b500\b/.test(f.detail))
          ? 'a 500 from our own functions is a crash'
          : tooOften.length
            ? `${tooOften.join(', ')} needed a second try twice in a row already: fix it, it's not luck`
            : !failedAreas.length
              ? 'nothing to try again'
              : null;
  if (why) fail(`${failMsg} (no second try: ${why})`);
  writeFileSync(join(ROOT, 'qa-out', 'report-first-try.md'), readFileSync(join(ROOT, 'qa-out', 'report.md')));
  say(`QA second try: only ${failedAreas.join(', ')}`);
  if (run('node', ['scripts/qa/run.mjs', ...argv, '--second']).code !== 0) fail(failMsg);
}
// ─── the background QA run (owner, 4 Dec 2026: "only the high, the critical test case scenarios" before a test release;
// "after we release the sprint onto the testing, we can run in the background another round of the QA"): the test
// release waits only for the gate (core + new checks); the other checks of what changed run after it, in their own copy
// of the released commit (../muntej-qa-bg) so work can go on here meanwhile. Its report: qa-out/background.log and
// ../muntej-qa-bg/qa-out/report-background.md. Both runs use the one QA company, so a new ship stops a background run first.
const BG_DIR = join(ROOT, '..', 'muntej-qa-bg');
const BG_STATE = join(ROOT, 'qa-out', 'background.json');
function stopBackground() {
  if (!existsSync(BG_STATE)) return;
  try {
    const { pid, commit } = JSON.parse(readFileSync(BG_STATE, 'utf8'));
    const alive = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8' }).stdout.includes(String(pid));
    if (alive) {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8' });
      console.log(`  ⏹ stopped the background QA of ${String(commit).slice(0, 7)} (this run uses the same QA company)`);
    }
  } catch {
    // nothing readable: nothing to stop
  }
  rmSync(BG_STATE, { force: true });
}
function startBackground(base, commit) {
  // the old copy goes first: its node_modules is a link to ours, removed as a link (never followed into ours)
  if (existsSync(BG_DIR)) {
    if (existsSync(join(BG_DIR, 'node_modules'))) spawnSync('cmd', ['/c', 'rmdir', join(BG_DIR, 'node_modules')]);
    run('git', ['worktree', 'remove', '--force', BG_DIR], { quiet: true });
  }
  run('git', ['worktree', 'prune'], { quiet: true });
  const add = run('git', ['worktree', 'add', '--detach', BG_DIR, commit], { quiet: true });
  if (add.code !== 0) return void console.log(`  ⚠ background QA not started: ${add.out.slice(-300)}`);
  spawnSync('cmd', ['/c', 'mklink', '/J', join(BG_DIR, 'node_modules'), join(ROOT, 'node_modules')]);
  copyFileSync(join(ROOT, '.env'), join(BG_DIR, '.env'));
  mkdirSync(join(ROOT, 'qa-out'), { recursive: true });
  const log = openSync(join(ROOT, 'qa-out', 'background.log'), 'w');
  const child = spawn(process.execPath, ['--use-system-ca', join(BG_DIR, 'scripts', 'qa', 'run.mjs'), '--rest', '--since', base], {
    cwd: BG_DIR,
    env: ENV,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
  });
  child.unref();
  writeFileSync(BG_STATE, JSON.stringify({ pid: child.pid, commit, base, at: new Date().toISOString() }, null, 2) + '\n');
  console.log(`  ▶ background QA (the other checks of what changed) started: qa-out/background.log`);
}
async function sql(query) {
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ENV.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  if (!r.ok) throw new Error(`sql ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}
const today = new Date().toISOString().slice(0, 10);
const BACKLOG = join(ROOT, 'docs', 'BACKLOG.md');
/** one line under Done (the page's date moves too), committed on its own */
function logDone(line, commitMessage) {
  if (!existsSync(BACKLOG)) return;
  const page = readFileSync(BACKLOG, 'utf8')
    .replace(/^Last updated: .*$/m, `Last updated: ${today}`)
    .replace(/(## Done\r?\n\r?\n(?:\(move finished items here with the date\)\r?\n(?:\r?\n)?)?)/, `$1${line}\n`);
  writeFileSync(BACKLOG, page);
  git('add', 'docs/BACKLOG.md');
  if (existsSync(TESTING)) git('add', 'scripts/release/testing.json');
  git('commit', '-q', '-m', JSON.stringify(commitMessage));
  console.log(`\n▶ Backlog\n  ✓ ${line}`);
}

// ─── 1. committed ─────────────────────────────────────────────────────────────
if (!live && !message) fail('Say what changed: npm run ship -- "what changed"');
const dirty = git('status', '--porcelain', '--untracked-files=no');
if (dirty) fail(`Uncommitted changes:\n${dirty}`);
const EXPO_TOKEN = userEnv('EXPO_TOKEN');
if (!EXPO_TOKEN) fail('EXPO_TOKEN is not set (user env var)');
ENV.EXPO_TOKEN = EXPO_TOKEN;
ENV.SUPABASE_ACCESS_TOKEN = userEnv('SUPABASE_ACCESS_TOKEN');

if (live) await goLive();
else await test();

// ─── LIVE: what was tested, for everyone ──────────────────────────────────────
async function goLive() {
  if (!existsSync(TESTING)) fail('Nothing in testing: run npm run ship -- "what changed" first');
  const t = JSON.parse(readFileSync(TESTING, 'utf8'));
  if (t.live_at) fail(`"${t.message}" is already live (${t.live_at})`);
  const tested = git('rev-parse', '--verify', '--quiet', 'testing');
  if (!tested) fail('No `testing` tag');
  console.log(`Going live: ${t.message} (tested ${t.at.slice(0, 16).replace('T', ' ')})`);
  // the full run checks exactly what was tested: nothing but notes may have changed since the test release (R101)
  const after = git('diff', '--name-only', 'testing', 'HEAD')
    .split('\n')
    .map((f) => f.trim())
    .filter((f) => f && !f.startsWith('docs/review/') && f !== 'docs/BACKLOG.md' && !f.startsWith('scripts/release/'));
  if (after.length) fail(`HEAD moved past the tested release (${after.slice(0, 5).join(', ')}${after.length > 5 ? ', …' : ''}). Ship a new test release first.`);
  // test releases run the core checks + what changed; going live runs every check once (owner, 11 Nov), except the
  // areas that already passed all their checks on this same code within 24 h (owner, 20 Nov: test only new things);
  // the reset, sign-ins, WhatsApp number and email always run again
  say('QA robot (full run, reusing what is already green)');
  stopBackground();
  qa(['--full'], 'QA failed, see qa-out/report.md. Nothing went live.');

  if (t.group) {
    say('App update → store app (production), the same one that was tested');
    const u = run(
      'npx',
      ['-y', 'eas-cli@latest', 'update:republish', '--group', t.group, '--destination-channel', 'production', '--message', JSON.stringify(t.message), '--non-interactive'],
      { quiet: true },
    );
    if (u.code !== 0) fail(`Republishing to production failed:\n${u.out.slice(-1200)}`);
    console.log('  ✓ production');
  } else console.log('  (this release had no app change)');

  say('Features in testing → everyone');
  const on = await sql(`update public.features set testing = false, released_at = now() where testing returning key`).catch((e) => fail(`Turning features on failed: ${e.message}`));
  console.log(`  ✓ ${on.length ? on.map((f) => f.key).join(', ') : 'none were waiting'}`);

  writeFileSync(TESTING, JSON.stringify({ ...t, live_at: new Date().toISOString() }, null, 2) + '\n');
  logDone(`- ${today} · Live: ${t.message}${on.length ? ` (on for everyone: ${on.map((f) => f.key).join(', ')})` : ''}`, `Backlog: live ${t.message}`);

  say('GitHub');
  if (run('git', ['push', '-q', 'origin', 'HEAD']).code !== 0) fail('Push to GitHub failed');
  git('tag', '-f', 'shipped', tested);
  run('git', ['push', '-q', '-f', 'origin', 'shipped']);
  console.log(`\n✔ Live: ${t.message}`);
}

// ─── TEST: everything new, to Muntej Test and the testers ─────────────────────
async function test() {
  const since =
    git('rev-parse', '--verify', '--quiet', 'testing') || git('rev-parse', '--verify', '--quiet', 'shipped') || git('rev-list', '--max-parents=0', 'HEAD').split('\n')[0];
  const changed = git('diff', '--name-only', since, 'HEAD').split('\n').filter(Boolean);
  console.log(`Testing ${changed.length} changed file(s) since ${since.slice(0, 7)}: ${message}`);

  // ─── 1b. the reviewer accepted this exact code (owner, 9 Nov: "auto reviewer… rerun till it's accepted") ────
  // docs/review/ACCEPTED.md: one line per accepted review, "<commit> · <date> · ACCEPT · <what>". Only the review files
  // and the backlog may change after the accepted commit.
  {
    const log = existsSync(join(ROOT, 'docs', 'review', 'ACCEPTED.md')) ? readFileSync(join(ROOT, 'docs', 'review', 'ACCEPTED.md'), 'utf8') : '';
    const last = [...log.matchAll(/^- `?([0-9a-f]{7,40})`? · .* · ACCEPT/gm)].at(-1)?.[1];
    if (!last) fail('No accepted review yet: run the muntej-reviewer agent and record its ACCEPT in docs/review/ACCEPTED.md');
    const after = git('diff', '--name-only', last, 'HEAD').split('\n').filter(Boolean);
    const unreviewed = after.filter((f) => !f.startsWith('docs/review/') && f !== 'docs/BACKLOG.md');
    if (unreviewed.length) fail(`Changed since the last accepted review (${last.slice(0, 7)}): ${unreviewed.slice(0, 8).join(', ')}${unreviewed.length > 8 ? '…' : ''}. Run the muntej-reviewer agent again.`);
    console.log(`  ✓ reviewed and accepted at ${last.slice(0, 7)}`);
  }

  // ─── 1c. only the code checked here goes out (reviewer, 10 Nov, R101: commits made while QA ran were deployed from
  // the working folder before anyone reviewed them). Saved now; every later step stops if HEAD moved or code changed.
  const SHIP_AT = git('rev-parse', 'HEAD').trim();
  const stillSame = (step) => {
    const head = git('rev-parse', 'HEAD').trim();
    if (head !== SHIP_AT) fail(`New commits arrived while shipping (${SHIP_AT.slice(0, 7)} → ${head.slice(0, 7)}): stopped before ${step}. Review them, then ship again.`);
    const dirty = git('status', '--porcelain')
      .split('\n')
      .map((l) => l.slice(3).trim())
      .filter((f) => f && !f.startsWith('docs/review/') && f !== 'docs/BACKLOG.md' && !f.startsWith('scripts/release/') && !f.startsWith('qa-out/'));
    if (dirty.length) fail(`Uncommitted changes would go out with ${step}: ${dirty.slice(0, 6).join(', ')}. Commit and review them first.`);
  };
  stillSame('QA');

  // ─── 2. QA ──────────────────────────────────────────────────────────────────
  say('QA robot: the release gate (core + new checks)');
  stopBackground();
  qa(['--gate'], 'QA failed, see qa-out/report.md');
  stillSame('the database changes');

  // QA ran against the server as it was. Anything about to be deployed (database, functions) changes what every area,
  // the screens too, stands on, so nothing stays "already green" for the next run or --live. Dropped before the deploy
  // starts, so a deploy that fails half-way is never covered by an old green (reviewer, 20 Nov)
  if (changed.some((f) => f.startsWith('supabase/'))) {
    const file = join(ROOT, 'qa-out', 'green.json');
    try {
      const s = JSON.parse(readFileSync(file, 'utf8'));
      s.areas = {};
      writeFileSync(file, JSON.stringify(s, null, 2) + '\n');
    } catch {
      // nothing saved: nothing to forget
    }
  }

  // ─── 3. database ────────────────────────────────────────────────────────────
  if (changed.some((f) => f.startsWith('supabase/migrations/'))) {
    say('Database changes');
    if (run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/db-apply.ps1']).code !== 0) fail('Database changes failed');
  }

  // ─── 4. server functions ────────────────────────────────────────────────────
  const FN_DIR = join(ROOT, 'supabase', 'functions');
  const functions = readdirSync(FN_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_') && existsSync(join(FN_DIR, d.name, 'index.ts')))
    .map((d) => d.name);
  const sharedChanged = changed.filter((f) => f.startsWith('supabase/functions/_shared/')).map((f) => f.split('/').pop());
  // a shared file can import another shared file: follow those links too
  const sharedFiles = readdirSync(join(FN_DIR, '_shared')).filter((f) => f.endsWith('.ts'));
  const touched = new Set(sharedChanged);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of sharedFiles)
      if (!touched.has(f) && [...touched].some((t) => readFileSync(join(FN_DIR, '_shared', f), 'utf8').includes(`./${t}`))) {
        touched.add(f);
        grew = true;
      }
  }
  const toDeploy = functions.filter((fn) => {
    if (changed.some((f) => f.startsWith(`supabase/functions/${fn}/`))) return true;
    const src = readFileSync(join(FN_DIR, fn, 'index.ts'), 'utf8');
    return [...touched].some((t) => src.includes(`_shared/${t}`));
  });
  if (toDeploy.length) {
    stillSame('the server functions');
    say(`Server: ${toDeploy.join(', ')}`);
    for (const fn of toDeploy) {
      const c = run('npx', ['-y', 'deno', 'check', '--node-modules-dir=none', `supabase/functions/${fn}/index.ts`], { quiet: true });
      if (c.code !== 0) fail(`${fn} has type errors:\n${c.out.slice(-1500)}`);
    }
    for (const fn of toDeploy) {
      // Supabase CLI 3 asks before deploying to production from an agent run; ship IS the owner's go-ahead (--yes)
      const d = run('npx', ['supabase', 'functions', 'deploy', fn, '--project-ref', REF, '--use-api', '--yes'], { quiet: true });
      if (d.code !== 0 || !d.out.includes('Deployed Functions')) fail(`Deploying ${fn} failed:\n${d.out.slice(-800)}`);
      console.log(`  ✓ ${fn}`);
    }
  }

  // ─── 5. app update: Muntej Test only ────────────────────────────────────────
  const appChanged = changed.some((f) => /^(app|src|assets)\//.test(f) || ['app.json', 'app.config.js', 'package.json'].includes(f));
  let group = null;
  if (appChanged) {
    stillSame('the app update');
    say('App update → Muntej Test (preview)');
    const u = run('npx', ['-y', 'eas-cli@latest', 'update', '--channel', 'preview', '--environment', 'preview', '--message', JSON.stringify(message), '--non-interactive'], {
      quiet: true,
    });
    if (u.code !== 0 && !/Update group ID/.test(u.out)) fail(`App update (preview) failed:\n${u.out.slice(-1200)}`);
    group = u.out.match(/Update group ID\s+([0-9a-f-]{36})/i)?.[1] ?? null;
    if (!group) fail(`The update went out but I couldn't read its group id, so --live couldn't send the same one:\n${u.out.slice(-800)}`);
    console.log(`  ✓ preview · ${u.out.match(/Runtime version\s+(\S+)/)?.[1] ?? ''} · group ${group}`);
  }

  // ─── 6. what --live will send, and the backlog ─────────────────────────────
  const version = JSON.parse(readFileSync(join(ROOT, 'app.json'), 'utf8')).expo.version;
  const tag = build ? `android-${store ? 'production' : 'test'}-${version}-${Date.now().toString(36)}` : '';
  // a test release on top of one not approved yet: --live sends the newest app update, which has both
  const prev = existsSync(TESTING) ? JSON.parse(readFileSync(TESTING, 'utf8')) : null;
  const waiting = prev && !prev.live_at ? prev : null;
  mkdirSync(join(ROOT, 'scripts', 'release'), { recursive: true });
  writeFileSync(
    TESTING,
    JSON.stringify(
      { message: waiting ? `${waiting.message}; ${message}` : message, group: group ?? waiting?.group ?? null, at: new Date().toISOString(), commit: SHIP_AT },
      null,
      2,
    ) + '\n',
  );
  const parts = [toDeploy.length && `server: ${toDeploy.join(', ')}`, appChanged && `Muntej Test update ${version}`, build && `new build ${tag}`].filter(Boolean);
  logDone(`- ${today} · In testing: ${message}${parts.length ? ` (${parts.join(' · ')})` : ''}`, `Backlog: in testing ${message}`);

  // ─── 7. GitHub (+ build) ────────────────────────────────────────────────────
  say('GitHub');
  if (run('git', ['push', '-q', 'origin', 'HEAD']).code !== 0) fail('Push to GitHub failed');
  if (build) {
    git('tag', tag);
    if (run('git', ['push', '-q', 'origin', tag]).code !== 0) fail('Starting the GitHub build failed');
    console.log(`  ✓ build started (${tag}): https://github.com/sameerhosni/Muntej-mobile-app-assisstant/actions`);
  }

  // ─── 8. done ────────────────────────────────────────────────────────────────
  git('tag', '-f', 'testing');
  run('git', ['push', '-q', '-f', 'origin', 'testing']);
  startBackground(since, SHIP_AT);
  console.log(
    `\n✔ In testing: ${message}\n  server: ${toDeploy.length ? toDeploy.join(', ') : 'no change'} · Muntej Test: ${appChanged ? 'updated' : 'no change'}${build ? ' · build started' : ''}\n  When it's approved: npm run ship -- --live`,
  );
}
