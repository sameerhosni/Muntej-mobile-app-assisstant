// The QA round that runs in the background after a test release (owner, 4 Dec 2026), as ship.mjs starts it: in its own
// copy of the released commit (../muntej-qa-bg), recorded in qa-out/background.json. It shares the QA company and the
// web port with every other QA run, so a new run stops it first, and its result is said before it is stopped.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** the recorded background run, and whether that process is still it (Windows reuses ids: its command line must still be
 *  run.mjs --rest, never just the id — reviewer, 4 Dec) */
export function backgroundRun(root) {
  const file = join(root, 'qa-out', 'background.json');
  if (!existsSync(file)) return null;
  let s;
  try {
    s = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const pid = Number(s.pid);
  if (!Number.isInteger(pid) || pid <= 0) return { ...s, alive: false };
  const cmd =
    spawnSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8' }).stdout ?? '';
  return { ...s, pid, alive: /run\.mjs/.test(cmd) && /--rest/.test(cmd) };
}

/** its result in a few lines: passed/failed and the names that failed, or that it is still going / stopped unfinished */
export function backgroundSummary(root, run = backgroundRun(root)) {
  if (!run) return null;
  const report = join(run.dir ?? join(root, '..', 'muntej-qa-bg'), 'qa-out', 'report-background.md');
  const at = String(run.commit ?? '').slice(0, 7);
  if (existsSync(report)) {
    const text = readFileSync(report, 'utf8');
    const head = text.split('\n').find((l) => /\*\*(All \d+ passed|\d+ failed)/.test(l)) ?? '';
    const failed = text
      .split('\n')
      .filter((l) => l.startsWith('| ❌'))
      .map((l) => l.split('|').slice(2, 4).map((x) => x.trim()).join(' · '));
    return [`Background QA of ${at}: ${head.replace(/\*/g, '').trim() || 'finished'}`, ...failed.map((f) => `  ❌ ${f}`)].join('\n');
  }
  return `Background QA of ${at}: ${run.alive ? 'still running' : 'stopped unfinished (no report)'}`;
}

/** stop it (after saying how far it got), and forget it */
export function stopBackground(root, log = console.log) {
  const run = backgroundRun(root);
  if (!run) return;
  const summary = backgroundSummary(root, run);
  if (run.alive) {
    spawnSync('taskkill', ['/PID', String(run.pid), '/T', '/F'], { encoding: 'utf8' });
    log(`  ⏹ ${summary.replace('still running', 'stopped unfinished')} (this run uses the same QA company)`);
  } else if (summary) log(`  ${summary}`);
  rmSync(join(root, 'qa-out', 'background.json'), { force: true });
}
