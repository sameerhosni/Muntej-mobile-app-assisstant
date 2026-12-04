# Muntej release review rules

This is the rulebook the code-review agent checks before every Muntej release (Expo app + Supabase server, Arabic first).
Every rule comes from a mistake that really happened in this project: the owner's complaint, the commit that fixed it, or a QA case.
Every new owner complaint adds a rule here (and a DB-judged case in `scripts/qa/cases.mjs`) before the fix ships.
Read a diff against every area it touches; a rule that fails blocks the release until it is fixed or the owner agrees.
Last updated: 2026-11-09.

---

## 1. Honesty of the chat and the AI

### R1 · Never say "done" unless the database changed
- **Why:** 2 Nov, Hoda's chat replayed in QA: Saree3 said tasks were made or changed when nothing changed; 5 Nov "Saree3 can't claim work it didn't do" (10e544e, 6a999a8).
- **Check:** any new reply path in `muntej-chat` / `whatsapp` that says تم / سويت / عدّلت / done / created must come after a successful write and use its result. The `CLAIMS_DONE` false-claim guard must still run on every reply.

### R2 · Never mention a card, button or link that isn't in the payload
- **Why:** 9 Nov, Nouran's screenshot "start hallucinating?": a «ايه» was told to "press Confirm on the card" and there was no card (499b4dc).
- **Check:** reply text that says بطاقة / card / اضغط / tap must ship with the matching payload key (`*_proposal`, `*_choice`, `confirm_*`). The prompt must not tell the model to mention cards on its own.

### R3 · Never claim a link to something that wasn't saved
- **Why:** 9 Nov (N14): "nothing in the UI shows that this task belongs to this objective". The objective card was never confirmed, but the chat said the task was under it (8e1e72c).
- **Check:** "under objective X", "linked to X" and "added to X" are said only when the id exists in the DB. When it doesn't exist, the reply must say so («ما ربطتها…»).

### R4 · A polite closing is not a false claim
- **Why:** 5 Nov: «ما يحتاج شي ثاني» and «تمام» got "I couldn't do it, nothing changed", because the guard read «تمام» as «تم» (023644c, 5e6ff04).
- **Check:** guard regexes need word boundaries. «تمام، على راحتك» must not match and «تم، سويتها» must match (QA "Saying nothing else is needed gets no error"). A reply that quotes real task titles is not a claim.

### R5 · Decide facts in code, not by trusting the model
- **Why:** 9 Nov: QA caught the chat still guessing «فيصل» when there were two Faisals, and "who is my boss" was answered wrong once even with the data given (620bcf6, 327b9a3).
- **Check:** ambiguity ("which one?"), permissions, counts and org facts (boss, team) are worked out on the server and returned as data or a forced answer. A prompt line asking the model to "be careful" is not a fix.

### R6 · Answer what's in scope, and say plainly what isn't
- **Why:** 9 Nov: closed tasks "can't be shown", and asking the manager for a budget approval was called out of scope (499b4dc). 2 Nov: out-of-scope asks must get one playful "I only do tasks" line and never a claim of setting something up (6e15871).
- **Check:** changes to scope rules must keep approvals, budget asks and closed tasks (`closed_tasks`) in scope. Out-of-scope replies offer to make it a task and claim nothing.

### R7 · Errors are a clear sentence in the person's language, with one retry
- **Why:** 28 Oct: the owner saw "Edge Function returned a non-2xx status code" (an expired sign-in), and 2 Nov the chat showed the server's English error (9b706ba, 734025e).
- **Check:** app calls to functions refresh on 401 and retry once, then show i18n text. Model refusals, malformed replies and 5xx errors retry once. No raw `error.message` is shown in the UI.

### R8 · Act only on what was really heard
- **Why:** 19 Oct: the transcriber invented names and sentences from silence. 22 Oct: noise turned into four "Contact X" steps that were added without asking (bc34012, 3a51794).
- **Check:** voice input shows "I heard: …" and waits for OK before writing. Very short recordings are dropped, and transcripts that only echo the name hints are rejected.

### R9 · AI is on unless the person turned it off; the iPhone app asks once first
- **Why:** 8 Nov, Apple 5.1.1(i)/5.1.2(i): an AI permission screen was added, and every OpenAI path checks it (ebffb28). 10 Nov, the owner: "AI should be allowed by default … no need to ask for permissions except the user stopped it so give him clear notification of this"; he picked "ask once on iPhone only" (migration 20261110140000).
- **Check:** every new or changed edge-function path that calls OpenAI checks `ai_allowed` (on unless `ai_consent = false`) and returns 403 `ai_consent_required` (or skips) when it is off; the iPhone app keeps its assistant off until the person answers the one-time screen; turning it off sends the one `ai_off` notice. The app never calls OpenAI directly.
### R10 · Send the AI only the person's own account
- **Why:** 22 Oct privacy fix: tool syncs gave the AI every company's people and open tasks (0111c68).
- **Check:** queries that build prompts are scoped to the caller's account and visibility, never a service-role select across accounts.

### R11 · Several people means one real task each, and later changes hit all of them
- **Why:** 4–5 Nov, Hoda's chat: one task for everyone with a junk title («حسب تخصصه»), and "make it Thursday" changed only the first task (10e544e, 2ae4b62).
- **Check:** chat create paths with several owners use `task.each` (a different title per field). "Make it X" after a create updates every task made in that turn. QA chat cases stay green.

### R12 · Update an existing task, don't make a duplicate
- **Why:** 4 Nov: "update Saad's task" created a new one. 5 Nov: duplicates were missed when Arabic words differed only by a glued و or ال (10e544e, a06bfc2).
- **Check:** duplicate and update matching normalises Arabic (و / ال / hamza / ة). Changes to matching keep the QA "Update Saad's task" case green.

---

## 2. Who owns, sees and can change a task

### R13 · Permission rules live in the database, so every channel follows them
- **Why:** 8 Nov: "give to your team and your level" was put in a DB check (`can_assign_to` trigger) so chat, mail, meetings and WhatsApp all obey it. People pickers use `assignable_people` (0d53d11).
- **Check:** no new permission logic only in the app or only in one function. A new write path must go through the RPC or trigger that enforces the rule. Refused writes must save nothing.

### R14 · Visibility: yours, your team's, what your team gave, what names you; admins see everything
- **Why:** 8 Nov, the owner: "Everyone should see his tasks and his team tasks only and other tasks he is mentioned in…" ("keep admin all") (0d53d11).
- **Check:** RLS changes on `tasks` keep the five `rules` QA cases green. `mentioned_ids` is filled by its trigger, not by the app. The team is worked out once per query, not per row (e213def: 203 ms down to 13 ms).

### R15 · Only whoever gave the task (or someone above, or an admin) can cancel it, and there is one Cancel
- **Why:** 9 Nov: "I should not be able to cancel a task I didn't create" and "make it only one option". Delete became Cancel, the record stays, and WhatsApp lost Delete (499b4dc).
- **Check:** every cancel or close button (app, chat card, WhatsApp) is shown only when `cancel_task` would allow it. When anyone else asks, the chat names who can. No hard delete of tasks.

### R16 · Done follows the task's rule: review by default, closes by itself, or closes when the giver is below you
- **Why:** 9 Nov (N3): no choice between auto-close and review. Also 9 Nov: "why should I send it to review?" when someone below him had to approve his work (243aee4, ecc5a95).
- **Check:** status changes go through `set_task_status`, which handles `closes_itself`, a doer above the giver, and admins. The owner can never approve their own work (6904451).

### R17 · Every role has working buttons on the task page
- **Why:** 9 Nov (N2): "I can't change the task status, I only have one CTA غيرها مع منتج". She was only the giver. 8 Nov: «اسأل» showed to the giver, and two taps set the task to 100% (d5ec1c7, d7eee3a).
- **Check:** a new or changed task-page bar must be tried as doer, giver, someone above and admin. Every button does a real server action for that role. "Ask" sends a question and fills nothing in.

### R18 · Act in the account the item belongs to, not the login's default account
- **Why:** 2 Nov: one number in two accounts, and WhatsApp taps answered "not found". 22 Oct: "switch to X" saved the chat under the wrong account and RLS refused it. 9 Nov: WhatsApp answered as the login that hadn't allowed AI (992e68f, 9a04ac6, 5b9f8f7).
- **Check:** code that resolves a profile from `user_id` or a phone number when several profiles exist must pick it from the task / decision / item. Account switches happen last in a turn.

### R19 · An empty seat looks at the person's other accounts
- **Why:** 9 Nov: Nouran's oldest (default) seat was empty, so the chat said she had no manager or team. 23 Oct: the super admin gave a task in an account with only himself, and nobody was told (fc2f684, 985de20).
- **Check:** "who is my boss/team", owner lookup and name hints use `you_in_other_accounts` or every account the person really belongs to (not the super admin's hidden seats). A task with no owner in a one-person account offers to switch.

### R20 · When a name fits two people, ask; never guess
- **Why:** 9 Nov (N10/N15): «نوران…» went to Nouranemira when Sameer meant N Emira. A DM went to a look-alike login (216c4fe, 9247e23).
- **Check:** owner resolution compares first names and initials across the team. If the message doesn't settle it, return a "which one?" choice and make no task. Keep QA "A name that fits two people is asked" and "not a look-alike login" green.

### R21 · Match people already in the team across Arabic and English
- **Why:** 1 Nov: reading a team made duplicate people («سمير» = Sameer, «فيصل الحربي» = Faisal Al-Harbi) (dc6ece0).
- **Check:** every team or people reader goes through the shared matcher. Unsure matches are asked ("Is this Sameer?"), and the server never adds an unanswered one.

### R22 · Invited (pending) people are part of the team and keep their tasks
- **Why:** 9 Nov: "tasks to non added users should be still on their side till they be active and remind them". Pending people were left out when reading tools, so their tasks had no owner (6795fea, 9247e23).
- **Check:** team lists given to readers include `pending`. Nothing reassigns or drops a pending person's tasks. `onboarding-nudges` reminds them every 2 days and logs it.

### R23 · "Active" means really signed in
- **Why:** 5 Nov: "You added 3 active but no one received the invitation yet…". Sending the invite made a login, and that alone said active (6a999a8).
- **Check:** status moves to `active` only on a real sign-in or opening the company. Delete then restore must not mark someone as joined.

### R24 · Test every RPC as an employee too
- **Why:** 1 Nov: "My name is wrong" failed every time for employees because `upsert_person` is managers-only. 22 Oct: admins couldn't save their own name (21e28ba, e136956).
- **Check:** a new flow for everyone must not call a manager-only RPC. Use an own-row RPC (like `set_my_name`). Role checks apply only to the fields that need them.

### R25 · Server functions check the caller's rights, not only the sign-in
- **Why:** QA invite cases: an employee must not get a colleague's join link (403), and someone in another company must not change a task ("Task not found") (90a98d6, 396f137).
- **Check:** every new edge-function action and `security definer` RPC checks the caller's role and account against the target row. Add a refused case to QA.

### R26 · "View as" changes only the screens, and the store review login stays a manager
- **Why:** 5 Nov: recording with the review login showed no Decisions, because the admin was in employee view (8b70cfc, 4cefc58).
- **Check:** view-as never changes server rights. Seed or role changes keep the review login a manager with a decision to show.

---

## 3. Tasks read from email, chats and meetings

### R27 · Only work asked of you or your team becomes a task
- **Why:** 4 and 8 Nov: "Still you are reading all emails regardless if it is task for me or not". Agent reports, sales pitches, cold outreach and newsletters became tasks (425c16a, 10e544e).
- **Check:** reader prompt or code changes keep the QA inbox "Not a task" cases green. System mail is skipped by headers and sender, and the message kind is decided first.

### R28 · In a direct message, what you ask goes to the other person, and what they ask stays yours
- **Why:** 5 Nov: "These 2 tasks are assigned to nouran I am sure". The DM cards said Sameer (6a999a8).
- **Check:** DM readers write "Direct message between: A, B". Code guards the owner and the model's pick never overrides it.

### R29 · Meeting tasks go only to people in the meeting; mail names the teammate or it's not theirs
- **Why:** 8 Nov: "this meeting was with Mohamed badawy… get tasks for them not any other persons". 28 Oct: the "only teammate" fallback gave chat work to the wrong person (254bbcb, f6bab21).
- **Check:** no fallback owner. A teammate gets work only when the source names them or they attended. Work for outside people keeps `owner_name` and `outside`.

### R30 · Your own asks to others are not your tasks, and news about others is not a task
- **Why:** 25 Oct and 4 Nov: own requests in chats, others' leave or done news, and shared articles became tasks (f87d4bd, d78159a, 497f433).
- **Check:** reader rules keep these exclusions. A manager keeps only approve / decide / sign / attend / reply work, and other work goes to the best fit, never the manager by default.

### R31 · A task from a tool says who sent it
- **Why:** 9 Nov: "why many tasks with no assignee, from where you get it" (ecc5a95).
- **Check:** paths that create tasks from tools set `tasks.external_from` and `source`. The task page shows «من: X · إيميل», never «لسه ما أحد».

### R32 · Never guess an email or a person from part of a name, and never suggest you to yourself
- **Why:** 5 Nov: "+ Add Nouran" opened an empty box. QA: "QA Nouran" must not match an address without her first name. 8 Nov: "Sameer Hosni" (him) was suggested to himself (6a999a8, 80b61f9).
- **Check:** email lookups need the full name or first name in the address. Self-matching covers chat names and initials («A. QA» = "Ahmed QA").

### R33 · Team from mail: Add or No on each person, outside people apart, and No is final
- **Why:** 8 Nov: "approve or reject one by one and keep emails out of the company domain" (e5f18f6).
- **Check:** undecided people come back next time, a No is never asked again, and Add asks "under whom" before adding.

---

## 4. Alerts and notifications

### R34 · One alert per action, and none to yourself (any seat of your login)
- **Why:** 9 Nov (N11): "I get notifications for actions I did as well", and the question arrived twice (25efa4d). 23 Oct: a new task sent two pushes (eb8611e).
- **Check:** a new alert kind that has its own message must be added to the skip list of the generic "changed for you" trigger. Alert inserts skip every profile of the actor's `user_id`.

### R35 · Claim alerts before sending them
- **Why:** 26 Oct: 5 pushes for 2 alerts at 7:00, because overlapping runs sent the same rows (1659523).
- **Check:** senders set `delivered_at` where still null (claim), then send only what they claimed. No direct `sendPush` outside `_shared/notify.ts` (3a49011).

### R36 · Prayer time holds everyday alerts only; work waiting on someone goes at once
- **Why:** 9 Nov (N21): review requests at 2:48 pm waited for Asr and arrived at 3:12, "send them at once". 2 Nov: support replies were held till morning (89bbbc7, 6e15871).
- **Check:** new kinds that wait on a person (review, question, decision, support reply) are added to `PRAYER_SKIP_KINDS`. After hours and Friday still hold everything else.

### R37 · Push only what needs a person now
- **Why:** 26 Oct: "Muntej should do it and only notify for critical / high risks or achievements" (fdeaffc, 2f4cabd).
- **Check:** a new push kind must say if it is an exception (always pushes) or everyday (counted against the budget). Tool sync, ladder nudges and wins go to the brief or Alerts, not a push.

### R38 · A tapped notification opens a real screen
- **Why:** 2 Nov: the grouped "N updates" push opened "Page could not be found" because its route was named `alerts`, not `/18-alerts` (a7d7511).
- **Check:** push `data.url` values are real route paths, and unknown links go Home. New routes are checked in QA `Open …`.

### R39 · Alerts go out in the reader's language
- **Why:** 23 Oct: an Arabic user got English pushes because the profile language was set only at sign-up. 5 Nov: "send task in english, but the recipient gets it in arabic" (c1065bd, 0763ce6).
- **Check:** alerts carry `title_ar`, use the translated task title, and wait at most 2 minutes for the translation (then send the original). Hindi is translated centrally in `_shared/push.ts` and `_shared/wa.ts`.

### R40 · Only offer a channel that can actually reach the person
- **Why:** 2 Nov: WhatsApp showed as "on" without a mobile number. 26 Oct: people added but not signed in were told "not linked" (f349c02, a7f3fbc).
- **Check:** channel toggles and rules depend on a linked phone or push token. Unreachable people get how to sign in.

### R41 · Reports don't go by email for now
- **Why:** 5 Nov: "i don't need email notifications for tasks, only the invitation to join the account for now" (18bba99).
- **Check:** report code doesn't add email unless the secret `REPORT_EMAILS` is `on`. QA "Reports send no email" must turn email on first, so it can't pass for the wrong reason (af9a995).

---

## 5. WhatsApp

### R42 · A question on WhatsApp shows how to answer, and the answer reaches who asked
- **Why:** 9 Nov (N17/N21): the manager answered on WhatsApp, "it said done, nothing changed on her side", and the message didn't say how to reply (0a20ceb).
- **Check:** new replyable kinds go in `REPLYABLE` with a «💬 رد عليه» button. The next message is saved with `add_task_comment` and alerts the other side.

### R43 · WhatsApp buttons follow the same rules as the app
- **Why:** 9 Nov: WhatsApp still had a Delete button after Cancel became giver-only. 2 Nov: taps went to the wrong account (499b4dc, 992e68f).
- **Check:** every WhatsApp action calls the same RPC as the app, signed in as the sender (a short-lived real session), with the profile taken from the item.

### R44 · One number in two logins: answer as the right profile, and send one report
- **Why:** 28 Oct: a number on several accounts got reports about different accounts than its buttons. 9 Nov: it answered as the login without AI permission (dcf8a7e, 5b9f8f7).
- **Check:** use `waProfileFor` (last used) for reports, and prefer the profile that allowed AI when none was tapped. Keep the QA source check.

### R45 · Respect the 24-hour window
- **Why:** 26 Oct: cards inside the window, an approved template outside it. Reports end with an OK button that keeps the window open. Nudges go on WhatsApp only inside the window (3664911, a7f3fbc, d788c82).
- **Check:** new outbound WhatsApp messages check the window. Outside it they use an approved template, never free text that Meta drops.

### R46 · Show that Muntej is working
- **Why:** 9 Nov: "I need some indication here that WhatsApp is working or thinking or reading" (8b47867, 2afdb9f, f05635f).
- **Check:** `handle()` calls `waTyping` first, then the «👀 قريت رسالتك» step line comes before the chat call, with a "still working" line after 6 s. Thanks and one-word OKs get none.

### R47 · Answer Meta at once, and verify the signature
- **Why:** 23 Oct: the webhook checks X-Hub-Signature-256 and works after the 200 (`EdgeRuntime.waitUntil`) so Meta never retries a slow voice note (877a9e8).
- **Check:** webhook changes keep the signature check and do no slow work before the 200.

### R48 · The WhatsApp number lives only on the Cloud API
- **Why:** 3–9 Nov outage: the number was likely added to a colleague's phone, and the "Subscribe webhooks" switch was off. Dry QA checks passed for two days (memory notes, 98d991d, 58d5c4d).
- **Check:** keep QA "Muntej's WhatsApp number is alive at Meta". Never put 0115209855 in docs or seed data as a phone to register.

---

## 6. Arabic, RTL and languages

### R49 · Every string goes through i18n, in en and ar, plus Hindi
- **Why:** CLAUDE.md rule. From 5 Nov, QA fails "Every app string has Hindi" without `npm run i18n:hi` (af7b7b8).
- **Check:** no hard-coded user text in `app/` or `src/`. New keys exist in en and ar, and `hi.generated.ts` is updated. Placeholders and plurals are unchanged (`scripts/check-strings.js`).

### R50 · Arabic is the default, and Hindi is only a choice
- **Why:** 29 Oct: the app starts in Arabic. 5 Nov: "arabic is the main". New people still start in Arabic (a2a5981, af7b7b8).
- **Check:** use `prefersArabic`, not `locale !== 'en'`. New profiles get `locale = 'ar'`.

### R51 · Speak as Saree3: Saudi, warm, short
- **Why:** 26 Oct, validation clients: "all content in the app seems clearly AI" (7f9f5c4).
- **Check:** new Arabic strings follow `docs/SAREE3_VOICE.md`: no «تم بنجاح» or «حدث خطأ», errors are on him, at most one emoji. Security, legal and data text stays exact.

### R52 · Text direction follows the app language, on Android too
- **Why:** 24 Oct: Arabic lines starting with a Latin name jumbled on Android. 5 Nov: "Text in Arabic should be rtl and English ltr" (81f8507, c1065bd, 6a999a8).
- **Check:** text uses `AppText` (which adds the RLM), not raw `Text`. No hard-coded `textAlign: 'left'` or `writingDirection` that ignores the language.

### R53 · Never put two names side by side with only an emoji or punctuation between them
- **Why:** 5 Nov, "Why iam receiving this": «هلا Sameer 👋 Nouran عطاك مهمة» displayed swapped. 1 Nov: "!" next to an Arabic name read like an extra letter (ce7960f, d79b2b8, 21e28ba).
- **Check:** Arabic templates keep a word between two `${name}` values. Titles and names inside Arabic lines are bidi-isolated (84fffc2, 2a98cb5).

### R54 · Arabic must not be clipped on Android
- **Why:** 22–23 Oct and 1–2 Nov: the last word or letter was cut («يتوفر», «مدير» → «مدي», «هالشهر» → «هالشه») (71fbdc9, ce9d584, dc6ece0, 734025e).
- **Check:** `AppText` keeps `textBreakStrategy="simple"` and its side padding. Chips and tabs don't fix a width on Arabic text. Look at the screenshots for cut text.

### R55 · Arabic counts and plurals are right
- **Why:** «2 أشياء» → «شيئين» (ce6bc40); «وصلت مهمة / مهمتين / N مهام» (1659523); plurals fell back to English (da0bf1f).
- **Check:** counts use i18next plural keys (zero/one/two/few/many/other in ar), never number + one fixed noun.

### R56 · Gregorian dates, 0–9 digits, and read Arabic digits that people type
- **Why:** 25 Oct: server dates came out Hijri (ar-SA default). 26 Oct: the Arabic-Indic zero looked like the separator dot. 26 Oct: Paste code silently failed on Arabic digits (0709cac, 8679aac, 084cd04).
- **Check:** server `toLocale*` calls set the Gregorian calendar and Latin digits. Parsers of codes and number lists accept ٠–٩ and spaces.

---

## 7. UI

### R57 · Show the owner a mockup before building UI
- **Why:** 8 Nov: "From now if I asked for any UI updates show me example so I can decide before proceeding" (memory; e.g. cde2ee3 "option 1").
- **Check:** a UI diff has a mockup the owner picked (in `design/examples` or noted in the commit). If not, stop and ask.

### R58 · No design or demo numbers shown as real
- **Why:** 2 Nov: new users saw the design's sample numbers. 9 Nov (N5): Busy showed 3 fixed tiles ("30 s", "awkward talks"). 9 Nov (N7): Thanks was a demo that saved nothing (d9d6cab, 9a8dee0, 2063765).
- **Check:** no literal stats in screens. Empty data shows real zeros and `EmptyCard`, and any example is marked with `SampleTag`. A screen that looks like it sends must write to the DB.

### R59 · Buttons never stretch on Android
- **Why:** 23 Oct: the tip button and the empty-Tasks button ran down the screen. 8 Nov: "Asked to make task completed and design crashed" when Undo grew into a tall pill (736f947, 06ec3f5, 7c1e322).
- **Check:** no `flex: 1` button inside a column. `CardButton` under another button is `stacked`. Gradients are an absolute-fill background, not what sizes the button.

### R60 · Main buttons always show their label
- **Why:** 5 Nov: "Empty button and I don't know what to do". The gradient didn't paint, and the label was white on nothing (18bba99).
- **Check:** a gradient button has a solid token colour under the gradient (QA "A task's main button keeps its label readable").

### R61 · Loading, empty and error states on every screen, and loaders stop
- **Why:** 8 Nov: tool page loaders never stopped. 9 Nov: the Decisions header was empty while cards loaded (b01e58c, 83bcf73).
- **Check:** every query-driven screen handles loading (`LoadingCard`), empty and error, and spinners stop on error.

### R62 · A tap answers at once
- **Why:** 5 Nov: "Everything takes time to be applied". 9 Nov: "loading again for seconds after assigning" (023644c, 3be228e).
- **Check:** decisions and task buttons are optimistic and roll back with a message on failure. No pull-to-refresh spinner on a save, and no waiting on a full refetch.

### R63 · Anything that shows a task can be tapped to open it
- **Why:** 9 Nov (N16): «تنتظر منهم» showed "a task that is pending, but unclickable" (e23c409).
- **Check:** new task rows and cards are `Pressable` and open `14-task-detail?id=`.

### R64 · A tab tap opens the tab fresh
- **Why:** 9 Nov (N13): tapping المهام from the chat opened an empty, old filtered list (`?ids=` stuck) (5d1b6f0).
- **Check:** params from deep links or Saree3 links (`ids`, `filter`) are cleared on a tab press.

### R65 · Nothing floats over buttons, titles or the keyboard
- **Why:** 23 Oct: floating Saree3 sat on the Add / Edit / Ignore buttons. 9 Nov: the header needed room for his button. 22 Oct: on Android the chat box stayed under the keyboard (71ed96a, cde2ee3, 9a04ac6).
- **Check:** new screens with bottom buttons hide or offset Saree3. Forms use `KeyboardAvoidingView` with "padding" on Android.

### R66 · Titles, dates and filters are never cut or squeezed
- **Why:** 23 Oct: the message date was cut ("الخميس، 22 أكتوبر · 6…"). 1 Nov: the Team title became a column of letters. 5 Nov: filters were cut instead of wrapping (94542d7, dc6ece0, 6a999a8).
- **Check:** no `numberOfLines={1}` on dates or key info. Rows of chips wrap. Test at 375 px wide in Arabic and Hindi (QA checks no horizontal overflow).

### R67 · Touch targets ≥ 44 px, and colours only from tokens
- **Why:** CLAUDE.md conventions. A dark theme must stay possible.
- **Check:** no hex colours outside `src/theme/tokens.ts`. Pressables are ≥ 44 high, or have hitSlop.

### R68 · An overlay or one failing request can't blank the app
- **Why:** 22 Oct: sending feedback blanked the app (`.catch` on a Supabase request, which has none), and an overlay render error caused a white screen (c9a94e8, b9a18e1).
- **Check:** overlays sit in `QuietBoundary`. Supabase calls use `{ error }` or try/await, not `.catch`.

### R69 · Every new feature is announced and starts in testing
- **Why:** 23 Oct, asked twice: "anything new added, Saree3 should highlight it…". 6 Nov: test before live (memory; 28b64bb, 6c8fa72).
- **Check:** a new user-facing feature has a `features` row (`testing = true`, en/ar benefit), a `FEATURE_PLACES` entry, a `TourTarget`, and `feature_on('<key>')` on its server actions.

### R70 · Older builds never crash on new native code, and updates never restart mid-flow
- **Why:** 25–26 Oct: the Intercom native SDK crashed builds without the module. 2 Nov: an OTA restart closed onboarding by itself (cf1ec82, 6589d0b, d9d6cab).
- **Check:** native modules are guarded by build or availability. The update restart stays deferred during sign-in, onboarding, setup chat and recording.

---

## 8. Data and migrations

### R71 · Never delete data without asking; cancel keeps the record
- **Why:** CLAUDE.md rule 5. Undo cancels and never deletes (d725484). A member who deletes their account leaves their tasks in place (6ffbbb6). Cancel replaced Delete (499b4dc).
- **Check:** no `delete from tasks/profiles/...` in app paths or migrations without the owner's OK. Deleting people uses status `deleted` with restore.

### R72 · Every action Muntej takes is logged in activity_log
- **Why:** CLAUDE.md convention (who, what, why, undoable). Busy taken back, reminders and moved tasks are all logged (0ad8a45, fdeaffc).
- **Check:** a new autopilot, AI or server action writes an `activity_log` row with its reason and undo data.

### R73 · Database functions must reference columns that exist
- **Why:** 4 Nov: "Request proof" was broken for every manager since 29 Oct (`column "account_id" does not exist`) (396f137).
- **Check:** plpgsql changes pass the QA plpgsql_check sweep. Be careful with columns tasks don't have (`account_id`).

### R74 · Apply migrations as UTF-8
- **Why:** 26 Oct: an Arabic What's new row was stored garbled and the owner saw it (memory; also 1473427 for SMTP subjects).
- **Check:** use `Get-Content -Raw -Encoding UTF8`. After Arabic data, `title_ar like '%Ø%'` must return no rows.

### R75 · Values used everywhere come from one trigger or rule
- **Why:** 8 Nov: budget made clarity under 100% in some places but not others, so clarity became a trigger. 4 Nov: chat, Home and the morning report gave different late counts (75b90b9, 10e544e).
- **Check:** counts and scores reuse the shared rule. Late = past due and not finished; submitted is not late (1e7962a, 0870ed1). Budget is never "missing".

### R76 · Race-safe writes
- **Why:** 23 Oct: two checks saving the same message failed the whole sync. 5 Nov: a translation request during a translation was forgotten (06ec3f5, addac6b).
- **Check:** unique conflicts return the existing row. Jobs claim work (claim/release, `delivered_at`) and a sweep retries lost work.

### R77 · Clean text before saving
- **Why:** 8 Nov: an invisible NUL character in an answer stopped the chat from saving (9561961).
- **Check:** model output and imported text are stripped of control characters before insert.

### R78 · Secrets stay on the server
- **Why:** CLAUDE.md rule 5. WhatsApp checks show which app owns the token but never the token itself (039b17e).
- **Check:** no keys in app code, `EXPO_PUBLIC_*` or logs. New secrets go through `supabase secrets` or Vault.

---

## 9. Release process

### R79 · Every complaint becomes a DB-judged QA case before the fix
- **Why:** 4 Nov: "enhance the testing tool… to be more accurate and mature". The old QA only checked that things responded (memory; 10e544e).
- **Check:** a fix commit for a complaint adds or extends a case in `scripts/qa/*.mjs` that judges the DB result. Cases restore what they changed (70c67e5) and can't pass for the wrong reason (af9a995).

### R80 · QA green before any ship
- **Why:** 28 Oct: "why are you not creating a tool to test any enhancement before applying it". Blank buttons and a broken first sign-in reached the phone (ce6bc40).
- **Check:** `node scripts/qa/run.mjs` is all green (delivery warnings allowed). Since 11 Nov (owner: QA took too long), a test release runs the core checks plus every area its changes touch (scripts/qa/core.mjs), and `ship --live` runs `--full` on exactly the tested code. AI-judged inbox checks and network blips (not a 500 from our own functions) get one second try, and the report lists every check that passed only on its second try, and every check left out. Android-only bugs need a source check, because the web can't show them (7c1e322).
  Since 20 Nov (owner: "Loooooong time for testing … testing only new things and related updates"): an area that came out all green is saved with its commit (qa-out/green.json) and not run again while nothing of it changed (its files, its QA checks; `code`: nothing at all), for 24 h; the reset, sign-ins, WhatsApp number and email always run. Every file that can change the product invalidates something: a file no area rule explains (package.json, app.json, assets, configs) reuses nothing, and anything ship is about to deploy under supabase/ drops every green, the screens too, before the deploy starts. A second try (just the failed areas) only when every failed area is AI-judged or browser (inbox, chat, numbers, ai, translation, hindi, screens, flows, whatsapp), with no 500 from our functions and no run that stopped part-way; an area that needed it twice in a row fails the third time. The first try's report is kept (qa-out/report-first-try.md) and the second lists what failed first.
  Since 4 Dec 2026 (owner: "only the high, the critical test case scenarios … which is actually showstopper", then "run in the background another round of the QA" while he tests; over 15 minutes is a gap): a test release waits only for the gate (`run.mjs --gate`): the core checks plus every check in the same file and area as a check added or edited since the last test release. After the release, `run.mjs --rest` runs every check of what changed in the background (R187). Minor failures there (look, text, fonts) don't block the test release: they go on the next list. `ship --live` still runs `--full`.

### R81 · deno-check every changed edge function and everything that imports it
- **Why:** 24 Oct: a duplicate `const` in `_shared/intake-core.ts` took down email reading, chat and WhatsApp for about 20 minutes (88c850e).
- **Check:** a diff under `supabase/functions/_shared` lists every importer and passes `deno check` with 0 errors.

### R82 · Server code is live before the QA cases that need it
- **Why:** 5 Nov: ship runs QA before migrations, so new cases failed until their migration and functions were deployed (memory).
- **Check:** apply migrations and deploy functions first, then ship. Only one ship at a time.

### R83 · Test release first; live only when the owner says so
- **Why:** 6 Nov: "Uploading all new enhancements directly to the live is not the best option" (6c8fa72).
- **Check:** `ship.mjs "msg"` goes to Muntej Test. `--live` is never run without the owner's approval in chat. When working through a comment list, ship once at the end (9 Nov memory).

### R84 · The backlog moves with the code
- **Why:** 23 and 27 Oct: "one page called backlog", "auto update the backlog" (memory).
- **Check:** the release commit updates `docs/BACKLOG.md` (in testing, done, what's left).

### R85 · Nothing in a release needs the owner at the PC
- **Why:** 27 Oct: a GitHub sign-in window on the PC blocked work until he was back at the desk (memory).
- **Check:** owner steps are phone links or codes. Builds go through GitHub Actions. Bump the version only together with a build.

---

## 10. Complete the journey (both sides of every flow)

### R86 · Agreeing to "busy" moves the task and tells the asker
- **Why:** 9 Nov (N6): "although I refused the task or said I was busy it is still showing on my tasks". Approval only sent an alert (0ad8a45).
- **Check:** resolving a decision changes the task (owner, date, status), stops the old reminders, logs it, and alerts the asker with what happened.

### R87 · A request reaches the right person in the asker's own words, and the answer comes back
- **Why:** 9 Nov (N4): Busy sent an AI line, not her words. (N9): an approval asked in the chat never reached the manager. 25 Oct: "too busy" reached "no one" (56efae9, 5e6ff04, 0709cac).
- **Check:** requests go to whoever gave the task (else the manager), store the person's text unchanged, tell the sender it reached them, and send the answer back as `request_answered`.

### R88 · Comments, more time and questions land on the other side
- **Why:** 9 Nov (N2/N20): the doer's questions, due-date ask and refusal "didn't show on the manager's side" (d5ec1c7, 4e08668).
- **Check:** each new doer action creates an alert for the giver and shows in their «يحتاجك» tab. An approved extension moves the due date and the reminders (6530ae3).

### R89 · A screen that looks like it acts must really act
- **Why:** 9 Nov (N7): the thank-you was a demo. 22 Oct: adding someone on Team never emailed them (2063765, 190b693).
- **Check:** for every send, invite or thank button, follow it to the DB row and the alert or email it causes. Add a QA case.

### R90 · Joining is announced to both sides
- **Why:** 4 Nov: "I downloaded the app, but never found any notification to join". 8 Nov: "Notify me if anyone I invited joined… and remind him of his tasks" (90a98d6).
- **Check:** being added to a company alerts the person in their current company. A real join alerts the inviter and reminds the person of waiting tasks.

### R91 · Finish where the problem shows
- **Why:** 9 Nov: "if task already done let the user finish it from this page, not assign then transfer it to the tasks page then approve it" (3be228e).
- **Check:** decision cards and alerts offer the action that ends the matter («✓ خلصت أصلاً», approve), not just a link to another screen.

### R92 · A new action gets its own status, never one whose triggers mean something else
- **Why:** 9 Nov, first reviewer run: «✓ خلصت أصلاً» saved decisions as `approved`, so a "more time" card moved the due date and told the doer "gave you more time", and a "busy" card took the task back (fixed with `finish_from_decision` + status `finished`).
- **Check:** a new outcome / button that writes an existing status (decisions.status, tasks.status, reviews.decision…) must be checked against every trigger on that table; if any trigger means something else, add a status or a dedicated RPC.

### R93 · A new status is handled everywhere it can show, and in the generated types
- **Why:** 9 Nov, second reviewer pass: decision status `finished` was handled in the triggers but the asker's Home (MyRequests) read it as "declined" («ما وافق هالمرة»), and `database.types.ts` didn't list it.
- **Check:** a new decision / task / review status → every screen that labels decided items (MyRequests, NeedsYou, task page, Decisions) has a branch for it, and `src/lib/api/database.types.ts` lists it.

### R94 · Closing or cancelling a task resolves every other open decision on it
- **Why:** 9 Nov, third reviewer pass: «✓ خلصت أصلاً» closed the task but left a second pending card (busy / more time) on it; approving that later would move a done task's date or owner.
- **Check:** any path that closes or cancels a task also resolves the task's other `pending` decisions (and tells their askers once).

### R95 · The super admin's console seat gets no notifications; one person, one message per moment
- **Why:** 10 Nov: two morning reports landed on one phone at 8:00, WhatsApp from the Super account seat (5 decisions) and a push from T2 (0 decisions), with different numbers. The owner: "Super admin should not receive notifications here. It should be a dashboard in the app".
- **Check:** any new push / WhatsApp / email / report path skips `role = 'super_admin'` seats (use `consoleSeats` / `sendPush`, or `.neq('role','super_admin')`); a phone or login with seats in two companies says the company first ("T2 · …"); WhatsApp picks one seat per phone (`waProfileFor`); the push and WhatsApp versions of a report show the same numbers on the same first line.

### R96 · One report, one source line
- **Why:** 10 Nov, reviewer on R95's fix: the push opened with "in progress · late · done" while the WhatsApp template (outside the 24 h window, the usual case at 8:00) said "risks · need you · wins": two numbers for one morning.
- **Check:** a report sent on several channels (push, in-window WhatsApp, WhatsApp template, email) builds every channel's first line from the same field; no channel gets its own summary string with other numbers.

### R97 · A heading added before an RLM-wrapped message keeps the RLM first
- **Why:** 10 Nov, reviewer pass 2: «*T2 · مهمتك*» was put on top of WhatsApp cards that `rtl()` had wrapped; the Latin "T" became the first letter and flipped the whole Arabic bubble left to right.
- **Check:** any prefix or heading added in front of a WhatsApp or push text wraps the final text in `rtl()` / `rtlSafe()` again.

### R98 · On one number with several seats, a typed answer goes to the seat that asked for it
- **Why:** 10 Nov: Nouran tapped «↩️ رجّعها» on her T2 seat; her typed reason went to her other seat (picked for typing), which had no pending note and didn't know which task.
- **Check:** any WhatsApp step that waits for the next typed message (`wa_pending` note/cm/obfix…) is found from whichever seat on the number is waiting, not only the one picked for typing.

### R99 · A "picked the wrong seat" QA case rebuilds the competing state
- **Why:** 10 Nov, reviewer on R98's fix: the first case passed on the old code too, because nothing on the other seat competed (no newer pending row, AI allowed on both).
- **Check:** a case for a wrong-seat or wrong-account fix recreates what the other seat had (a newer pending row, AI consent on one seat only) and is shown to fail on the old code.

### R100 · A QA case that needs a second seat gives it a login first
- **Why:** 10 Nov, reviewer pass 2 on R98: the two-seats case could never pass, because the QA seed clears every test person's login and WhatsApp only finds seats with one.
- **Check:** a case that needs WhatsApp or the chat to find another QA profile calls `jwtFor(profile, account)` first.

### R101 · A release sends only the code it checked at the start
- **Why:** 10 Nov: a release started at 319aade; while QA ran, the «رجّعها» fix was committed and the release deployed `whatsapp` from the working folder before any review, then tagged `testing` past it.
- **Check:** `scripts/ship.mjs` saves HEAD after the ACCEPT check and stops before QA, the database, the server and the app update if HEAD moved or code outside `docs/review/`, `docs/BACKLOG.md`, `scripts/release/` is uncommitted. Nothing is committed while a release runs.

### R102 · From connected tools, only work asked of the person, or their own ask handed to a teammate
- **Why:** 10 Nov, Nouran: "these are the tasks people ask me PLUS the tasks I ask to people, we need only the ones addressed to me … disregard any task that is sent from my email to others … assign them to other users if they are already on Montej … auto cancel the task if the user responded already". Replaces the 8–9 Nov behaviour of listing her asks to her for an OK (R28/R29).
- **Check:** a mail / chat / meeting read from a connection keeps only `asked_of_user` work, or `asked_by_user` work whose owner is a teammate on Muntej (created as their task at once, not listed); work between other people and asks to people not on Muntej are dropped; the user is known by their addresses too (profile email + connected accounts), not only their name; earlier messages of the conversation are context only; waiting work the new messages show handled closes by itself and is logged.

### R103 · A question about a task is answered on the task, and leaves "Needs you" however it was answered
- **Why:** 10 Nov, the owner: "those questions I want to be able to answer them over whats app". «رد عليه» only added a comment: the due date / definition of done / budget stayed empty and the question stayed open.
- **Check:** answering a `detail_asked` (WhatsApp «✍️ جاوب», the app, the chat) fills the field through `answer_task_detail` or a task edit; the `clear_answered_questions` trigger marks the question read; the asker gets one clear `request_answered` line; dates in free words go through `readWhen`, and unclear ones get quick buttons, never a guess.

### R104 · Alert text is the person's words or Muntej's own sentence, never an internal note
- **Why:** 10 Nov: Nouran's WhatsApp showed "Owner, 9 Nov: the chat sent «نوران» to Nouranemira…" and "N is at 4 h of 40 h this week.": `activity_log.reason` became the alert body.
- **Check:** `notify_subject_of_change` (and any new alert from the log) shows `reason` only for the person's own note (`sent_back`); `reason` is for the log, written for the team.

### R105 · An automatic close or hand-off decided by the AI goes through the same path as a person's tap, and the person can undo it
- **Why:** 10 Nov, reviewer: the tools reader first closed "already answered" tasks with a direct service-role status update: no review rules, other decisions left pending, not undoable.
- **Check:** AI-decided closes use `close_by_reply` (or the status RPC a tap uses): own work only, other pending decisions resolved, the owner told, logged undoable by them (`undo_task_changes` allows 7 days for `closed_by_reply`). Never `update tasks set status` from a function.

### R106 · A count of "what needs you" is the same everywhere: the number of things «وش يحتاجني» lists
- **Why:** 10 Nov, the owner: "Is it only 1 needs me or 23?" — the midday report counted 30 tools tasks as one line («1 تحتاجك»), and «وش يحتاجني» a tap later listed 23.
- **Check:** any "need you" number (reports, push, Home, WhatsApp) comes from the same list (`needsYouCards`, or the same items it lists), counting each item, not each line or group.

### R107 · An automatic Muntej status change uses Done's close-or-review rule
- **Why:** 10 Nov, reviewer pass 2: `close_by_reply` closed any self-given task, but a Done tap from an employee with a manager sends it for review.
- **Check:** any server-side close mirrors `set_task_status`'s `can_close` for the owner (closes_itself, admin, nobody above, or the giver below); otherwise it goes to `submitted` with a review round, logged and undoable. Testers are a login (any seat), the same in `feature_on_for` as in `is_tester()`.

### R108 · A late undo never overrides someone else's decision
- **Why:** 10 Nov, reviewer pass 3: a reply-close sent for review could be undone for 7 days, even after the manager approved it.
- **Check:** an undo allowed for longer than 5 minutes refuses ("it moved on since") once the task's status changed or a review was decided after the change.

### R109 · A test build never shares the store app's identity
- **Why:** 10 Nov, reviewer pass 4: the first iPhone test profile built `sa.muntej.app` on the Muntej Test channel and uploaded it to the store app in App Store Connect, where it could be picked for Apple's review.
- **Check:** every test build profile sets `APP_VARIANT=test` (its own bundle id / package, name, App Store Connect app or Play listing, provisioning profile); the store app only ever gets `production` builds.

### R110 · A chat answer that promises a list shows the list from the data
- **Why:** 10 Nov, QA: «عطني كل مهامي حتى القديمة والمقفلة» was answered «هذي كل المهام اللي تخصك بما فيها القديمة والمقفلة:» and nothing after it.
- **Check:** questions whose answer is a list (closed / old tasks, and any new kind) get the rows filled in by the server from the context, never left to the model alone.
- **Also (20 Nov, QA):** the model's own list named 2 old tasks and left out the newest. Once the trigger fires, the server's list replaces the model's every time; the model's text is kept only as a one-line intro with no task names (its context holds other people's rows). A heading the server writes names whose list it is (yours or the named person's), never a fixed "your".

### R111 · A server rewrite of a chat reply never weakens a guard, and fires only on its own wording
- **Why:** 10 Nov, reviewer: the closed-tasks list made the false-"done" guard skip the reply (its titles looked like proof), and its trigger fired on "on hold" («hold» ⊃ «old»), «خلصت المهام كلها», "how many tasks are done".
- **Check:** text the server adds is excluded from the guards' "proof"; triggers use word boundaries and a clear intent (a request to see / list), skip yes/no, count and first-person questions, and have a QA case with nearby wording that must not fire them.

### R112 · Arabic patterns on the server never use \b; names match whole words
- **Why:** 10 Nov, reviewer: `/^(هل|كم)\b/` never matched (JS `\b` treats Arabic letters as non-word), «كل» matched inside «مشكلة», and the name «مها» matched inside «مهامي».
- **Check:** Arabic regexes use `(^|\s)…(\s|$)` or lookarounds; a person is found from a message by whole words (with و/ل/ال stripped), never `includes`; two people who fit → ask which one.

### R113 · A server list that finds nothing, or isn't sure who, still answers
- **Why:** 10 Nov, reviewer pass 3: when two teammates fit the name or nothing was closed, the closed-tasks block left the model's bare «هذي مهام … المقفلة:» (the R110 incident again).
- **Check:** a trigger that decided to fill a list replaces the reply with "none" or a which-one question naming the people when it has nothing to show.

### R114 · A which-one question's chips settle the choice when tapped
- **Why:** 10 Nov, reviewer pass 4: «مهام مهند الأول المقفلة كلها» still fit both «مهند»s (only first names were compared), so the same question came back forever.
- **Check:** once two people fit, the one matching the most of their other name words wins (a family name both share never keeps both); a QA case taps a chip's text, also with a shared family name, and expects exactly one person, no second question.

### R115 · Every message Muntej sends is checked as the person reads it
- **Why:** 10 Nov, the owner ("unclear", "why we are not getting this in QA activities? we should add these scenarios every time"): «من أدواتك: لقيت مهمة وحدة لك، تنتظر موافقتك» named no task and had no buttons; Nouran replied «ايه هي؟» and Saree3 answered about another task. QA had checked that the alert existed, never what it said.
- **Check:** a new or changed notification (push, WhatsApp, report line) has a QA case that reads its words as the person: it names the thing (task, person, number), has a way to act or open it, and the natural next reply («ايه هي؟» / "what is it?") is answered about that same thing.

### R116 · A follow-up to an alert uses the exact items it named, on any seat of the login
- **Why:** 10 Nov, reviewer: the «ايه هي؟» answer and the WhatsApp cards came from "the 10 newest waiting items", so an alert could name «X» and show three others; and only the picked seat's alerts were looked at.
- **Check:** an alert about specific items keeps their ids (in its key or a column) and every follow-up shows exactly those; "what is it?" looks across every seat of the number; with no card for it, the task itself is shown, never a guess.

### R117 · A follow-up that branches has one QA step per branch
- **Why:** 10 Nov, reviewer: «ايه هي؟» has four outcomes (the alert's items, the task's card, the task as yours with buttons, the task someone else does) and only the first was tested; the two-seat step didn't make sure the alert was on the seat WhatsApp did not pick.
- **Check:** each branch of a follow-up gets its own QA step, and a "wrong seat" step forces which seat is picked before testing the other one.

### R118 · A card asking for an OK carries what's needed to decide
- **Why:** 10 Nov, the owner, on the WhatsApp tools cards: "Need some info on the task like from whom and when or any other important things to help me to confirm".
- **Check:** an approve / ignore card names who asked, when, where (mail subject / chat), a short quote of their words, the due date and who it would go to — whatever the item has; QA reads the card and expects them.

### R119 · "From whom" names a person, never a place
- **Why:** 10 Nov, reviewer: the tools card fell back to the item's sender, which Google Chat fills with the space name when several people wrote, and Meet with "Google Meet": «من Availo team».
- **Check:** a "from" shown to people comes from a field that names a person (the asker, or a one-message sender); channel, space and meeting names are shown as where, not who.

### R120 · A QA guard is loosened only for the wording that failed
- **Why:** 10 Nov, reviewer: the harness's false-claim check was skipped for any message ending in ؟, but Saudi requests are usually questions («ممكن تعطي فيصل مهمة التقرير؟»).
- **Check:** an exception in a QA guard names the exact pattern that failed (here: a message starting with a question word), never punctuation or other traits real requests share.

### R121 · A long WhatsApp list is the drop-down, one row per item, and a row opens it
- **Why:** 10 Nov, the owner, on the 14-line tools text («I think there is better than the view»), picked option 2: WhatsApp's own list.
- **Check:** a list of things to decide on WhatsApp uses `waList` (rows: numbered title ≤ 24, "who · when · due" ≤ 72, «شوف الباقي» past 9); each row's tap shows that item's full card; QA reads a row and taps it.

### R122 · Paged or follow-up lists keep the numbers of the first list
- **Why:** 10 Nov, reviewer: «شوف الباقي» rebuilt the tools list fresh, so after one approval the row labelled «10.» was another task and a typed «10» approved something else.
- **Check:** every page and every typed number points to the refs saved with the first list; handled items drop out, numbers don't shift.

### R123 · WhatsApp buttons in one message never share an id
- **Why:** 10 Nov, Nouran: «جاوب» on a due date got no reply — «بعد 3 أيام» fell on Friday → Sunday, the same as «الأحد الجاي»; WhatsApp refused the message and sent nothing.
- **Check:** `waButtons` drops repeated ids; generated choices (dates…) are de-duplicated before they become buttons; QA checks the ids are distinct.

### R124 · A QA case that sends a typed command checks everything the command touches
- **Why:** 10 Nov, reviewer: the «10» case expected the 9th task to stay waiting, but «10» approves 10 and ignores the rest of the list; and it would have ignored the QA manager's other waiting items without putting them back.
- **Check:** assert the command's full effect (approved and ignored), set aside the other rows it would change and restore them in `finally`.

### R125 · What a task says is shown as words, and a question about it is answered where it's shown
- **Why:** 10 Nov, Nouran: "I still don't see my definition of done on the UI … I can't answer the definition of done or see that question on the task itself" — the task page used the definition of done, budget and description only as ✓ in the clarity ring, and the doer's question lived only in alerts / WhatsApp.
- **Check:** every field a task carries that people set (definition of done, due, budget, description) is visible as text on the task page; an open question about the task is shown on it to whoever can answer, with the answer saved there (answer-detail → answer_task_detail) and cleared everywhere.

### R126 · The database decides whose row it is, never a value the app loaded earlier
- **Why:** 10 Nov, QA: «Send an idea» failed in most runs — the app sent the profile and account it had loaded, but the policy accepts only current_profile_id(); after a seat switch they differ.
- **Check:** inserts whose policy checks `current_profile_id()` let the database fill the owner and account (a BEFORE INSERT trigger or a default), and the app doesn't send them.

### R127 · A file upload follows the same seat rule as its row
- **Why:** 10 Nov, reviewer: ideas were fixed to take the server's seat (R126), but their files were still uploaded to the folder of the seat the app had loaded, and the storage policy checks current_profile_id().
- **Check:** when the database decides a row's seat, uploads for that row use the seat the server sees (current_profile_id) too.

### R128 · A "must not be treated as" QA case uses data that really trips the matcher
- **Why:** 10 Nov, reviewer: the same-first-name case used «Ahmed Twin», which never fit the user's names, so it passed without the fix.
- **Check:** the case's names / data fit the matcher it guards (here both the user and the teammate), and it fails on the code before the fix.

### R129 · A direct message still finds the other person when they share the user's first name
- **Why:** 10 Nov, reviewer: with «Ahmed QA, Ahmed» both names fit the user, so the other person came out empty and the direct-message rules stopped applying.
- **Check:** when every header name fits the user, the other one is the name that isn't exactly theirs, matched among teammates other than the user.

### R130 · A send never waits on something the server already knows, and its failure says why
- **Why:** 10 Nov, QA: «Send an idea» kept failing with «ما قدرت أرسلها» and no clue; the screen stopped with «Not signed in» because the loaded profile wasn't there yet, though the database fills in the seat itself.
- **Check:** a mutation needs only what the server can't work out (the seat comes from current_profile_id()); every onError or catch that shows a failure note also logs the real message (console.error), and an error the server returned is never replaced by a guess like «Not signed in», so QA shows the cause.

### R131 · Whoever the server lets cancel a task sees Cancel, and a cancel can always be brought back
- **Why:** 10 Nov, owner: «Already deleted but still there». A task from his own email, his to do, had no Cancel: the page offered it only to a giver who isn't the doer, though can_cancel_task allowed him. And a cancel was one-way.
- **Check:** every Cancel button follows canCancel() (the app's copy of can_cancel_task), on the task page and on list rows; the doer of a task someone else gave gets «اطلب إلغاءها» instead; cancel_task remembers the status and stopped follow-ups, and «رجّعها» (6 seconds, then from the cancelled task's page) brings them back; the doer's notice says who cancelled it in words that can't read as "I cancelled".

### R132 · A request that waits on another person gets its own alert kind, never the generic notice
- **Why:** 10 Nov, reviewer: «اطلب إلغاءها» was saved as a plain changed_for_you alert, so it never showed in the giver's «يحتاجك», could wait for the morning brief, was held at prayer time, and had no button on WhatsApp, while the doer was told it was sent.
- **Check:** a new "please do X" ask has its own kind in AlertKind, RULE_FOR, EXCEPTION_KINDS and PRAYER_SKIP_KINDS. It is listed in «يحتاجك» with the buttons that settle it, and goes out on WhatsApp with those buttons, which act as the sender. Settling it (or cancelling the task) marks it read and tells the asker once.

### R133 · A button from an older message checks the task again, and its reply says only what really happened
- **Why:** 10 Nov, reviewer: an old [✕ ألغها] could cancel a task the doer had since finished, and [👍 خلّها] always said «قلت له يكمّل» even when nothing was settled.
- **Check:** WhatsApp taps and «يحتاجك» rows re-read the task's status before acting (done / cancelled get their own line), the RPC refuses a closed task too, and the reply follows what the RPC returned (its count or status), never a fixed sentence.

### R134 · Anything someone must decide on shows what it is in full, and offers every way out
- **Why:** 11 Nov, owner: the WhatsApp tools list cut each title at 24 characters ("Investigate AI assig…"), and the card had only Approve / Ignore, so «how can I approve any task without any details of it?».
- **Check:** a list row names the item in words that read whole (Muntej's short name, or a cut at a word, never mid-word). The card shows what is asked, who asked and when, when it counts as done, due, priority, proof and who it's for. The buttons say whose it becomes, and there is a way to give it to someone else, ignore it, mark it already done, change its date, and see the full message. Every choice replies with what really happened, plus «↩️ تراجع» and the way back to the rest, on WhatsApp and in the app alike.

### R135 · An undo button undoes only what its own tap did, and only while nobody has acted since
- **Why:** 11 Nov, reviewer: the WhatsApp «↩️ تراجع» under a found task treated any done task as «خلصتها قبل» and cancelled it directly, with no time limit, so an old tap could wipe out work the doer had really finished.
- **Check:** the undo finds, in the log, the row its own tap wrote (by that seat, within 5 minutes). Nobody else may have acted since: no one else's log row, no proof, no review, and the status still the one the tap left. The undo then goes through the normal cancel, so the doer is told. Anything else replies «مشت من بعدها», never a guess from the current status.

### R136 · Closing a task for work already finished clears the proof first, and acts as the seat that owns it
- **Why:** 11 Nov, reviewer: «خلصتها قبل» on a found task that asked for a photo always failed (require_proof refused the close), and with two company seats it ran as the seat last opened in the app, so the close and its undo failed.
- **Check:** a path that closes finished work sets proof to none, or attaches the proof, before the status change. Server-side actions for a seat go through the *_as functions (create_task_as, set_task_status_as), which act in that seat's own account (muntej.acting_account). A QA step covers one login with two seats.

### R137 · Helpers a tap can reach inside handle() are function declarations
- **Why:** 11 Nov, QA: «👤 لغيري» returned 500, «Cannot access 'personName' before initialization». The helper was a const arrow written after the line where the tap is handled.
- **Check:** inside a long handler, helpers that taps call are `function` declarations (hoisted), never `const` arrows below the dispatch; every new tap verb gets a QA step that reads its reply.

### R138 · One list behind every "needs you" number
- **Why:** 11 Nov, owner: Tasks «يحتاجك» showed 3 finished tasks to approve while the Decisions tab said «ما فيه شي ينتظرك». The tab badge, Home, Tasks and WhatsApp each counted something different.
- **Check:** the tab badge, the «يحتاجك» title, Home's card and tile, the Tasks line and WhatsApp's «عندك N تنتظرك» come from the same list (useNeedsYou / needsYouCards, the same review scope). Tasks found in your tools have their own filter and are never in the number. A QA flow reads the tab, Tasks and WhatsApp and expects one N.

### R139 · When the app and an edge function build the same list or count, they read one SQL function
- **Why:** 11 Nov, reviewer: «يحتاجك» in the app scoped reviews by "you manage the doer", WhatsApp by "a review round names you", with different caps and grouping, so «عندك N تنتظرك» could differ from the tab.
- **Check:** both read the same function (needs_you_items / my_needs_you). The QA case seeds one item for every branch of the scope (giver, reviewer, comment, question, cancel, request) and expects one N on the tab, its badge, Home, Tasks, WhatsApp and the report.

### R140 · A check that finds code by a text pattern also matches the code's other valid forms
- **Why:** 11 Nov, reviewer: the Hindi extractor looked for the text «registerStrings(», so a generic call «registerStrings<T>(…)» hid the whole «يحتاجك» screen from Hindi while the check said «0 need Hindi».
- **Check:** QA and build checks that search code match the other forms too (a generic fn<T>(, an alias). An extractor that reads nothing from a strings file that changed fails, never reports «0 missing».

### R141 · No pull-to-refresh spinner unless the person pulled
- **Why:** 11 Nov, Nouran (iOS): the Alerts screen showed the spinner and sat pushed down after every switch and each return to the app, because `refreshing` followed the query's isRefetching.
- **Check:** every RefreshControl uses PullRefreshControl / usePullRefresh (or a pull flag). A QA code check fails on any `refreshing={…isRefetching}` without one.

### R142 · An ask you can't give to that person goes to your manager as a request, never a stuck task
- **Why:** 11 Nov, owner: Nouran asked her manager in a chat; Muntej made it his task, the assign rule refused it quietly, and it sat on her list with a raw two-language error. «No one can send tasks to someone above them or in another team not at their level.»
- **Check:** before a hand-off (by itself, «أضف» in the app, «✅ لـ X» on WhatsApp) the assign rule is checked (assignable_for). If it says no, a task_request goes to the asker's manager. Her list says «أرسلتها لـX يقرر» and she can take it back. The manager's «يحتاجك» shows it with «أضفها لي / تجاهل», she's told the answer, and told again when it's done. The raw rule text never shows.

### R143 · What happens when a task is finished is the giver's to change
- **Why:** 11 Nov, Nouran: «لما تخلصها» showed only in the chat; on the task page the doer could have flipped it to «تنقفل لحالها» and skipped the review.
- **Check:** the task page shows it to everyone in words that say what will really happen. Only the giver side can switch it (a trigger refuses the doer), never once it's sent or closed, and each change is logged.


### R144 · A request leaves the asker's list in the decider's words, with no undo for what someone else made
- **Why:** 11 Nov, reviewer: after the manager answered, Nouran's list said «تجاهلتها» or «انضافت ✓ · رجّعها», as if she had done it, and the undo could only fail.
- **Check:** the found task and Home's «طلباتك» show who decided and what: «سمير أضافها ✓», «ما أخذها», «سحبت الطلب». Undo is offered only for her own ignore, her own withdraw, or her own add.

### R145 · Moving an action to a seat-aware *_as function moves the reads before it too
- **Why:** 11 Nov, reviewer: WhatsApp answered a request through answer_task_request_as, but first read the decision with the user session, which only sees the seat last opened in the app. A request on the other seat said «ما لقيت هالقرار».
- **Check:** in WhatsApp, rows for a seat-aware action are read with the service client and checked against the number's own seats before acting. A QA step runs it with the login last opened in the other company.

### R146 · A partial QA run selects a check with everything it depends on
- **Why:** 11 Nov, reviewer, on the QA split: a core check read an invitation made by a check that wasn't core, an edited check could run without the step that undoes its data, and a retried chat check was judged on both tries' tasks together.
- **Check:** a core check never reads state a non-core check creates. An edited check runs its whole area (the gate before a test release: every check of its file and area, and a changed data row or helper outside a check selects the checks it feeds; the background round and `--full`: the whole area). A file no area rule explains (anything under supabase/, the seed) selects every area. A check that's retried starts from clean state: it cleans up in finally and reads its time window inside the check. Only checks like that are in RETRY_AREAS.

### R147 · What we tell a store is what the app does, checked as a brand-new user on the reviewer's device
- **Why:** 11 Nov, Apple rejected build 2 again. On an iPad (the iPhone app in compatibility mode), "an error occurred when we tapped login", and our logs had nothing because the request never reached us. The screen also said "Work email", which made the app look company-only while we told Apple anyone can start free. Separately, the expo-audio plugin turned on background audio by default, which Apple flagged (2.5.4).
- **Check:** every sign-in failure shows its cause with a ref and reaches client_errors. Store answers are checked against the app as a new email on a fresh install, including an iPad running the iPhone app. A native plugin's default capabilities (UIBackgroundModes, permissions) are listed before each store build, and anything the app doesn't use is turned off.

### R148 · A failure report that exists because "the request never reached us" survives having no network
- **Why:** 12 Nov, reviewer, on the sign-in reports for Apple's iPad: the report was fire-and-forget, so in the exact case it was built for (no connection to our server) it would be lost too.
- **Check:** a report that can't be sent is kept on the device (with its ref and the phone's time) and sent on the next try; the server keeps a repeat once. Error texts are scrubbed of emails and codes on the server before they are stored.

### R149 · A job that can take minutes answers at once and reports through the database
- **Why:** 12 Nov, owner on the Google Meet page: "How can I know it is finished". «اقرا الحين» waited on one call to the server; the read took 4 minutes, the call gave up after about 3 with «Failed to send a request to the Edge Function» (raw English), and «آخر قراءة» never moved, though the server finished fine.
- **Check:** anything that can run longer than ~30 s (reading tools, imports, bulk work) starts on the server and answers at once. The work writes where it is to a row the app watches, so the screen shows progress and «خلصت ✓» even after you leave and come back. Only one run at a time per thing: a second tap or the scheduled job joins the running one, and a run that never ended is dead after a set time. A failure reaches the app as a kind (sign-in, tool down, AI off …) that it says in one plain sentence, never the raw error.
### R150 · A job left running in the background ends itself before the platform stops it
- **Why:** 12 Nov, reviewer, on «اقرا الحين» running in the background: a long Meet read can pass the function's ~400 s limit and get killed, and then the row says "reading" until it counts as dead, with no «خلصت» and no error. That is the owner's "How can I know it is finished" again.
- **Check:** a job started with EdgeRuntime.waitUntil has its own time limit below the function's (reads: 300 s). It always writes its end ('done', with what's left for next time, or 'failed'). The app still says something for a run that never ended («ما كملت القراءة هالمرة …»), never just stops spinning.
### R151 · Every place that builds a text gives it all its {{variables}}
- **Why:** 12 Nov, reviewer, on «اقرا الحين»: the hook gave `e_tool_down` its `{{retry}}`, but the tool card built the same text without it. i18next shows a missing variable as raw «{{retry}}», so the card would have said «Gmail ما رد: {{retry}}».
- **Check:** for each changed string with a variable, grep every `t('key'`/`` t(`e_${…}` `` call site and pass every variable. A text that several screens build comes from one shared helper.
### R152 · A QA listener on the shared page never fails other checks with navigation aborts
- **Why:** 12 Nov, reviewer, on the idea-check fix: a requestfailed listener writing into the shared errors list would fail every screen check, because each page.goto cancels requests (net::ERR_ABORTED), and a hung request left open would still abort inside the next check.
- **Check:** network failures go to their own list that only the check that needs them reads; aborts are ignored. A check that waits on a hung request ends it inside itself (about:blank) before it throws.
### R153 · Renumbering a rule updates every place that names it, in the same commit
- **Why:** 12 Nov, reviewer, before going live: a duplicate R149 was renumbered to R152 in RULES.md, but ACCEPTED.md still said «rule R149» for 0fce3e3. That pointed the record at another rule.
- **Check:** `grep -rn "R<old>" docs scripts` and update every hit, including past ACCEPTED.md lines.
### R154 · Home shows what needs the manager, not what Saree3 is doing
- **Why:** 19 Nov, owner, on Home's «اللي عيني عليه عنك» (five tall red cards, no order): "This takes space with no priorities … not urgent for me to see what Saree3 is doing".
- **Check:** a new Home block holds only things that wait on the reader (decide, answer, approve). Saree3's own work (watching, following up) lives in Tasks, the Saree3 page or the summary, never as a list on Home.
### R155 · Saree3 looks formal: the Muntej mark, calm motion, status never by colour alone
- **Why:** 19 Nov, owner: "Change Saree3 to be more formal to fit with big clients" (picked option 2: the mark, no face). The cartoon robot hopped, waved, cried and threw confetti on every screen.
- **Check:** `Munti.tsx` draws only the orb, the bolt (R157), ring and status sign; no face, arms, tears or confetti; the only motion is a slow breathe or one glow, and none with reduce motion. Each status has its own sign as well as its colour. Nothing drawn on top of the mark (like the floating button's count badge) may cover the sign. QA: «Saree3 is the formal Muntej mark».
### R193 · A migration is test-applied in a rolled-back transaction before it is reviewed or recorded
- **Why:** 4 Dec 2026, reviewer: a fix added `undo_task_changes_as` quoted with a single `# Muntej release review rules

This is the rulebook the code-review agent checks before every Muntej release (Expo app + Supabase server, Arabic first).
Every rule comes from a mistake that really happened in this project: the owner's complaint, the commit that fixed it, or a QA case.
Every new owner complaint adds a rule here (and a DB-judged case in `scripts/qa/cases.mjs`) before the fix ships.
Read a diff against every area it touches; a rule that fails blocks the release until it is fixed or the owner agrees.
Last updated: 2026-11-09.

---

## 1. Honesty of the chat and the AI

### R1 · Never say "done" unless the database changed
- **Why:** 2 Nov, Hoda's chat replayed in QA: Saree3 said tasks were made or changed when nothing changed; 5 Nov "Saree3 can't claim work it didn't do" (10e544e, 6a999a8).
- **Check:** any new reply path in `muntej-chat` / `whatsapp` that says تم / سويت / عدّلت / done / created must come after a successful write and use its result. The `CLAIMS_DONE` false-claim guard must still run on every reply.

### R2 · Never mention a card, button or link that isn't in the payload
- **Why:** 9 Nov, Nouran's screenshot "start hallucinating?": a «ايه» was told to "press Confirm on the card" and there was no card (499b4dc).
- **Check:** reply text that says بطاقة / card / اضغط / tap must ship with the matching payload key (`*_proposal`, `*_choice`, `confirm_*`). The prompt must not tell the model to mention cards on its own.

### R3 · Never claim a link to something that wasn't saved
- **Why:** 9 Nov (N14): "nothing in the UI shows that this task belongs to this objective". The objective card was never confirmed, but the chat said the task was under it (8e1e72c).
- **Check:** "under objective X", "linked to X" and "added to X" are said only when the id exists in the DB. When it doesn't exist, the reply must say so («ما ربطتها…»).

### R4 · A polite closing is not a false claim
- **Why:** 5 Nov: «ما يحتاج شي ثاني» and «تمام» got "I couldn't do it, nothing changed", because the guard read «تمام» as «تم» (023644c, 5e6ff04).
- **Check:** guard regexes need word boundaries. «تمام، على راحتك» must not match and «تم، سويتها» must match (QA "Saying nothing else is needed gets no error"). A reply that quotes real task titles is not a claim.

### R5 · Decide facts in code, not by trusting the model
- **Why:** 9 Nov: QA caught the chat still guessing «فيصل» when there were two Faisals, and "who is my boss" was answered wrong once even with the data given (620bcf6, 327b9a3).
- **Check:** ambiguity ("which one?"), permissions, counts and org facts (boss, team) are worked out on the server and returned as data or a forced answer. A prompt line asking the model to "be careful" is not a fix.

### R6 · Answer what's in scope, and say plainly what isn't
- **Why:** 9 Nov: closed tasks "can't be shown", and asking the manager for a budget approval was called out of scope (499b4dc). 2 Nov: out-of-scope asks must get one playful "I only do tasks" line and never a claim of setting something up (6e15871).
- **Check:** changes to scope rules must keep approvals, budget asks and closed tasks (`closed_tasks`) in scope. Out-of-scope replies offer to make it a task and claim nothing.

### R7 · Errors are a clear sentence in the person's language, with one retry
- **Why:** 28 Oct: the owner saw "Edge Function returned a non-2xx status code" (an expired sign-in), and 2 Nov the chat showed the server's English error (9b706ba, 734025e).
- **Check:** app calls to functions refresh on 401 and retry once, then show i18n text. Model refusals, malformed replies and 5xx errors retry once. No raw `error.message` is shown in the UI.

### R8 · Act only on what was really heard
- **Why:** 19 Oct: the transcriber invented names and sentences from silence. 22 Oct: noise turned into four "Contact X" steps that were added without asking (bc34012, 3a51794).
- **Check:** voice input shows "I heard: …" and waits for OK before writing. Very short recordings are dropped, and transcripts that only echo the name hints are rejected.

### R9 · AI is on unless the person turned it off; the iPhone app asks once first
- **Why:** 8 Nov, Apple 5.1.1(i)/5.1.2(i): an AI permission screen was added, and every OpenAI path checks it (ebffb28). 10 Nov, the owner: "AI should be allowed by default … no need to ask for permissions except the user stopped it so give him clear notification of this"; he picked "ask once on iPhone only" (migration 20261110140000).
- **Check:** every new or changed edge-function path that calls OpenAI checks `ai_allowed` (on unless `ai_consent = false`) and returns 403 `ai_consent_required` (or skips) when it is off; the iPhone app keeps its assistant off until the person answers the one-time screen; turning it off sends the one `ai_off` notice. The app never calls OpenAI directly.
### R10 · Send the AI only the person's own account
- **Why:** 22 Oct privacy fix: tool syncs gave the AI every company's people and open tasks (0111c68).
- **Check:** queries that build prompts are scoped to the caller's account and visibility, never a service-role select across accounts.

### R11 · Several people means one real task each, and later changes hit all of them
- **Why:** 4–5 Nov, Hoda's chat: one task for everyone with a junk title («حسب تخصصه»), and "make it Thursday" changed only the first task (10e544e, 2ae4b62).
- **Check:** chat create paths with several owners use `task.each` (a different title per field). "Make it X" after a create updates every task made in that turn. QA chat cases stay green.

### R12 · Update an existing task, don't make a duplicate
- **Why:** 4 Nov: "update Saad's task" created a new one. 5 Nov: duplicates were missed when Arabic words differed only by a glued و or ال (10e544e, a06bfc2).
- **Check:** duplicate and update matching normalises Arabic (و / ال / hamza / ة). Changes to matching keep the QA "Update Saad's task" case green.

---

## 2. Who owns, sees and can change a task

### R13 · Permission rules live in the database, so every channel follows them
- **Why:** 8 Nov: "give to your team and your level" was put in a DB check (`can_assign_to` trigger) so chat, mail, meetings and WhatsApp all obey it. People pickers use `assignable_people` (0d53d11).
- **Check:** no new permission logic only in the app or only in one function. A new write path must go through the RPC or trigger that enforces the rule. Refused writes must save nothing.

### R14 · Visibility: yours, your team's, what your team gave, what names you; admins see everything
- **Why:** 8 Nov, the owner: "Everyone should see his tasks and his team tasks only and other tasks he is mentioned in…" ("keep admin all") (0d53d11).
- **Check:** RLS changes on `tasks` keep the five `rules` QA cases green. `mentioned_ids` is filled by its trigger, not by the app. The team is worked out once per query, not per row (e213def: 203 ms down to 13 ms).

### R15 · Only whoever gave the task (or someone above, or an admin) can cancel it, and there is one Cancel
- **Why:** 9 Nov: "I should not be able to cancel a task I didn't create" and "make it only one option". Delete became Cancel, the record stays, and WhatsApp lost Delete (499b4dc).
- **Check:** every cancel or close button (app, chat card, WhatsApp) is shown only when `cancel_task` would allow it. When anyone else asks, the chat names who can. No hard delete of tasks.

### R16 · Done follows the task's rule: review by default, closes by itself, or closes when the giver is below you
- **Why:** 9 Nov (N3): no choice between auto-close and review. Also 9 Nov: "why should I send it to review?" when someone below him had to approve his work (243aee4, ecc5a95).
- **Check:** status changes go through `set_task_status`, which handles `closes_itself`, a doer above the giver, and admins. The owner can never approve their own work (6904451).

### R17 · Every role has working buttons on the task page
- **Why:** 9 Nov (N2): "I can't change the task status, I only have one CTA غيرها مع منتج". She was only the giver. 8 Nov: «اسأل» showed to the giver, and two taps set the task to 100% (d5ec1c7, d7eee3a).
- **Check:** a new or changed task-page bar must be tried as doer, giver, someone above and admin. Every button does a real server action for that role. "Ask" sends a question and fills nothing in.

### R18 · Act in the account the item belongs to, not the login's default account
- **Why:** 2 Nov: one number in two accounts, and WhatsApp taps answered "not found". 22 Oct: "switch to X" saved the chat under the wrong account and RLS refused it. 9 Nov: WhatsApp answered as the login that hadn't allowed AI (992e68f, 9a04ac6, 5b9f8f7).
- **Check:** code that resolves a profile from `user_id` or a phone number when several profiles exist must pick it from the task / decision / item. Account switches happen last in a turn.

### R19 · An empty seat looks at the person's other accounts
- **Why:** 9 Nov: Nouran's oldest (default) seat was empty, so the chat said she had no manager or team. 23 Oct: the super admin gave a task in an account with only himself, and nobody was told (fc2f684, 985de20).
- **Check:** "who is my boss/team", owner lookup and name hints use `you_in_other_accounts` or every account the person really belongs to (not the super admin's hidden seats). A task with no owner in a one-person account offers to switch.

### R20 · When a name fits two people, ask; never guess
- **Why:** 9 Nov (N10/N15): «نوران…» went to Nouranemira when Sameer meant N Emira. A DM went to a look-alike login (216c4fe, 9247e23).
- **Check:** owner resolution compares first names and initials across the team. If the message doesn't settle it, return a "which one?" choice and make no task. Keep QA "A name that fits two people is asked" and "not a look-alike login" green.

### R21 · Match people already in the team across Arabic and English
- **Why:** 1 Nov: reading a team made duplicate people («سمير» = Sameer, «فيصل الحربي» = Faisal Al-Harbi) (dc6ece0).
- **Check:** every team or people reader goes through the shared matcher. Unsure matches are asked ("Is this Sameer?"), and the server never adds an unanswered one.

### R22 · Invited (pending) people are part of the team and keep their tasks
- **Why:** 9 Nov: "tasks to non added users should be still on their side till they be active and remind them". Pending people were left out when reading tools, so their tasks had no owner (6795fea, 9247e23).
- **Check:** team lists given to readers include `pending`. Nothing reassigns or drops a pending person's tasks. `onboarding-nudges` reminds them every 2 days and logs it.

### R23 · "Active" means really signed in
- **Why:** 5 Nov: "You added 3 active but no one received the invitation yet…". Sending the invite made a login, and that alone said active (6a999a8).
- **Check:** status moves to `active` only on a real sign-in or opening the company. Delete then restore must not mark someone as joined.

### R24 · Test every RPC as an employee too
- **Why:** 1 Nov: "My name is wrong" failed every time for employees because `upsert_person` is managers-only. 22 Oct: admins couldn't save their own name (21e28ba, e136956).
- **Check:** a new flow for everyone must not call a manager-only RPC. Use an own-row RPC (like `set_my_name`). Role checks apply only to the fields that need them.

### R25 · Server functions check the caller's rights, not only the sign-in
- **Why:** QA invite cases: an employee must not get a colleague's join link (403), and someone in another company must not change a task ("Task not found") (90a98d6, 396f137).
- **Check:** every new edge-function action and `security definer` RPC checks the caller's role and account against the target row. Add a refused case to QA.

### R26 · "View as" changes only the screens, and the store review login stays a manager
- **Why:** 5 Nov: recording with the review login showed no Decisions, because the admin was in employee view (8b70cfc, 4cefc58).
- **Check:** view-as never changes server rights. Seed or role changes keep the review login a manager with a decision to show.

---

## 3. Tasks read from email, chats and meetings

### R27 · Only work asked of you or your team becomes a task
- **Why:** 4 and 8 Nov: "Still you are reading all emails regardless if it is task for me or not". Agent reports, sales pitches, cold outreach and newsletters became tasks (425c16a, 10e544e).
- **Check:** reader prompt or code changes keep the QA inbox "Not a task" cases green. System mail is skipped by headers and sender, and the message kind is decided first.

### R28 · In a direct message, what you ask goes to the other person, and what they ask stays yours
- **Why:** 5 Nov: "These 2 tasks are assigned to nouran I am sure". The DM cards said Sameer (6a999a8).
- **Check:** DM readers write "Direct message between: A, B". Code guards the owner and the model's pick never overrides it.

### R29 · Meeting tasks go only to people in the meeting; mail names the teammate or it's not theirs
- **Why:** 8 Nov: "this meeting was with Mohamed badawy… get tasks for them not any other persons". 28 Oct: the "only teammate" fallback gave chat work to the wrong person (254bbcb, f6bab21).
- **Check:** no fallback owner. A teammate gets work only when the source names them or they attended. Work for outside people keeps `owner_name` and `outside`.

### R30 · Your own asks to others are not your tasks, and news about others is not a task
- **Why:** 25 Oct and 4 Nov: own requests in chats, others' leave or done news, and shared articles became tasks (f87d4bd, d78159a, 497f433).
- **Check:** reader rules keep these exclusions. A manager keeps only approve / decide / sign / attend / reply work, and other work goes to the best fit, never the manager by default.

### R31 · A task from a tool says who sent it
- **Why:** 9 Nov: "why many tasks with no assignee, from where you get it" (ecc5a95).
- **Check:** paths that create tasks from tools set `tasks.external_from` and `source`. The task page shows «من: X · إيميل», never «لسه ما أحد».

### R32 · Never guess an email or a person from part of a name, and never suggest you to yourself
- **Why:** 5 Nov: "+ Add Nouran" opened an empty box. QA: "QA Nouran" must not match an address without her first name. 8 Nov: "Sameer Hosni" (him) was suggested to himself (6a999a8, 80b61f9).
- **Check:** email lookups need the full name or first name in the address. Self-matching covers chat names and initials («A. QA» = "Ahmed QA").

### R33 · Team from mail: Add or No on each person, outside people apart, and No is final
- **Why:** 8 Nov: "approve or reject one by one and keep emails out of the company domain" (e5f18f6).
- **Check:** undecided people come back next time, a No is never asked again, and Add asks "under whom" before adding.

---

## 4. Alerts and notifications

### R34 · One alert per action, and none to yourself (any seat of your login)
- **Why:** 9 Nov (N11): "I get notifications for actions I did as well", and the question arrived twice (25efa4d). 23 Oct: a new task sent two pushes (eb8611e).
- **Check:** a new alert kind that has its own message must be added to the skip list of the generic "changed for you" trigger. Alert inserts skip every profile of the actor's `user_id`.

### R35 · Claim alerts before sending them
- **Why:** 26 Oct: 5 pushes for 2 alerts at 7:00, because overlapping runs sent the same rows (1659523).
- **Check:** senders set `delivered_at` where still null (claim), then send only what they claimed. No direct `sendPush` outside `_shared/notify.ts` (3a49011).

### R36 · Prayer time holds everyday alerts only; work waiting on someone goes at once
- **Why:** 9 Nov (N21): review requests at 2:48 pm waited for Asr and arrived at 3:12, "send them at once". 2 Nov: support replies were held till morning (89bbbc7, 6e15871).
- **Check:** new kinds that wait on a person (review, question, decision, support reply) are added to `PRAYER_SKIP_KINDS`. After hours and Friday still hold everything else.

### R37 · Push only what needs a person now
- **Why:** 26 Oct: "Muntej should do it and only notify for critical / high risks or achievements" (fdeaffc, 2f4cabd).
- **Check:** a new push kind must say if it is an exception (always pushes) or everyday (counted against the budget). Tool sync, ladder nudges and wins go to the brief or Alerts, not a push.

### R38 · A tapped notification opens a real screen
- **Why:** 2 Nov: the grouped "N updates" push opened "Page could not be found" because its route was named `alerts`, not `/18-alerts` (a7d7511).
- **Check:** push `data.url` values are real route paths, and unknown links go Home. New routes are checked in QA `Open …`.

### R39 · Alerts go out in the reader's language
- **Why:** 23 Oct: an Arabic user got English pushes because the profile language was set only at sign-up. 5 Nov: "send task in english, but the recipient gets it in arabic" (c1065bd, 0763ce6).
- **Check:** alerts carry `title_ar`, use the translated task title, and wait at most 2 minutes for the translation (then send the original). Hindi is translated centrally in `_shared/push.ts` and `_shared/wa.ts`.

### R40 · Only offer a channel that can actually reach the person
- **Why:** 2 Nov: WhatsApp showed as "on" without a mobile number. 26 Oct: people added but not signed in were told "not linked" (f349c02, a7f3fbc).
- **Check:** channel toggles and rules depend on a linked phone or push token. Unreachable people get how to sign in.

### R41 · Reports don't go by email for now
- **Why:** 5 Nov: "i don't need email notifications for tasks, only the invitation to join the account for now" (18bba99).
- **Check:** report code doesn't add email unless the secret `REPORT_EMAILS` is `on`. QA "Reports send no email" must turn email on first, so it can't pass for the wrong reason (af9a995).

---

## 5. WhatsApp

### R42 · A question on WhatsApp shows how to answer, and the answer reaches who asked
- **Why:** 9 Nov (N17/N21): the manager answered on WhatsApp, "it said done, nothing changed on her side", and the message didn't say how to reply (0a20ceb).
- **Check:** new replyable kinds go in `REPLYABLE` with a «💬 رد عليه» button. The next message is saved with `add_task_comment` and alerts the other side.

### R43 · WhatsApp buttons follow the same rules as the app
- **Why:** 9 Nov: WhatsApp still had a Delete button after Cancel became giver-only. 2 Nov: taps went to the wrong account (499b4dc, 992e68f).
- **Check:** every WhatsApp action calls the same RPC as the app, signed in as the sender (a short-lived real session), with the profile taken from the item.

### R44 · One number in two logins: answer as the right profile, and send one report
- **Why:** 28 Oct: a number on several accounts got reports about different accounts than its buttons. 9 Nov: it answered as the login without AI permission (dcf8a7e, 5b9f8f7).
- **Check:** use `waProfileFor` (last used) for reports, and prefer the profile that allowed AI when none was tapped. Keep the QA source check.

### R45 · Respect the 24-hour window
- **Why:** 26 Oct: cards inside the window, an approved template outside it. Reports end with an OK button that keeps the window open. Nudges go on WhatsApp only inside the window (3664911, a7f3fbc, d788c82).
- **Check:** new outbound WhatsApp messages check the window. Outside it they use an approved template, never free text that Meta drops.

### R46 · Show that Muntej is working
- **Why:** 9 Nov: "I need some indication here that WhatsApp is working or thinking or reading" (8b47867, 2afdb9f, f05635f).
- **Check:** `handle()` calls `waTyping` first, then the «👀 قريت رسالتك» step line comes before the chat call, with a "still working" line after 6 s. Thanks and one-word OKs get none.

### R47 · Answer Meta at once, and verify the signature
- **Why:** 23 Oct: the webhook checks X-Hub-Signature-256 and works after the 200 (`EdgeRuntime.waitUntil`) so Meta never retries a slow voice note (877a9e8).
- **Check:** webhook changes keep the signature check and do no slow work before the 200.

### R48 · The WhatsApp number lives only on the Cloud API
- **Why:** 3–9 Nov outage: the number was likely added to a colleague's phone, and the "Subscribe webhooks" switch was off. Dry QA checks passed for two days (memory notes, 98d991d, 58d5c4d).
- **Check:** keep QA "Muntej's WhatsApp number is alive at Meta". Never put 0115209855 in docs or seed data as a phone to register.

---

## 6. Arabic, RTL and languages

### R49 · Every string goes through i18n, in en and ar, plus Hindi
- **Why:** CLAUDE.md rule. From 5 Nov, QA fails "Every app string has Hindi" without `npm run i18n:hi` (af7b7b8).
- **Check:** no hard-coded user text in `app/` or `src/`. New keys exist in en and ar, and `hi.generated.ts` is updated. Placeholders and plurals are unchanged (`scripts/check-strings.js`).

### R50 · Arabic is the default, and Hindi is only a choice
- **Why:** 29 Oct: the app starts in Arabic. 5 Nov: "arabic is the main". New people still start in Arabic (a2a5981, af7b7b8).
- **Check:** use `prefersArabic`, not `locale !== 'en'`. New profiles get `locale = 'ar'`.

### R51 · Speak as Saree3: Saudi, warm, short
- **Why:** 26 Oct, validation clients: "all content in the app seems clearly AI" (7f9f5c4).
- **Check:** new Arabic strings follow `docs/SAREE3_VOICE.md`: no «تم بنجاح» or «حدث خطأ», errors are on him, at most one emoji. Security, legal and data text stays exact.

### R52 · Text direction follows the app language, on Android too
- **Why:** 24 Oct: Arabic lines starting with a Latin name jumbled on Android. 5 Nov: "Text in Arabic should be rtl and English ltr" (81f8507, c1065bd, 6a999a8).
- **Check:** text uses `AppText` (which adds the RLM), not raw `Text`. No hard-coded `textAlign: 'left'` or `writingDirection` that ignores the language.

### R53 · Never put two names side by side with only an emoji or punctuation between them
- **Why:** 5 Nov, "Why iam receiving this": «هلا Sameer 👋 Nouran عطاك مهمة» displayed swapped. 1 Nov: "!" next to an Arabic name read like an extra letter (ce7960f, d79b2b8, 21e28ba).
- **Check:** Arabic templates keep a word between two `${name}` values. Titles and names inside Arabic lines are bidi-isolated (84fffc2, 2a98cb5).

### R54 · Arabic must not be clipped on Android
- **Why:** 22–23 Oct and 1–2 Nov: the last word or letter was cut («يتوفر», «مدير» → «مدي», «هالشهر» → «هالشه») (71fbdc9, ce9d584, dc6ece0, 734025e).
- **Check:** `AppText` keeps `textBreakStrategy="simple"` and its side padding. Chips and tabs don't fix a width on Arabic text. Look at the screenshots for cut text.

### R55 · Arabic counts and plurals are right
- **Why:** «2 أشياء» → «شيئين» (ce6bc40); «وصلت مهمة / مهمتين / N مهام» (1659523); plurals fell back to English (da0bf1f).
- **Check:** counts use i18next plural keys (zero/one/two/few/many/other in ar), never number + one fixed noun.

### R56 · Gregorian dates, 0–9 digits, and read Arabic digits that people type
- **Why:** 25 Oct: server dates came out Hijri (ar-SA default). 26 Oct: the Arabic-Indic zero looked like the separator dot. 26 Oct: Paste code silently failed on Arabic digits (0709cac, 8679aac, 084cd04).
- **Check:** server `toLocale*` calls set the Gregorian calendar and Latin digits. Parsers of codes and number lists accept ٠–٩ and spaces.

---

## 7. UI

### R57 · Show the owner a mockup before building UI
- **Why:** 8 Nov: "From now if I asked for any UI updates show me example so I can decide before proceeding" (memory; e.g. cde2ee3 "option 1").
- **Check:** a UI diff has a mockup the owner picked (in `design/examples` or noted in the commit). If not, stop and ask.

### R58 · No design or demo numbers shown as real
- **Why:** 2 Nov: new users saw the design's sample numbers. 9 Nov (N5): Busy showed 3 fixed tiles ("30 s", "awkward talks"). 9 Nov (N7): Thanks was a demo that saved nothing (d9d6cab, 9a8dee0, 2063765).
- **Check:** no literal stats in screens. Empty data shows real zeros and `EmptyCard`, and any example is marked with `SampleTag`. A screen that looks like it sends must write to the DB.

### R59 · Buttons never stretch on Android
- **Why:** 23 Oct: the tip button and the empty-Tasks button ran down the screen. 8 Nov: "Asked to make task completed and design crashed" when Undo grew into a tall pill (736f947, 06ec3f5, 7c1e322).
- **Check:** no `flex: 1` button inside a column. `CardButton` under another button is `stacked`. Gradients are an absolute-fill background, not what sizes the button.

### R60 · Main buttons always show their label
- **Why:** 5 Nov: "Empty button and I don't know what to do". The gradient didn't paint, and the label was white on nothing (18bba99).
- **Check:** a gradient button has a solid token colour under the gradient (QA "A task's main button keeps its label readable").

### R61 · Loading, empty and error states on every screen, and loaders stop
- **Why:** 8 Nov: tool page loaders never stopped. 9 Nov: the Decisions header was empty while cards loaded (b01e58c, 83bcf73).
- **Check:** every query-driven screen handles loading (`LoadingCard`), empty and error, and spinners stop on error.

### R62 · A tap answers at once
- **Why:** 5 Nov: "Everything takes time to be applied". 9 Nov: "loading again for seconds after assigning" (023644c, 3be228e).
- **Check:** decisions and task buttons are optimistic and roll back with a message on failure. No pull-to-refresh spinner on a save, and no waiting on a full refetch.

### R63 · Anything that shows a task can be tapped to open it
- **Why:** 9 Nov (N16): «تنتظر منهم» showed "a task that is pending, but unclickable" (e23c409).
- **Check:** new task rows and cards are `Pressable` and open `14-task-detail?id=`.

### R64 · A tab tap opens the tab fresh
- **Why:** 9 Nov (N13): tapping المهام from the chat opened an empty, old filtered list (`?ids=` stuck) (5d1b6f0).
- **Check:** params from deep links or Saree3 links (`ids`, `filter`) are cleared on a tab press.

### R65 · Nothing floats over buttons, titles or the keyboard
- **Why:** 23 Oct: floating Saree3 sat on the Add / Edit / Ignore buttons. 9 Nov: the header needed room for his button. 22 Oct: on Android the chat box stayed under the keyboard (71ed96a, cde2ee3, 9a04ac6).
- **Check:** new screens with bottom buttons hide or offset Saree3. Forms use `KeyboardAvoidingView` with "padding" on Android.

### R66 · Titles, dates and filters are never cut or squeezed
- **Why:** 23 Oct: the message date was cut ("الخميس، 22 أكتوبر · 6…"). 1 Nov: the Team title became a column of letters. 5 Nov: filters were cut instead of wrapping (94542d7, dc6ece0, 6a999a8).
- **Check:** no `numberOfLines={1}` on dates or key info. Rows of chips wrap. Test at 375 px wide in Arabic and Hindi (QA checks no horizontal overflow).

### R67 · Touch targets ≥ 44 px, and colours only from tokens
- **Why:** CLAUDE.md conventions. A dark theme must stay possible.
- **Check:** no hex colours outside `src/theme/tokens.ts`. Pressables are ≥ 44 high, or have hitSlop.

### R68 · An overlay or one failing request can't blank the app
- **Why:** 22 Oct: sending feedback blanked the app (`.catch` on a Supabase request, which has none), and an overlay render error caused a white screen (c9a94e8, b9a18e1).
- **Check:** overlays sit in `QuietBoundary`. Supabase calls use `{ error }` or try/await, not `.catch`.

### R69 · Every new feature is announced and starts in testing
- **Why:** 23 Oct, asked twice: "anything new added, Saree3 should highlight it…". 6 Nov: test before live (memory; 28b64bb, 6c8fa72).
- **Check:** a new user-facing feature has a `features` row (`testing = true`, en/ar benefit), a `FEATURE_PLACES` entry, a `TourTarget`, and `feature_on('<key>')` on its server actions.

### R70 · Older builds never crash on new native code, and updates never restart mid-flow
- **Why:** 25–26 Oct: the Intercom native SDK crashed builds without the module. 2 Nov: an OTA restart closed onboarding by itself (cf1ec82, 6589d0b, d9d6cab).
- **Check:** native modules are guarded by build or availability. The update restart stays deferred during sign-in, onboarding, setup chat and recording.

---

## 8. Data and migrations

### R71 · Never delete data without asking; cancel keeps the record
- **Why:** CLAUDE.md rule 5. Undo cancels and never deletes (d725484). A member who deletes their account leaves their tasks in place (6ffbbb6). Cancel replaced Delete (499b4dc).
- **Check:** no `delete from tasks/profiles/...` in app paths or migrations without the owner's OK. Deleting people uses status `deleted` with restore.

### R72 · Every action Muntej takes is logged in activity_log
- **Why:** CLAUDE.md convention (who, what, why, undoable). Busy taken back, reminders and moved tasks are all logged (0ad8a45, fdeaffc).
- **Check:** a new autopilot, AI or server action writes an `activity_log` row with its reason and undo data.

### R73 · Database functions must reference columns that exist
- **Why:** 4 Nov: "Request proof" was broken for every manager since 29 Oct (`column "account_id" does not exist`) (396f137).
- **Check:** plpgsql changes pass the QA plpgsql_check sweep. Be careful with columns tasks don't have (`account_id`).

### R74 · Apply migrations as UTF-8
- **Why:** 26 Oct: an Arabic What's new row was stored garbled and the owner saw it (memory; also 1473427 for SMTP subjects).
- **Check:** use `Get-Content -Raw -Encoding UTF8`. After Arabic data, `title_ar like '%Ø%'` must return no rows.

### R75 · Values used everywhere come from one trigger or rule
- **Why:** 8 Nov: budget made clarity under 100% in some places but not others, so clarity became a trigger. 4 Nov: chat, Home and the morning report gave different late counts (75b90b9, 10e544e).
- **Check:** counts and scores reuse the shared rule. Late = past due and not finished; submitted is not late (1e7962a, 0870ed1). Budget is never "missing".

### R76 · Race-safe writes
- **Why:** 23 Oct: two checks saving the same message failed the whole sync. 5 Nov: a translation request during a translation was forgotten (06ec3f5, addac6b).
- **Check:** unique conflicts return the existing row. Jobs claim work (claim/release, `delivered_at`) and a sweep retries lost work.

### R77 · Clean text before saving
- **Why:** 8 Nov: an invisible NUL character in an answer stopped the chat from saving (9561961).
- **Check:** model output and imported text are stripped of control characters before insert.

### R78 · Secrets stay on the server
- **Why:** CLAUDE.md rule 5. WhatsApp checks show which app owns the token but never the token itself (039b17e).
- **Check:** no keys in app code, `EXPO_PUBLIC_*` or logs. New secrets go through `supabase secrets` or Vault.

---

## 9. Release process

### R79 · Every complaint becomes a DB-judged QA case before the fix
- **Why:** 4 Nov: "enhance the testing tool… to be more accurate and mature". The old QA only checked that things responded (memory; 10e544e).
- **Check:** a fix commit for a complaint adds or extends a case in `scripts/qa/*.mjs` that judges the DB result. Cases restore what they changed (70c67e5) and can't pass for the wrong reason (af9a995).

### R80 · QA green before any ship
- **Why:** 28 Oct: "why are you not creating a tool to test any enhancement before applying it". Blank buttons and a broken first sign-in reached the phone (ce6bc40).
- **Check:** `node scripts/qa/run.mjs` is all green (delivery warnings allowed). Since 11 Nov (owner: QA took too long), a test release runs the core checks plus every area its changes touch (scripts/qa/core.mjs), and `ship --live` runs `--full` on exactly the tested code. AI-judged inbox checks and network blips (not a 500 from our own functions) get one second try, and the report lists every check that passed only on its second try, and every check left out. Android-only bugs need a source check, because the web can't show them (7c1e322).
  Since 20 Nov (owner: "Loooooong time for testing … testing only new things and related updates"): an area that came out all green is saved with its commit (qa-out/green.json) and not run again while nothing of it changed (its files, its QA checks; `code`: nothing at all), for 24 h; the reset, sign-ins, WhatsApp number and email always run. Every file that can change the product invalidates something: a file no area rule explains (package.json, app.json, assets, configs) reuses nothing, and anything ship is about to deploy under supabase/ drops every green, the screens too, before the deploy starts. A second try (just the failed areas) only when every failed area is AI-judged or browser (inbox, chat, numbers, ai, translation, hindi, screens, flows, whatsapp), with no 500 from our functions and no run that stopped part-way; an area that needed it twice in a row fails the third time. The first try's report is kept (qa-out/report-first-try.md) and the second lists what failed first.
  Since 4 Dec 2026 (owner: "only the high, the critical test case scenarios … which is actually showstopper", then "run in the background another round of the QA" while he tests; over 15 minutes is a gap): a test release waits only for the gate (`run.mjs --gate`): the core checks plus every check in the same file and area as a check added or edited since the last test release. After the release, `run.mjs --rest` runs every check of what changed in the background (R187). Minor failures there (look, text, fonts) don't block the test release: they go on the next list. `ship --live` still runs `--full`.

### R81 · deno-check every changed edge function and everything that imports it
- **Why:** 24 Oct: a duplicate `const` in `_shared/intake-core.ts` took down email reading, chat and WhatsApp for about 20 minutes (88c850e).
- **Check:** a diff under `supabase/functions/_shared` lists every importer and passes `deno check` with 0 errors.

### R82 · Server code is live before the QA cases that need it
- **Why:** 5 Nov: ship runs QA before migrations, so new cases failed until their migration and functions were deployed (memory).
- **Check:** apply migrations and deploy functions first, then ship. Only one ship at a time.

### R83 · Test release first; live only when the owner says so
- **Why:** 6 Nov: "Uploading all new enhancements directly to the live is not the best option" (6c8fa72).
- **Check:** `ship.mjs "msg"` goes to Muntej Test. `--live` is never run without the owner's approval in chat. When working through a comment list, ship once at the end (9 Nov memory).

### R84 · The backlog moves with the code
- **Why:** 23 and 27 Oct: "one page called backlog", "auto update the backlog" (memory).
- **Check:** the release commit updates `docs/BACKLOG.md` (in testing, done, what's left).

### R85 · Nothing in a release needs the owner at the PC
- **Why:** 27 Oct: a GitHub sign-in window on the PC blocked work until he was back at the desk (memory).
- **Check:** owner steps are phone links or codes. Builds go through GitHub Actions. Bump the version only together with a build.

---

## 10. Complete the journey (both sides of every flow)

### R86 · Agreeing to "busy" moves the task and tells the asker
- **Why:** 9 Nov (N6): "although I refused the task or said I was busy it is still showing on my tasks". Approval only sent an alert (0ad8a45).
- **Check:** resolving a decision changes the task (owner, date, status), stops the old reminders, logs it, and alerts the asker with what happened.

### R87 · A request reaches the right person in the asker's own words, and the answer comes back
- **Why:** 9 Nov (N4): Busy sent an AI line, not her words. (N9): an approval asked in the chat never reached the manager. 25 Oct: "too busy" reached "no one" (56efae9, 5e6ff04, 0709cac).
- **Check:** requests go to whoever gave the task (else the manager), store the person's text unchanged, tell the sender it reached them, and send the answer back as `request_answered`.

### R88 · Comments, more time and questions land on the other side
- **Why:** 9 Nov (N2/N20): the doer's questions, due-date ask and refusal "didn't show on the manager's side" (d5ec1c7, 4e08668).
- **Check:** each new doer action creates an alert for the giver and shows in their «يحتاجك» tab. An approved extension moves the due date and the reminders (6530ae3).

### R89 · A screen that looks like it acts must really act
- **Why:** 9 Nov (N7): the thank-you was a demo. 22 Oct: adding someone on Team never emailed them (2063765, 190b693).
- **Check:** for every send, invite or thank button, follow it to the DB row and the alert or email it causes. Add a QA case.

### R90 · Joining is announced to both sides
- **Why:** 4 Nov: "I downloaded the app, but never found any notification to join". 8 Nov: "Notify me if anyone I invited joined… and remind him of his tasks" (90a98d6).
- **Check:** being added to a company alerts the person in their current company. A real join alerts the inviter and reminds the person of waiting tasks.

### R91 · Finish where the problem shows
- **Why:** 9 Nov: "if task already done let the user finish it from this page, not assign then transfer it to the tasks page then approve it" (3be228e).
- **Check:** decision cards and alerts offer the action that ends the matter («✓ خلصت أصلاً», approve), not just a link to another screen.

### R92 · A new action gets its own status, never one whose triggers mean something else
- **Why:** 9 Nov, first reviewer run: «✓ خلصت أصلاً» saved decisions as `approved`, so a "more time" card moved the due date and told the doer "gave you more time", and a "busy" card took the task back (fixed with `finish_from_decision` + status `finished`).
- **Check:** a new outcome / button that writes an existing status (decisions.status, tasks.status, reviews.decision…) must be checked against every trigger on that table; if any trigger means something else, add a status or a dedicated RPC.

### R93 · A new status is handled everywhere it can show, and in the generated types
- **Why:** 9 Nov, second reviewer pass: decision status `finished` was handled in the triggers but the asker's Home (MyRequests) read it as "declined" («ما وافق هالمرة»), and `database.types.ts` didn't list it.
- **Check:** a new decision / task / review status → every screen that labels decided items (MyRequests, NeedsYou, task page, Decisions) has a branch for it, and `src/lib/api/database.types.ts` lists it.

### R94 · Closing or cancelling a task resolves every other open decision on it
- **Why:** 9 Nov, third reviewer pass: «✓ خلصت أصلاً» closed the task but left a second pending card (busy / more time) on it; approving that later would move a done task's date or owner.
- **Check:** any path that closes or cancels a task also resolves the task's other `pending` decisions (and tells their askers once).

### R95 · The super admin's console seat gets no notifications; one person, one message per moment
- **Why:** 10 Nov: two morning reports landed on one phone at 8:00, WhatsApp from the Super account seat (5 decisions) and a push from T2 (0 decisions), with different numbers. The owner: "Super admin should not receive notifications here. It should be a dashboard in the app".
- **Check:** any new push / WhatsApp / email / report path skips `role = 'super_admin'` seats (use `consoleSeats` / `sendPush`, or `.neq('role','super_admin')`); a phone or login with seats in two companies says the company first ("T2 · …"); WhatsApp picks one seat per phone (`waProfileFor`); the push and WhatsApp versions of a report show the same numbers on the same first line.

### R96 · One report, one source line
- **Why:** 10 Nov, reviewer on R95's fix: the push opened with "in progress · late · done" while the WhatsApp template (outside the 24 h window, the usual case at 8:00) said "risks · need you · wins": two numbers for one morning.
- **Check:** a report sent on several channels (push, in-window WhatsApp, WhatsApp template, email) builds every channel's first line from the same field; no channel gets its own summary string with other numbers.

### R97 · A heading added before an RLM-wrapped message keeps the RLM first
- **Why:** 10 Nov, reviewer pass 2: «*T2 · مهمتك*» was put on top of WhatsApp cards that `rtl()` had wrapped; the Latin "T" became the first letter and flipped the whole Arabic bubble left to right.
- **Check:** any prefix or heading added in front of a WhatsApp or push text wraps the final text in `rtl()` / `rtlSafe()` again.

### R98 · On one number with several seats, a typed answer goes to the seat that asked for it
- **Why:** 10 Nov: Nouran tapped «↩️ رجّعها» on her T2 seat; her typed reason went to her other seat (picked for typing), which had no pending note and didn't know which task.
- **Check:** any WhatsApp step that waits for the next typed message (`wa_pending` note/cm/obfix…) is found from whichever seat on the number is waiting, not only the one picked for typing.

### R99 · A "picked the wrong seat" QA case rebuilds the competing state
- **Why:** 10 Nov, reviewer on R98's fix: the first case passed on the old code too, because nothing on the other seat competed (no newer pending row, AI allowed on both).
- **Check:** a case for a wrong-seat or wrong-account fix recreates what the other seat had (a newer pending row, AI consent on one seat only) and is shown to fail on the old code.

### R100 · A QA case that needs a second seat gives it a login first
- **Why:** 10 Nov, reviewer pass 2 on R98: the two-seats case could never pass, because the QA seed clears every test person's login and WhatsApp only finds seats with one.
- **Check:** a case that needs WhatsApp or the chat to find another QA profile calls `jwtFor(profile, account)` first.

### R101 · A release sends only the code it checked at the start
- **Why:** 10 Nov: a release started at 319aade; while QA ran, the «رجّعها» fix was committed and the release deployed `whatsapp` from the working folder before any review, then tagged `testing` past it.
- **Check:** `scripts/ship.mjs` saves HEAD after the ACCEPT check and stops before QA, the database, the server and the app update if HEAD moved or code outside `docs/review/`, `docs/BACKLOG.md`, `scripts/release/` is uncommitted. Nothing is committed while a release runs.

### R102 · From connected tools, only work asked of the person, or their own ask handed to a teammate
- **Why:** 10 Nov, Nouran: "these are the tasks people ask me PLUS the tasks I ask to people, we need only the ones addressed to me … disregard any task that is sent from my email to others … assign them to other users if they are already on Montej … auto cancel the task if the user responded already". Replaces the 8–9 Nov behaviour of listing her asks to her for an OK (R28/R29).
- **Check:** a mail / chat / meeting read from a connection keeps only `asked_of_user` work, or `asked_by_user` work whose owner is a teammate on Muntej (created as their task at once, not listed); work between other people and asks to people not on Muntej are dropped; the user is known by their addresses too (profile email + connected accounts), not only their name; earlier messages of the conversation are context only; waiting work the new messages show handled closes by itself and is logged.

### R103 · A question about a task is answered on the task, and leaves "Needs you" however it was answered
- **Why:** 10 Nov, the owner: "those questions I want to be able to answer them over whats app". «رد عليه» only added a comment: the due date / definition of done / budget stayed empty and the question stayed open.
- **Check:** answering a `detail_asked` (WhatsApp «✍️ جاوب», the app, the chat) fills the field through `answer_task_detail` or a task edit; the `clear_answered_questions` trigger marks the question read; the asker gets one clear `request_answered` line; dates in free words go through `readWhen`, and unclear ones get quick buttons, never a guess.

### R104 · Alert text is the person's words or Muntej's own sentence, never an internal note
- **Why:** 10 Nov: Nouran's WhatsApp showed "Owner, 9 Nov: the chat sent «نوران» to Nouranemira…" and "N is at 4 h of 40 h this week.": `activity_log.reason` became the alert body.
- **Check:** `notify_subject_of_change` (and any new alert from the log) shows `reason` only for the person's own note (`sent_back`); `reason` is for the log, written for the team.

### R105 · An automatic close or hand-off decided by the AI goes through the same path as a person's tap, and the person can undo it
- **Why:** 10 Nov, reviewer: the tools reader first closed "already answered" tasks with a direct service-role status update: no review rules, other decisions left pending, not undoable.
- **Check:** AI-decided closes use `close_by_reply` (or the status RPC a tap uses): own work only, other pending decisions resolved, the owner told, logged undoable by them (`undo_task_changes` allows 7 days for `closed_by_reply`). Never `update tasks set status` from a function.

### R106 · A count of "what needs you" is the same everywhere: the number of things «وش يحتاجني» lists
- **Why:** 10 Nov, the owner: "Is it only 1 needs me or 23?" — the midday report counted 30 tools tasks as one line («1 تحتاجك»), and «وش يحتاجني» a tap later listed 23.
- **Check:** any "need you" number (reports, push, Home, WhatsApp) comes from the same list (`needsYouCards`, or the same items it lists), counting each item, not each line or group.

### R107 · An automatic Muntej status change uses Done's close-or-review rule
- **Why:** 10 Nov, reviewer pass 2: `close_by_reply` closed any self-given task, but a Done tap from an employee with a manager sends it for review.
- **Check:** any server-side close mirrors `set_task_status`'s `can_close` for the owner (closes_itself, admin, nobody above, or the giver below); otherwise it goes to `submitted` with a review round, logged and undoable. Testers are a login (any seat), the same in `feature_on_for` as in `is_tester()`.

### R108 · A late undo never overrides someone else's decision
- **Why:** 10 Nov, reviewer pass 3: a reply-close sent for review could be undone for 7 days, even after the manager approved it.
- **Check:** an undo allowed for longer than 5 minutes refuses ("it moved on since") once the task's status changed or a review was decided after the change.

### R109 · A test build never shares the store app's identity
- **Why:** 10 Nov, reviewer pass 4: the first iPhone test profile built `sa.muntej.app` on the Muntej Test channel and uploaded it to the store app in App Store Connect, where it could be picked for Apple's review.
- **Check:** every test build profile sets `APP_VARIANT=test` (its own bundle id / package, name, App Store Connect app or Play listing, provisioning profile); the store app only ever gets `production` builds.

### R110 · A chat answer that promises a list shows the list from the data
- **Why:** 10 Nov, QA: «عطني كل مهامي حتى القديمة والمقفلة» was answered «هذي كل المهام اللي تخصك بما فيها القديمة والمقفلة:» and nothing after it.
- **Check:** questions whose answer is a list (closed / old tasks, and any new kind) get the rows filled in by the server from the context, never left to the model alone.
- **Also (20 Nov, QA):** the model's own list named 2 old tasks and left out the newest. Once the trigger fires, the server's list replaces the model's every time; the model's text is kept only as a one-line intro with no task names (its context holds other people's rows). A heading the server writes names whose list it is (yours or the named person's), never a fixed "your".

### R111 · A server rewrite of a chat reply never weakens a guard, and fires only on its own wording
- **Why:** 10 Nov, reviewer: the closed-tasks list made the false-"done" guard skip the reply (its titles looked like proof), and its trigger fired on "on hold" («hold» ⊃ «old»), «خلصت المهام كلها», "how many tasks are done".
- **Check:** text the server adds is excluded from the guards' "proof"; triggers use word boundaries and a clear intent (a request to see / list), skip yes/no, count and first-person questions, and have a QA case with nearby wording that must not fire them.

### R112 · Arabic patterns on the server never use \b; names match whole words
- **Why:** 10 Nov, reviewer: `/^(هل|كم)\b/` never matched (JS `\b` treats Arabic letters as non-word), «كل» matched inside «مشكلة», and the name «مها» matched inside «مهامي».
- **Check:** Arabic regexes use `(^|\s)…(\s|$)` or lookarounds; a person is found from a message by whole words (with و/ل/ال stripped), never `includes`; two people who fit → ask which one.

### R113 · A server list that finds nothing, or isn't sure who, still answers
- **Why:** 10 Nov, reviewer pass 3: when two teammates fit the name or nothing was closed, the closed-tasks block left the model's bare «هذي مهام … المقفلة:» (the R110 incident again).
- **Check:** a trigger that decided to fill a list replaces the reply with "none" or a which-one question naming the people when it has nothing to show.

### R114 · A which-one question's chips settle the choice when tapped
- **Why:** 10 Nov, reviewer pass 4: «مهام مهند الأول المقفلة كلها» still fit both «مهند»s (only first names were compared), so the same question came back forever.
- **Check:** once two people fit, the one matching the most of their other name words wins (a family name both share never keeps both); a QA case taps a chip's text, also with a shared family name, and expects exactly one person, no second question.

### R115 · Every message Muntej sends is checked as the person reads it
- **Why:** 10 Nov, the owner ("unclear", "why we are not getting this in QA activities? we should add these scenarios every time"): «من أدواتك: لقيت مهمة وحدة لك، تنتظر موافقتك» named no task and had no buttons; Nouran replied «ايه هي؟» and Saree3 answered about another task. QA had checked that the alert existed, never what it said.
- **Check:** a new or changed notification (push, WhatsApp, report line) has a QA case that reads its words as the person: it names the thing (task, person, number), has a way to act or open it, and the natural next reply («ايه هي؟» / "what is it?") is answered about that same thing.

### R116 · A follow-up to an alert uses the exact items it named, on any seat of the login
- **Why:** 10 Nov, reviewer: the «ايه هي؟» answer and the WhatsApp cards came from "the 10 newest waiting items", so an alert could name «X» and show three others; and only the picked seat's alerts were looked at.
- **Check:** an alert about specific items keeps their ids (in its key or a column) and every follow-up shows exactly those; "what is it?" looks across every seat of the number; with no card for it, the task itself is shown, never a guess.

### R117 · A follow-up that branches has one QA step per branch
- **Why:** 10 Nov, reviewer: «ايه هي؟» has four outcomes (the alert's items, the task's card, the task as yours with buttons, the task someone else does) and only the first was tested; the two-seat step didn't make sure the alert was on the seat WhatsApp did not pick.
- **Check:** each branch of a follow-up gets its own QA step, and a "wrong seat" step forces which seat is picked before testing the other one.

### R118 · A card asking for an OK carries what's needed to decide
- **Why:** 10 Nov, the owner, on the WhatsApp tools cards: "Need some info on the task like from whom and when or any other important things to help me to confirm".
- **Check:** an approve / ignore card names who asked, when, where (mail subject / chat), a short quote of their words, the due date and who it would go to — whatever the item has; QA reads the card and expects them.

### R119 · "From whom" names a person, never a place
- **Why:** 10 Nov, reviewer: the tools card fell back to the item's sender, which Google Chat fills with the space name when several people wrote, and Meet with "Google Meet": «من Availo team».
- **Check:** a "from" shown to people comes from a field that names a person (the asker, or a one-message sender); channel, space and meeting names are shown as where, not who.

### R120 · A QA guard is loosened only for the wording that failed
- **Why:** 10 Nov, reviewer: the harness's false-claim check was skipped for any message ending in ؟, but Saudi requests are usually questions («ممكن تعطي فيصل مهمة التقرير؟»).
- **Check:** an exception in a QA guard names the exact pattern that failed (here: a message starting with a question word), never punctuation or other traits real requests share.

### R121 · A long WhatsApp list is the drop-down, one row per item, and a row opens it
- **Why:** 10 Nov, the owner, on the 14-line tools text («I think there is better than the view»), picked option 2: WhatsApp's own list.
- **Check:** a list of things to decide on WhatsApp uses `waList` (rows: numbered title ≤ 24, "who · when · due" ≤ 72, «شوف الباقي» past 9); each row's tap shows that item's full card; QA reads a row and taps it.

### R122 · Paged or follow-up lists keep the numbers of the first list
- **Why:** 10 Nov, reviewer: «شوف الباقي» rebuilt the tools list fresh, so after one approval the row labelled «10.» was another task and a typed «10» approved something else.
- **Check:** every page and every typed number points to the refs saved with the first list; handled items drop out, numbers don't shift.

### R123 · WhatsApp buttons in one message never share an id
- **Why:** 10 Nov, Nouran: «جاوب» on a due date got no reply — «بعد 3 أيام» fell on Friday → Sunday, the same as «الأحد الجاي»; WhatsApp refused the message and sent nothing.
- **Check:** `waButtons` drops repeated ids; generated choices (dates…) are de-duplicated before they become buttons; QA checks the ids are distinct.

### R124 · A QA case that sends a typed command checks everything the command touches
- **Why:** 10 Nov, reviewer: the «10» case expected the 9th task to stay waiting, but «10» approves 10 and ignores the rest of the list; and it would have ignored the QA manager's other waiting items without putting them back.
- **Check:** assert the command's full effect (approved and ignored), set aside the other rows it would change and restore them in `finally`.

### R125 · What a task says is shown as words, and a question about it is answered where it's shown
- **Why:** 10 Nov, Nouran: "I still don't see my definition of done on the UI … I can't answer the definition of done or see that question on the task itself" — the task page used the definition of done, budget and description only as ✓ in the clarity ring, and the doer's question lived only in alerts / WhatsApp.
- **Check:** every field a task carries that people set (definition of done, due, budget, description) is visible as text on the task page; an open question about the task is shown on it to whoever can answer, with the answer saved there (answer-detail → answer_task_detail) and cleared everywhere.

### R126 · The database decides whose row it is, never a value the app loaded earlier
- **Why:** 10 Nov, QA: «Send an idea» failed in most runs — the app sent the profile and account it had loaded, but the policy accepts only current_profile_id(); after a seat switch they differ.
- **Check:** inserts whose policy checks `current_profile_id()` let the database fill the owner and account (a BEFORE INSERT trigger or a default), and the app doesn't send them.

### R127 · A file upload follows the same seat rule as its row
- **Why:** 10 Nov, reviewer: ideas were fixed to take the server's seat (R126), but their files were still uploaded to the folder of the seat the app had loaded, and the storage policy checks current_profile_id().
- **Check:** when the database decides a row's seat, uploads for that row use the seat the server sees (current_profile_id) too.

### R128 · A "must not be treated as" QA case uses data that really trips the matcher
- **Why:** 10 Nov, reviewer: the same-first-name case used «Ahmed Twin», which never fit the user's names, so it passed without the fix.
- **Check:** the case's names / data fit the matcher it guards (here both the user and the teammate), and it fails on the code before the fix.

### R129 · A direct message still finds the other person when they share the user's first name
- **Why:** 10 Nov, reviewer: with «Ahmed QA, Ahmed» both names fit the user, so the other person came out empty and the direct-message rules stopped applying.
- **Check:** when every header name fits the user, the other one is the name that isn't exactly theirs, matched among teammates other than the user.

### R130 · A send never waits on something the server already knows, and its failure says why
- **Why:** 10 Nov, QA: «Send an idea» kept failing with «ما قدرت أرسلها» and no clue; the screen stopped with «Not signed in» because the loaded profile wasn't there yet, though the database fills in the seat itself.
- **Check:** a mutation needs only what the server can't work out (the seat comes from current_profile_id()); every onError or catch that shows a failure note also logs the real message (console.error), and an error the server returned is never replaced by a guess like «Not signed in», so QA shows the cause.

### R131 · Whoever the server lets cancel a task sees Cancel, and a cancel can always be brought back
- **Why:** 10 Nov, owner: «Already deleted but still there». A task from his own email, his to do, had no Cancel: the page offered it only to a giver who isn't the doer, though can_cancel_task allowed him. And a cancel was one-way.
- **Check:** every Cancel button follows canCancel() (the app's copy of can_cancel_task), on the task page and on list rows; the doer of a task someone else gave gets «اطلب إلغاءها» instead; cancel_task remembers the status and stopped follow-ups, and «رجّعها» (6 seconds, then from the cancelled task's page) brings them back; the doer's notice says who cancelled it in words that can't read as "I cancelled".

### R132 · A request that waits on another person gets its own alert kind, never the generic notice
- **Why:** 10 Nov, reviewer: «اطلب إلغاءها» was saved as a plain changed_for_you alert, so it never showed in the giver's «يحتاجك», could wait for the morning brief, was held at prayer time, and had no button on WhatsApp, while the doer was told it was sent.
- **Check:** a new "please do X" ask has its own kind in AlertKind, RULE_FOR, EXCEPTION_KINDS and PRAYER_SKIP_KINDS. It is listed in «يحتاجك» with the buttons that settle it, and goes out on WhatsApp with those buttons, which act as the sender. Settling it (or cancelling the task) marks it read and tells the asker once.

### R133 · A button from an older message checks the task again, and its reply says only what really happened
- **Why:** 10 Nov, reviewer: an old [✕ ألغها] could cancel a task the doer had since finished, and [👍 خلّها] always said «قلت له يكمّل» even when nothing was settled.
- **Check:** WhatsApp taps and «يحتاجك» rows re-read the task's status before acting (done / cancelled get their own line), the RPC refuses a closed task too, and the reply follows what the RPC returned (its count or status), never a fixed sentence.

### R134 · Anything someone must decide on shows what it is in full, and offers every way out
- **Why:** 11 Nov, owner: the WhatsApp tools list cut each title at 24 characters ("Investigate AI assig…"), and the card had only Approve / Ignore, so «how can I approve any task without any details of it?».
- **Check:** a list row names the item in words that read whole (Muntej's short name, or a cut at a word, never mid-word). The card shows what is asked, who asked and when, when it counts as done, due, priority, proof and who it's for. The buttons say whose it becomes, and there is a way to give it to someone else, ignore it, mark it already done, change its date, and see the full message. Every choice replies with what really happened, plus «↩️ تراجع» and the way back to the rest, on WhatsApp and in the app alike.

### R135 · An undo button undoes only what its own tap did, and only while nobody has acted since
- **Why:** 11 Nov, reviewer: the WhatsApp «↩️ تراجع» under a found task treated any done task as «خلصتها قبل» and cancelled it directly, with no time limit, so an old tap could wipe out work the doer had really finished.
- **Check:** the undo finds, in the log, the row its own tap wrote (by that seat, within 5 minutes). Nobody else may have acted since: no one else's log row, no proof, no review, and the status still the one the tap left. The undo then goes through the normal cancel, so the doer is told. Anything else replies «مشت من بعدها», never a guess from the current status.

### R136 · Closing a task for work already finished clears the proof first, and acts as the seat that owns it
- **Why:** 11 Nov, reviewer: «خلصتها قبل» on a found task that asked for a photo always failed (require_proof refused the close), and with two company seats it ran as the seat last opened in the app, so the close and its undo failed.
- **Check:** a path that closes finished work sets proof to none, or attaches the proof, before the status change. Server-side actions for a seat go through the *_as functions (create_task_as, set_task_status_as), which act in that seat's own account (muntej.acting_account). A QA step covers one login with two seats.

### R137 · Helpers a tap can reach inside handle() are function declarations
- **Why:** 11 Nov, QA: «👤 لغيري» returned 500, «Cannot access 'personName' before initialization». The helper was a const arrow written after the line where the tap is handled.
- **Check:** inside a long handler, helpers that taps call are `function` declarations (hoisted), never `const` arrows below the dispatch; every new tap verb gets a QA step that reads its reply.

### R138 · One list behind every "needs you" number
- **Why:** 11 Nov, owner: Tasks «يحتاجك» showed 3 finished tasks to approve while the Decisions tab said «ما فيه شي ينتظرك». The tab badge, Home, Tasks and WhatsApp each counted something different.
- **Check:** the tab badge, the «يحتاجك» title, Home's card and tile, the Tasks line and WhatsApp's «عندك N تنتظرك» come from the same list (useNeedsYou / needsYouCards, the same review scope). Tasks found in your tools have their own filter and are never in the number. A QA flow reads the tab, Tasks and WhatsApp and expects one N.

### R139 · When the app and an edge function build the same list or count, they read one SQL function
- **Why:** 11 Nov, reviewer: «يحتاجك» in the app scoped reviews by "you manage the doer", WhatsApp by "a review round names you", with different caps and grouping, so «عندك N تنتظرك» could differ from the tab.
- **Check:** both read the same function (needs_you_items / my_needs_you). The QA case seeds one item for every branch of the scope (giver, reviewer, comment, question, cancel, request) and expects one N on the tab, its badge, Home, Tasks, WhatsApp and the report.

### R140 · A check that finds code by a text pattern also matches the code's other valid forms
- **Why:** 11 Nov, reviewer: the Hindi extractor looked for the text «registerStrings(», so a generic call «registerStrings<T>(…)» hid the whole «يحتاجك» screen from Hindi while the check said «0 need Hindi».
- **Check:** QA and build checks that search code match the other forms too (a generic fn<T>(, an alias). An extractor that reads nothing from a strings file that changed fails, never reports «0 missing».

### R141 · No pull-to-refresh spinner unless the person pulled
- **Why:** 11 Nov, Nouran (iOS): the Alerts screen showed the spinner and sat pushed down after every switch and each return to the app, because `refreshing` followed the query's isRefetching.
- **Check:** every RefreshControl uses PullRefreshControl / usePullRefresh (or a pull flag). A QA code check fails on any `refreshing={…isRefetching}` without one.

### R142 · An ask you can't give to that person goes to your manager as a request, never a stuck task
- **Why:** 11 Nov, owner: Nouran asked her manager in a chat; Muntej made it his task, the assign rule refused it quietly, and it sat on her list with a raw two-language error. «No one can send tasks to someone above them or in another team not at their level.»
- **Check:** before a hand-off (by itself, «أضف» in the app, «✅ لـ X» on WhatsApp) the assign rule is checked (assignable_for). If it says no, a task_request goes to the asker's manager. Her list says «أرسلتها لـX يقرر» and she can take it back. The manager's «يحتاجك» shows it with «أضفها لي / تجاهل», she's told the answer, and told again when it's done. The raw rule text never shows.

### R143 · What happens when a task is finished is the giver's to change
- **Why:** 11 Nov, Nouran: «لما تخلصها» showed only in the chat; on the task page the doer could have flipped it to «تنقفل لحالها» and skipped the review.
- **Check:** the task page shows it to everyone in words that say what will really happen. Only the giver side can switch it (a trigger refuses the doer), never once it's sent or closed, and each change is logged.


### R144 · A request leaves the asker's list in the decider's words, with no undo for what someone else made
- **Why:** 11 Nov, reviewer: after the manager answered, Nouran's list said «تجاهلتها» or «انضافت ✓ · رجّعها», as if she had done it, and the undo could only fail.
- **Check:** the found task and Home's «طلباتك» show who decided and what: «سمير أضافها ✓», «ما أخذها», «سحبت الطلب». Undo is offered only for her own ignore, her own withdraw, or her own add.

### R145 · Moving an action to a seat-aware *_as function moves the reads before it too
- **Why:** 11 Nov, reviewer: WhatsApp answered a request through answer_task_request_as, but first read the decision with the user session, which only sees the seat last opened in the app. A request on the other seat said «ما لقيت هالقرار».
- **Check:** in WhatsApp, rows for a seat-aware action are read with the service client and checked against the number's own seats before acting. A QA step runs it with the login last opened in the other company.

### R146 · A partial QA run selects a check with everything it depends on
- **Why:** 11 Nov, reviewer, on the QA split: a core check read an invitation made by a check that wasn't core, an edited check could run without the step that undoes its data, and a retried chat check was judged on both tries' tasks together.
- **Check:** a core check never reads state a non-core check creates. An edited check runs its whole area (the gate before a test release: every check of its file and area, and a changed data row or helper outside a check selects the checks it feeds; the background round and `--full`: the whole area). A file no area rule explains (anything under supabase/, the seed) selects every area. A check that's retried starts from clean state: it cleans up in finally and reads its time window inside the check. Only checks like that are in RETRY_AREAS.

### R147 · What we tell a store is what the app does, checked as a brand-new user on the reviewer's device
- **Why:** 11 Nov, Apple rejected build 2 again. On an iPad (the iPhone app in compatibility mode), "an error occurred when we tapped login", and our logs had nothing because the request never reached us. The screen also said "Work email", which made the app look company-only while we told Apple anyone can start free. Separately, the expo-audio plugin turned on background audio by default, which Apple flagged (2.5.4).
- **Check:** every sign-in failure shows its cause with a ref and reaches client_errors. Store answers are checked against the app as a new email on a fresh install, including an iPad running the iPhone app. A native plugin's default capabilities (UIBackgroundModes, permissions) are listed before each store build, and anything the app doesn't use is turned off.

### R148 · A failure report that exists because "the request never reached us" survives having no network
- **Why:** 12 Nov, reviewer, on the sign-in reports for Apple's iPad: the report was fire-and-forget, so in the exact case it was built for (no connection to our server) it would be lost too.
- **Check:** a report that can't be sent is kept on the device (with its ref and the phone's time) and sent on the next try; the server keeps a repeat once. Error texts are scrubbed of emails and codes on the server before they are stored.

### R149 · A job that can take minutes answers at once and reports through the database
- **Why:** 12 Nov, owner on the Google Meet page: "How can I know it is finished". «اقرا الحين» waited on one call to the server; the read took 4 minutes, the call gave up after about 3 with «Failed to send a request to the Edge Function» (raw English), and «آخر قراءة» never moved, though the server finished fine.
- **Check:** anything that can run longer than ~30 s (reading tools, imports, bulk work) starts on the server and answers at once. The work writes where it is to a row the app watches, so the screen shows progress and «خلصت ✓» even after you leave and come back. Only one run at a time per thing: a second tap or the scheduled job joins the running one, and a run that never ended is dead after a set time. A failure reaches the app as a kind (sign-in, tool down, AI off …) that it says in one plain sentence, never the raw error.
### R150 · A job left running in the background ends itself before the platform stops it
- **Why:** 12 Nov, reviewer, on «اقرا الحين» running in the background: a long Meet read can pass the function's ~400 s limit and get killed, and then the row says "reading" until it counts as dead, with no «خلصت» and no error. That is the owner's "How can I know it is finished" again.
- **Check:** a job started with EdgeRuntime.waitUntil has its own time limit below the function's (reads: 300 s). It always writes its end ('done', with what's left for next time, or 'failed'). The app still says something for a run that never ended («ما كملت القراءة هالمرة …»), never just stops spinning.
### R151 · Every place that builds a text gives it all its {{variables}}
- **Why:** 12 Nov, reviewer, on «اقرا الحين»: the hook gave `e_tool_down` its `{{retry}}`, but the tool card built the same text without it. i18next shows a missing variable as raw «{{retry}}», so the card would have said «Gmail ما رد: {{retry}}».
- **Check:** for each changed string with a variable, grep every `t('key'`/`` t(`e_${…}` `` call site and pass every variable. A text that several screens build comes from one shared helper.
### R152 · A QA listener on the shared page never fails other checks with navigation aborts
- **Why:** 12 Nov, reviewer, on the idea-check fix: a requestfailed listener writing into the shared errors list would fail every screen check, because each page.goto cancels requests (net::ERR_ABORTED), and a hung request left open would still abort inside the next check.
- **Check:** network failures go to their own list that only the check that needs them reads; aborts are ignored. A check that waits on a hung request ends it inside itself (about:blank) before it throws.
### R153 · Renumbering a rule updates every place that names it, in the same commit
- **Why:** 12 Nov, reviewer, before going live: a duplicate R149 was renumbered to R152 in RULES.md, but ACCEPTED.md still said «rule R149» for 0fce3e3. That pointed the record at another rule.
- **Check:** `grep -rn "R<old>" docs scripts` and update every hit, including past ACCEPTED.md lines.
### R154 · Home shows what needs the manager, not what Saree3 is doing
- **Why:** 19 Nov, owner, on Home's «اللي عيني عليه عنك» (five tall red cards, no order): "This takes space with no priorities … not urgent for me to see what Saree3 is doing".
- **Check:** a new Home block holds only things that wait on the reader (decide, answer, approve). Saree3's own work (watching, following up) lives in Tasks, the Saree3 page or the summary, never as a list on Home.
### R155 · Saree3 looks formal: the Muntej mark, calm motion, status never by colour alone
- **Why:** 19 Nov, owner: "Change Saree3 to be more formal to fit with big clients" (picked option 2: the mark, no face). The cartoon robot hopped, waved, cried and threw confetti on every screen.
- **Check:** `Munti.tsx` draws only the orb, the bolt (R157), ring and status sign; no face, arms, tears or confetti; the only motion is a slow breathe or one glow, and none with reduce motion. Each status has its own sign as well as its colour. Nothing drawn on top of the mark (like the floating button's count badge) may cover the sign. QA: «Saree3 is the formal Muntej mark».
, so the whole done_evidence migration would fail and every «يبان إنها خلصت» check with it.
- **Check:** each new or changed migration runs once as `begin; <file>; rollback;` against the project (or a parse) and the result is clean before review; afterwards neither its tables nor functions exist.
### R192 · An RPC never writes the alert its own table trigger already sends
- **Why:** 4 Dec 2026, reviewer on the «يبان إنها خلصت» close: `close_by_reply` inserted a `reviews` row (whose `reviews_notify` trigger alerts the reviewer) and then wrote its own `new_submission` alert, so one submission gave two alerts and undo cleared only one.
- **Check:** before an RPC inserts into a table with an alert trigger (reviews, decisions, activity_log…), read that table’s triggers; put the extra words in the row the trigger reads (submission_note, recommendation…), never a second alert. Undo clears the trigger’s alert key too.
### R191 · Muntej never closes work on its reading of someone’s words
- **Why:** 4 Dec 2026, owner: «if we found something meant it is done, so a note saying we found something meant task done so user can close it directly» (option B: even the same-thread «تم» reply only asks). Before, the reader closed tasks by itself, skipped the proof gate (no signed-in actor) and never told the giver.
- **Check:** a later message that looks like done raises one `done_evidence` note with the exact words, who, where and when; a person answers it. Only Muntej’s own completed actions (an invite it sent) close by themselves, with undo. Any server-side close applies the proof gate itself and tells the giver with the evidence. «لا، باقية» is final for that message. QA: done-evidence-cases.
### R190 · A QA message is dated relative to now, never a fixed day
- **Why:** 4 Dec 2026: three inbox checks failed at once. Their chat lines were stamped 4–11 Nov, so «قبل بكرة» and «اليوم» had passed a month later, and Muntej rightly dropped them as stale asks.
- **Check:** a message a QA check feeds Muntej carries a time made from now (`at(minAgo)` in cases.mjs), with the order between lines kept. A fixed date only where the check is about that date.
### R189 · A server fallback that replaces the model's answer fires only on the failure it fixes
- **Why:** 4 Dec 2026, background QA and the reviewer: the same meeting asked again sometimes got «رتبت لك مهمة… تبي أحد معين؟» with nothing made. The first fix matched on the draft's words alone, so «متى الاجتماع؟» or «الغي الاجتماع» would have been answered «موجودة من قبل».
- **Check:** the fallback is gated on the model's answer being that failure (here: it claims it made or arranged the task, CLAIMS_DONE now includes «رتبت») and on the message not being a question, edit or cancel. A QA case sends a nearby message the fallback must leave alone.
### R188 · A QA check that proves "not merged / no new task" names the tasks by their chat or id, never by a time window
- **Why:** 4 Dec 2026, reviewer on the same-meeting check: counting every task made in the last hour failed when other work ran, and the first fix (a 2-minute window plus a title word) would have counted the draft itself if the chat had renamed it into the report.
- **Check:** the expected task is found through its chat (`chat_messages.chat_id`) or its id, with the draft under test left out. The draft's own title and owner are asserted unchanged, and a refusal is proven by its reply, not only by nothing changing.
### R187 · A run that keeps going after a release knows its own process, shares nothing without stopping, and says its result
- **Why:** 4 Dec 2026, reviewer on the background QA round (owner: "run in the background another round of the QA"): stopping it by a saved process id alone could kill whatever program Windows gave that id later; a manual QA run would reset the QA company under it; its result sat only in a file on the PC while the owner works from his phone.
- **Check:** a background job records its process and is stopped only if that process's command line is still the job (`scripts/qa/background.mjs`). Any other run on the same QA company or web port stops it first. Its result, or "stopped unfinished", is printed at the next ship or `--live` before it is stopped, and reported to the owner. A link inside its copy (node_modules) is removed as a link and checked gone before the copy is deleted.
### R186 · A tap that hands a task to someone goes through one checked path, and only while the slot is still empty
- **Why:** 3 Dec 2026, reviewer on R185: «🙋 عندي» from «يحتاجك» and WhatsApp called a bare RPC (no follow-up plan, wrong company seat, no check the task was the tapper's), and an old tap could move a task someone had already taken.
- **Check:** list rows, WhatsApp verbs and chat answers set an owner through the chat's apply path or an `_as` function that checks the giver/admin rule, the assign rule and the seat, then builds the follow-up plan; a value set only when empty is re-read on the server and an old tap says who set it.
### R185 · An answer to «who owns it?» is read by the server, and a reply says only what the data shows
- **Why:** 3 Dec 2026, owner's screenshot: «+ المسؤول» → «المسؤول: خليها عندى» got «ما قدرت أسويها للحين» and the task stayed with nobody; «فيصل واروى» renamed the task; «اضفها فقط» asked about a duplicate of itself, then «تم، عدّلتها» with nothing changed; a second draft for the same meeting.
- **Check:** «عندي / خليها عندي / أنا / I'll do it» and names-only answers to a task with no owner are settled in code (first name owns, second helps), never left to the model; one tap «عندي» / a name under the card and on WhatsApp; a value the task already has is no change and the reply says so; a reply on a task with no owner says it has none; the same work asked again in a chat updates its draft; tasks with no owner wait in «يحتاجك» (needs_you_items). QA: owner-cases.mjs.
### R184 · Every Home a role lands on has a way to Settings and sign out
- **Why:** 2 Dec 2026, owner on the super admin's dashboard: "Where is logout or home". That Home replaced the normal one and had no avatar, so nothing opened Settings.
- **Check:** a screen that replaces Home for a role keeps a button to /settings (44 px); text says a company is left out of numbers only when it is; the QA case works the left-out ids out from the data, not from a copy of the list.
### R183 · A screen never waits on a count over a history that only grows
- **Why:** 2 Dec 2026, owner's screenshot: the super admin's dashboard couldn't load; one health number read the whole scheduled-job history (190,000 rows, 23 s).
- **Check:** a count over a log (cron.job_run_details, activity_log, alerts, followups) uses an index for its window or stops when it leaves it; timed as the real login, under its statement limit. A count rewritten as a loop treats NULL times as the old filter did.
### R182 · A limit on a sign-in anyone can call never locks the real owner out of their only way in
- **Why:** 2 Dec 2026, reviewer: 20 anonymous tries, even with no code pending, would have closed the super admin's sign-in for a day, and refused calls kept extending it.
- **Check:** only wrong tries against a live code count; refused calls are not recorded; tight limits are per address with a wider per-username cap behind them; there is a server-side unlock; the message says the real wait.
### R181 · When a sign-in is only a code, wrong codes are capped across codes and the answer says nothing about the owner
- **Why:** 2 Dec 2026, owner: "let supermuntej to login using otp". Anyone can ask for a code now; each new code used to give 5 new tries, and the answer showed a masked email.
- **Check:** the wrong-code limit counts per username, not per code; a try is taken before the code is compared; an unknown username gets the same answer; a code that couldn't be sent is never called sent; each sign-in is emailed to the owner.
### R180 · A request limit covers the whole reply, and a QA helper never turns a cut reply into an empty success
- **Why:** 2 Dec 2026, reviewer: the new time limit could cut a reply's body, and `sql()` turned the unreadable rest into `{}`, so a timed-out query looked like a success with no rows.
- **Check:** the body is read inside the limit; an unreadable reply to an ok request throws. A limit or a network stop names the request.
### R179 · A function that holds a row's lock never waits for a row that others lock first
- **Why:** 2 Dec 2026: save_task_translation locked the task and then waited for its decisions; answering a decision locks it and then its task. A person's answer could fail with a deadlock or a timeout.
- **Check:** background writers (translation, sweeps) that already hold a row use `skip locked` on rows people lock first, or lock in the same order as the triggers do. A QA check runs both sides at once.
### R178 · A QA check that proves «same rows» counts what it expects without the rule under test
- **Why:** 2 Dec 2026, reviewer on the follow-ups read rule: the expected count ran as the signed-in person, so the new rule had already filtered it and it always agreed with itself.
- **Check:** the expected rows are counted with the claims set but not as `authenticated`, and must be more than 0; the check names something only the old rule does (a function in the plan), not just a time limit.
### R177 · A QA check of anything quiet hours can hold sets the person's quiet hours itself
- **Why:** 2 Dec 2026, reviewer: the late-reminder checks would fail at night, on Friday and in prayer times, because the QA people have the default quiet hours.
- **Check:** such a check switches quiet hours off (or to what it tests) and restores them in `finally`, so it gives the same result at any hour.
### R176 · A reason not to send counts only what happened after the moment, and every hold or skip corrects the line already queued
- **Why:** 2 Dec 2026, reviewer (withdrawing an ACCEPT): «استلمت» an hour before the due time swallowed the due-time reminder, a message 10 minutes before it counted as the reminder, and a reminder held for quiet hours left the giver reading «أذكّره الحين».
- **Check:** "answered recently" / "already planned" look only at or after the moment announced. Every hold, skip or close of a reminder re-words (or drops) the line queued about it, in one update with its release.
### R175 · Everyday words never prove that someone named a thing
- **Why:** 2 Dec 2026, reviewer: "I finished the task" counted as naming «Prepare the sales report» because of "the", and «خلصت المهمة» as naming «مهمة التقرير»; Hindi names lost their vowel signs and never matched.
- **Check:** a word match used as proof ignores everyday words in Arabic, English and Hindi, keeps combining marks (\p{M}), and has a QA step with an everyday-word message that must not match.
### R174 · A guard against acting on the wrong item covers every verb, and a testers-first data move touches only testers
- **Why:** 2 Dec 2026, reviewer on the new chats: «خلها الخميس» in a new chat asked first, but «خلصتها» closed a guessed task at once. And the split moved every customer's WhatsApp history while only testers read the new place.
- **Check:** a guard names each verb that can act (update, status, cancel, bulk, approval) with one QA step per verb that acts without a card. A migration for a testers-first feature (R69) moves testers' rows only, or leaves everyone else reading the same history as before.
### R173 · A new subject starts clean, and everything lands in the chat it came from
- **Why:** 2 Dec 2026, owner, on the one endless chat: "It's messy here, I need to open new chat for new subject". The AI got the thread's last 20 messages whatever their age, and a change to its last task was applied with no confirm, so «خلها الخميس» the next morning moved yesterday's task.
- **Check:** only the chat's own messages go to the AI; with nothing to refer to it asks which task. Every saved row names its chat, card taps send `card_id` and land in the card's chat, a reply on its way never shows in another chat. A card refused or older than 24 h is not applied by the server. The database refuses another seat's chat. No chat id (older app) = newest app chat. Existing history is split, never deleted. QA area `chats`.
### R172 · A QA check never depends on a person or row the seed doesn't create
- **Why:** 1 Dec 2026, reviewer: the late-reminder check for an invited person read a `pending` profile that the QA seed never makes (only another check creates and removes one), so it would fail on every run.
- **Check:** a check that needs a special person or row (an invited person, a second seat, a phone) creates it itself and removes or restores it in `finally`.
### R171 · A message sent later than planned is worded when it is sent, and an alert never claims an outcome before it happens
- **Why:** 1 Dec 2026, reviewer on the late-reminder work: a task plan's «الحين موعدها» step was going out as the late reminder, even days later after quiet hours, and the giver's line said «ذكّرته على كل وسيلة عنده» before anything was sent. When nothing reached the person, a second line said «ما وصله», so the giver got two lines that contradicted each other.
- **Check:** a follow-up held, re-queued or reused as another kind (a plan step sent as the late reminder) gets its words rebuilt from the current data at send time. An alert written before its outcome is known says what Saree3 is doing, not what happened. The outcome then updates that same alert while it hasn't gone out, or adds one line if it already went.
### R170 · A late task is told at its due time, on every channel, and a reminder is never silently swallowed
- **Why:** 1 Dec 2026, owner: "Why were the notifications delayed? We need a notification at the same time … if a task is already late I should receive a notification … everyone in the team". In his company 23 tasks went late in 3 days and only 3 people were told. A given task not yet confirmed took the push-only «got it?» path, and after that one push every later follow-up, including the late ones, was `skipped` with no reason and no WhatsApp. People without the app got nothing. The first late reminder waited for the next working morning.
- **Check:** once `due_at` passes, the late path wins over any other follow-up path (receipt chase, daily limits, "asked once"). It goes out within the minute (`_shared/late-now.ts` from send-followups) on push and WhatsApp per the person's settings, and the giver hears it at the same time (`task_late`, an exception kind). Several at once go out as one message per person. A reminder that reached no channel tells the giver. Every `followups` skip writes `skip_reason`. Anything that counts reminders (the manager decision) counts only ones that were `sent`. QA area `late`: «The minute a task passes its due time…», «…still gets its late reminder after the one «got it?» push», «Three tasks late at once go out as one message…».
### R169 · A read rule never runs a heavy check per row over every company's rows
- **Why:** 30 Nov 2026, owner: "it takes time loading". Home's activity list (`activity_log`, 300 newest) took 2 s for a busy manager and 23 s for a quiet one, so the database cut it off with a 500: the read rule called `is_manager_of` and `can_see_task` (security-definer, ~3–7 ms each) on every row, newest-first across all companies.
- **Check:** a big table that the app reads unfiltered has `account_id` (set by a trigger, never trusted from the caller) and an `(account_id, created_at desc)` index. Its read rule starts with `account_id = (select current_account_id())`, and the per-person values are worked out once per query as `(select f())`, with sets as `= any ((select f())::uuid[])` rather than a per-row function. Before applying, compare old and new rules row by row for an admin, a manager and an employee: none lost, none gained. QA: «Home's activity list answers in under half a second». Never run a trial migration that alters a live table inside a long transaction: it holds the table's lock until it finishes. When the rule gains a company filter it never had, also count rows OUTSIDE the person's company that the old rule showed (logins with two company seats included); anything found is hidden on purpose and written down, or the filter is wrong. The checks' QA area is in `ALL_AREAS` (scripts/qa/core.mjs) so a later change to the table reruns them.
### R168 · A changed QA file passes `node --check` before it is committed or reviewed
- **Why:** 30 Nov 2026, reviewer: an unescaped `/` in a regex in `scripts/qa/cases.mjs` stopped the whole QA run from loading, so no check could pass.
- **Check:** `node --check scripts/qa/*.mjs` is clean in the same commit as any QA change.
### R167 · "Nothing here" is said only after a load that worked; "check your internet" only when it is the internet
- **Why:** 30 Nov 2026, owner: "simple, easy, understood and reliable with no need for human interaction". Employee Home said «ما عندك شي مفتوح» and the manager Home «ما فيه شغل مفتوح» when the load had failed; a slow database query (500) lit «النت مقطوع».
- **Check:** every empty state checks `isError` first and shows `LoadFailed` with Try again; `LoadFailed`, `NetBar` and `errorText` say «تأكد من النت» only when the request never reached us (`isOffline`). Every shown error goes through `errorText` (plain words + ref, reported to client-error).
### R166 · A client timeout on a call the server keeps running never says "not sent" and never offers a blind resend
- **Why:** 30 Nov 2026, reviewer: Saree3's chat gave up after 45 s and offered resend, but the server usually still saved and acted, so a resend did it twice.
- **Check:** after a client timeout, look for the stored result (poll) and clear the pending state when it appears; offer resend only if nothing was saved.
### R165 · An action you tap shows its result on the same frame
- **Why:** 30 Nov 2026, owner's screenshots: «أضف» on found tasks spun for a long time on several cards at once, and a ticked task waited for the server and a reload of every task before its row changed ("it takes time loading to update tasks status").
- **Check:** done / add / ignore change the cached rows before the server call (`setQueriesData`), refresh quietly after (never `await` a reload before the row changes), and put the row back with the reason on failure. Server steps that don't depend on each other run in `Promise.all`.
### R164 · Finished work never sits among open work
- **Why:** 30 Nov 2026, owner: "even it is finished it still viewed in the tasks page": the Team tab kept work waiting for his OK next to open work, and a tool's «انضافت من هنا» mixed done tasks with open ones.
- **Check:** any "open" list leaves out done, cancelled and submitted (waiting for an OK: that lives in «يحتاجك» and under «خلصت»); a list that shows both puts open first and folds the finished ones under a count.
### R163 · Muntej never changes a due date by itself; every date change is a person's tap, and everyone on the task is told
- **Why:** 30 Nov 2026, owner's task page: «كان موعدها الخميس 26 نوفمبر، وأجّلتها للاثنين» then again to Tuesday, and no reminder reached him ("you changed the deadline without any approval from the owner"). The task came from Google Chat, so it looked self-given and the autopilot moved it instead of chasing; while the date kept moving it was never late, so nothing reminded him. An objective's new dates also re-timed tasks without telling the people on them.
- **Check:** no server code writes `due_at` except from a person's action (tap, reply, confirmed objective change). A late task, given or your own, gets reminders (push AND WhatsApp, each channel logged) with buttons to finish, pick a new date, or cancel. A bulk re-time first lists the tasks, then tells each doer and giver the task and its new date. QA: `scripts/qa/date-cases.mjs`.
### R162 · A WhatsApp button that changes a task acts as the seat that built the card
- **Why:** 21 Nov, owner on a late-task card's «⋯ خيارات»: "Add cancel option here". The first build cancelled through the login's app session, so with two company seats and the app open on the other company it would refuse (reviewer); it also had no Undo on WhatsApp.
- **Check:** a new WhatsApp verb that changes a task calls a `*_as` function with `me.id` (cancel_task_as, restore_task_as, set_task_status_as, create_task_as), never `userDb(userToken(...))`, even where an older button still does. A cancel comes with «↩️ رجّعها». QA: «Late tasks on WhatsApp…» (other company open, cancel, bring back, judged in the DB).
### R161 · A plain ask to SEE something goes straight to it, never through the AI and never back as a question
- **Why:** 21 Nov, owner on WhatsApp: «اعطيني كل المتاخر» got "thinking…" lines and a plain list with no buttons ("A lot of discussion with no quick action"); «شوف المهام ف الادوات» got «ما عندي مهمة باسم "الأدوات"… وش المطلوب؟» ("Why it doesn't know the tools").
- **Check:** the short asks people really use for late work, what needs them, tools' tasks, the report are matched first (any spelling: الادوات / الأدوات, المتاخر / المتأخر, «ف»), answered from the data with the list and its buttons, with no thinking lines. An ask that CHANGES something still goes to Saree3. QA: one check per ask.
- **Also (reviewer, 20 Nov):** such a shortcut needs a clear "show me" word and the subject word standing alone, stays away from done / give / create / cancel / why / I'm-late words, and comes with QA cases of nearby messages that must still reach Saree3.
### R160 · Every line in a message is built from the data, never from the model's words; every task gets its own buttons
- **Why:** 21 Nov, owner, on WhatsApp «وش المتأخر»: lines like «Mohamed · «…» · 5 days late» (English inside Arabic, a name «Nouranemira»), a vague «اقتراحي», and ONE button «سوّها كلها». "I didn't understand anything and why only one action". Built as option 1 (a list, then each task's card): recommended by me and the consultant; he answered only the names question, so it's flagged for his look.
- **Check:** names, counts and states («متأخرة 5 أيام», «عليه 58 ساعة من 40») are written by the server in the reader's language; model text that isn't in that language is dropped. A list of tasks lets you open each one with its own buttons (≤3, ≤20 chars), and after a tap comes the result, Undo, and the next one. Say what Saree3 already did (reminded at 9:40). A name with no Arabic version shows in English as it is (owner). QA: «Late tasks on WhatsApp…».
### R159 · An overlay next to a moving or edge control stays on the screen and out from under other controls
- **Why:** 20 Nov, reviewer, on the shortcuts: Saree3's list (9 rows) ran under the status bar when he sat mid-height, and the open side panel sat under the floating Saree3.
- **Check:** a dial, side panel or popover opens on the side with more room (safe-area insets counted), scrolls past that, and never sits under another floating control (hide or move the other one while it's open).
### R158 · Home stays light: the places you use open from your shortcuts, and they close as easily as they open
- **Why:** 20 Nov, owner, with his Android edge panel open over Home: "As we have many icons in home page why we are not thinking of something like android user experience here and open only selected one", then "Both options in saree3 settings and the side bar one to be closed and opened easily".
- **Check:** no shortcut row on either Home. The side tab opens with one tap and closes with one tap on the same tab, a tap outside, Back, or picking a place; never swipe-only (the edges are Android's Back gesture). The choice (side panel / From Saree3) and the list (up to 6, ordered with buttons) live in Settings → Saree3 and screen 64, saved per seat; an employee never gets a manager page. Anything that writes app_prefs.saree3 keeps the other fields. QA: «Your shortcuts: one tap opens…».
### R157 · Saree3's symbol reads as AI at a glance, never as a star
- **Why:** 20 Nov, owner, on Home: "Saree3 seems like star, let's make simple AI symbol". He saw 9 options and picked the lightning bolt (سريع = fast), then "with light coloring": option D, a light turquoise → blue orb (`gradients.saree3`) with a white bolt.
- **Check:** the glyph in the orb is the drawn `BOLT` path (no text, so no RTL flip or font change); no 4- or 5-point star shape in the orb. The only star left is the gold «great» status sign on the ring. QA: «Saree3 is the formal Muntej mark».
### R156 · Moving something off a screen updates everything that still points at it
- **Why:** 20 Nov, reviewer, on R154: «اللي عيني عليه عنك» left Home, but What's new still said "Risks and achievements on Home", "Show me" opened Tasks with nothing lit, and Customize Home still said "the risks I'm watching".
- **Check:** in the same commit, update the `features` row text (a migration), its `FEATURE_PLACES` link and spot, and every Customize or settings label that names it. A QA check opens the same link "Show me" uses. The new text names only what that place really holds: read the filter's code, not the old list's (the first rewrite promised blocked work under "Late", which only shows overdue tasks).
