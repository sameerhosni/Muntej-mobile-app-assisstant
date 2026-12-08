// Which QA checks run on every release, and which run only when their part of Muntej changed (owner, 11 Nov: "QA takes
// much time now, let's choose the most important test cases and run it every time … the other minor and low priority
// cases to be done later if needed or if we are testing anything related to it").
//   core      the checks that touch the whole system: every release (with the new checks: the gate a test release
//             waits for; owner, 4 Dec 2026)
//   related   an area's other checks: when a file of that area changed since the last test release (git tag `testing`),
//             run in the background after the test release (run.mjs --rest)
//   --full    everything (before --live, or on request: `npm run qa -- --full`)

/** core checks, by their exact name; one ending in * matches by its start (a templated or long name) */
export const CORE = [
  // code
  'App type-check (tsc)',
  'Every app string has Hindi',
  'No pull-to-refresh spinner unless you pulled',
  'Edge functions type-check (deno)',
  // server
  'Reset the test company',
  'Test sign-in (one-time link)',
  'Saree3 chat answers a question',
  'Report: daily',
  'Proof: adding it re-checks the work',
  // WhatsApp
  '“مساعدة”',
  '“وش يحتاجني”',
  'A typed answer goes to the seat that asked for it*',
  'A found task shows all its details, three buttons*',
  // permissions
  'You can give tasks to your team and to people at your level in other teams',
  'You can’t give tasks upward or to another level of another team',
  'Your team’s tasks, tasks your team gave, tasks naming you*',
  'Only whoever gave a task (or above) can cancel it*',
  'One alert per action, never to yourself',
  'No database function points at a column or table that isn’t there',
  // tasks from your tools
  'A direct ask to you becomes your task',
  'Not a task: a vendor’s sales pitch*',
  'A direct message telling someone goes to them, not you',
  'Tools: your own ask in a group chat never waits on your list',
  // chat
  'One task for each person, each in their field',
  '“Update Saad’s task” changes it, no duplicate',
  // meetings in Google Calendar (backlog 3.00f): nothing is sent before the tap
  'Meetings: «حط اجتماع مع نورة الأحد 5» makes one invite card*',
  // invites and requests
  // (its setup: the invitation and the login it reads — reviewer, 11 Nov: a core check never reads non-core state)
  'Sending the invitation doesn’t make them active',
  'Their first sign-in makes them active and tells the manager',
  'An ask to your manager reaches them as a request*',
  'Your own task cancels and comes back*',
  'Nothing goes to the AI before the person allows it',
  // translation, Hindi
  'A task written in English reaches an Arabic reader in Arabic*',
  'A task reaches someone who chose Hindi in Hindi',
  // delivery
  'The super admin’s console seat sends nothing*',
  'Muntej’s WhatsApp number is alive at Meta',
  'Email can reach people*',
  // screens
  'Sign in with the test link',
  'Arabic reads from the right, an English sentence from the left',
  'Open /',
  'Open /38-tasks',
  'Open /04-decisions',
  'Open /18-alerts',
  'Open /settings',
  '«يحتاجك» holds everything waiting on you*',
  // «✓ يبان إنها خلصت» (owner, 4 Dec 2026): never closed on a guess, proof and review hold, «لا، باقية» is final
  'A later email «أرسلته» raises one note on the task*',
  '«قفّلها» on a task Faisal does for Ahmed goes to Ahmed’s review with the words',
  'A task that needs proof never closes from the note*',
  '«لا، باقية» keeps it open, and the same message never raises it again',
  // the escalation matrix + snooze (backlog 3.00b): who a late task climbs to, never twice, never for your own task
  'Escalation: 2 working days without a reply → a card for the giver*',
  'Escalation: 3 working days → the doer’s own manager*',
  'Escalation: a task you gave yourself gets reminders only',
  'Escalation: a cron run twice*',
  'Escalation: done after escalating*',
  // «✏️ عدّل المهمة» (owner, 7 Dec 2026): one path, one line to the doer, the doer can't edit, closed tasks don't change
  'Edit: the giver moves the date and renames it*',
  'Edit: the doer can’t change the title or the date himself*',
  'Edit: nothing changes while it waits for review or once it’s closed',
  'Edit: a new owner gets the task and its plan*',
  // «اللي خلص، يختفي» (backlog 3.00c, 8 Dec 2026): answered things leave, their alerts are read wherever answered
  'Leaves: a decision answered anywhere marks its alert read*',
  'Leaves: approved work’s «خلّص» alert is read and «يحتاجك» drops it',
  'Leaves: a task closed elsewhere reads its questions and comments*',
  'Leaves: your own reply in the chat closes your found request*',
  // «🙋 اطلبها من مديري» (owner, 8 Dec 2026): the same task moves only by his own answer, and she hears his words
  'Ask my manager: one request linked to the same task*',
  'Ask my manager: «آخذها» moves the same task to him*',
  'Ask my manager: «لا، مع السبب» sends her his words*',
];

/** every QA area (a change nothing below explains selects all of them) */
export const ALL_AREAS = ['code', 'server', 'whatsapp', 'tasks', 'translation', 'hindi', 'invites', 'testing', 'team', 'rules', 'inbox', 'chat', 'numbers', 'ai', 'review', 'deletion', 'delivery', 'emails', 'screens', 'flows', 'dates', 'activity', 'late', 'chats', 'evidence', 'escalation', 'edit', 'leaves', 'ask'];
const SERVER_AREAS = ALL_AREAS.filter((a) => !['screens', 'flows', 'hindi'].includes(a));

/** which files belong to which QA areas: a change there runs the area's other checks too */
export const AREA_PATHS = [
  [/^supabase\/functions\/(whatsapp|_shared\/wa|_shared\/notify|_shared\/push)/, ['whatsapp', 'delivery', 'invites', 'late', 'chats']],
  [/^supabase\/functions\/_shared\/late-now/, ['late', 'server', 'whatsapp', 'escalation']],
  // the escalation matrix + snooze (backlog 3.00b): the ladder, its cards on WhatsApp and in the app, the report line
  [/^(supabase\/functions\/(_shared\/(escalation|wa-actions|notify)|send-followups|autopilot|whatsapp|daily-summary)|src\/features\/(escalation|tasks\/NeedsYou|notifications\/push))/, ['escalation', 'late']],
  // «✓ يبان إنها خلصت»: the readers that raise notes, the places that show and answer them
  [/^(supabase\/functions\/(_shared\/(done-evidence|intake-core|review|notify|wa-actions)|intake|whatsapp|muntej-chat|daily-summary)|src\/features\/(done-evidence|incoming|tasks\/NeedsYou))/, ['evidence']],
  [/^supabase\/functions\/(intake|connect|sync-sources|public-api|_shared\/(intake-core|connections|providers|review))/, ['inbox', 'team']],
  [/^supabase\/functions\/(muntej-chat|parse-task|_shared\/(chat|owner-answer))/, ['chat', 'numbers', 'chats', 'whatsapp']],
  // «✏️ عدّل المهمة» (7 Dec 2026): the screen, its button and the chat's edits all save through edit_task
  [/^(app\/(65-task-edit|14-task-detail)\.tsx|src\/features\/(task-edit|review\/ReviewBar|task-detail\/DetailAnswer)|supabase\/functions\/(muntej-chat|_shared\/notify)|scripts\/qa\/task-edit-cases\.mjs)/, ['edit']],
  // «اللي خلص، يختفي» (backlog 3.00c): the triggers' callers, «يحتاجك», the Decisions cards, the reader, the bell
  [/^(supabase\/functions\/(_shared\/(intake-core|notify|providers\/google)|intake)|src\/features\/(tasks\/NeedsYou|decisions|review|finished-leaves|notifications|alerts|incoming)|app\/(\(tabs\)\/04-decisions|18-alerts)\.tsx|scripts\/qa\/finished-leaves-cases\.mjs)/, ['leaves']],
  // «🙋 اطلبها من مديري» (8 Dec 2026): the pickers, the asker's line, the manager's card in the app and on WhatsApp, the chat
  [/^(src\/features\/(ask-manager|tasks\/(FromTo|NeedsYou)|home\/(MyRequests|SimpleHome)|decisions\/useResolveDecision)|app\/(new-task|65-task-edit|14-task-detail|\(tabs\)\/04-decisions)\.tsx|supabase\/functions\/(whatsapp|muntej-chat|_shared\/wa-actions)|scripts\/qa\/ask-manager-cases\.mjs)/, ['ask']],
  // meetings in Google Calendar (backlog 3.00f): the chat card, its WhatsApp buttons and the calendar reading
  [/^(supabase\/functions\/_shared\/(meetings|gcal)\.ts|scripts\/qa\/calendar-cases\.mjs)$/, ['chat', 'inbox', 'whatsapp']],
  [/^supabase\/functions\/(translate|localize|_shared\/(localize|task-text))/, ['translation', 'hindi']],
  [/^supabase\/functions\/(daily-summary|send-followups|team-alerts|autopilot)/, ['server', 'numbers', 'delivery', 'emails', 'late']],
  [/^supabase\/functions\/(invite|phone-auth|admin-login|delete-account)/, ['invites', 'deletion']],
  // the database and the shared basics every function reads: every server area (reviewer, 11 Nov)
  [/^supabase\/(migrations\/|functions\/_shared\/(http|ai-consent|when|invite|invite-send|email|directory|team-reader|phone-session|followup-plan)\.ts)/, SERVER_AREAS],
  [/^scripts\/qa\/seed\.sql$/, ALL_AREAS],
  [/^(src\/lib\/i18n\/|scripts\/i18n\/|src\/features\/.*strings\.ts$)/, ['hindi']],
  [/^(app|src)\//, ['screens', 'flows']],
];

/** the areas a set of changed files selects; anything under supabase/ that no rule explains selects every area */
export function areasFor(files) {
  const out = new Set();
  for (const f of files) {
    let hit = false;
    for (const [re, areas] of AREA_PATHS)
      if (re.test(f)) {
        hit = true;
        for (const a of areas) out.add(a);
      }
    if (!hit && /^supabase\//.test(f)) for (const a of ALL_AREAS) out.add(a);
  }
  return out;
}