# Muntej backlog

Everything started or promised that is **not finished yet**. Pick items from here to run later; when something is
done, move it to "Done" at the bottom with the date. Anything left unfinished in a session gets added here.

Last updated: 2026-12-05

**Kept up to date automatically:** every `npm run ship` adds its release to Done with the date; Claude adds anything left unfinished (and moves finished items to Done) before each release.

---

## Build plan: not built yet, in build order (analyst ranking, 5 Dec 2026)

Only items with no code yet. Items in testing and console-only setup steps are left out. Ranked by how much they
finish "create it and forget it": owner-approved items and half-done journeys first, extras and cleanup last.
Status: ⬜ not started · 🔨 building · 🧪 on Muntej Test · ✅ live. Update the Status cell as each item moves.

| Rank | Status | # · Item | Raised | Priority | Page + related pages | Description | If done | If not done | Needs from owner | Size |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | ⬜ | 3.00c What is finished leaves | 2026-12-02 (approved) | High | Tasks «يحتاجك» (38), Decisions (04), Home (01 / 25), Alerts (18), Chat (02) · server muntej-chat, whatsapp, notify | A decided or answered request leaves its card, alert and phone notification; a failed save comes back; undo. | «يحتاجك» means only open items, so managers trust it. | Old cards pile up, the count is wrong, people check by hand. | — | M |
| 2 | ⬜ | 3.00i Email when a task reached nobody | 2026-12-02 (approved) | High | Server send-followups, autopilot, notify, email · Alerts (18) | If neither push nor WhatsApp delivers a task, the doer gets an email; the giver is still told. | Every task really reaches its doer. | Tasks sit unseen; the manager chases by phone. | OK for this email while report emails stay off (1.19) | S |
| 3 | ⬜ | 3.00b leftover: escalate to a chosen person | 2026-12-05 | High | Task page (14), Chat (02) · server escalation, muntej-chat, parse-task, whatsapp | Pick on a task, or say «لو تأخرت صعّدها لسعد», who hears it when it is late. | Sensitive one-off tasks go to the right person. | Every task escalates the same way. | — | M |
| 4 | ⬜ | 3.0 gap: joined by link, can't sign back in | 2026-11-04 | High | Join, Sign in, Profile (53) · server phone-auth, invite | Someone who joined by link with no mobile or email is asked for one, so they can sign in again. | No locked-out team members. | A locked-out doer stops closing tasks; the chain breaks quietly. | — | S |
| 5 | ⬜ | O8 «❓ اسأل المرسل» on a found task | 2026-11-11 | Medium | Your tools (42), Tool (55) · server whatsapp, intake, muntej-chat | Ask the sender one question about a found task before adding it. | Fewer unclear tasks added, fewer rejected later. | Unclear found work is added wrong or ignored. | — | S |
| 6 | ⬜ | 4.12 Tool lists in the reader's language | 2026-11-05 | Medium | Your tools (42), Tool (55) · useToolTasks | Tool-task lists show the translated title, like other lists. | Every task in each person's language. | Mixed languages on one screen look broken. | — | S |
| 7 | ⬜ | 4.5 "You deleted your account" + re-add a leaver | 2026-10-23 | Medium | Sign in, Team (39) · server delete-account, phone-auth, invite | Clear message for a deleted account; a manager can bring a leaver back. | Rehires fixed in one tap. | Generic error; their tasks have no owner. | — | S |
| 8 | ⬜ | 4.7 Setup status on Team + «كمّل هنا في الواتساب» | 2026-10-29 | Medium | Team (39), Invite (48) · server invite, onboarding-nudges, whatsapp | "Set up / not yet" next to each person; a WhatsApp button to finish setup there. | The manager sees who can receive tasks. | Tasks go to people not set up yet. | Meta approval of muntej_join, then a new version | S |
| 9 | ⬜ | 3.00e Muntej in Chrome | 2026-12-02 (approved) | Medium | New Chrome extension · server intake, muntej-chat | Side panel + «أضفها لمنتج» on selected text in any web page. | Work reaches Muntej from wherever it is read. | Web work is copied in by hand, or lost. | Chrome Web Store developer account | L |
| 10 | ⬜ | 4.10 Translate chat, messages, proof notes, comments | 2026-11-05 | Medium | Chat (02), Task page (14), Evidence (10) · server translate-task, localize-text | Translate the conversation around a task, not only the task. | Mixed-language teams work fully together. | A manager can't read a doer's proof note. | — | L |
| 11 | ⬜ | 3.00m Background QA can't start the web app | 2026-12-04 | Medium | Internal: scripts/qa/background.mjs, run.mjs, ship.mjs | Start the web app like the release gate does, wait longer, keep its log. | Screen bugs caught after every test release. | Screen bugs reach testers. | — | S |
| 12 | ⬜ | 3.00d leftover: rename / hide / search chats | 2026-12-02 | Low | Chat (02), «محادثاتي» list | Manage the chats list. | Old chats easy to find. | The list gets long; nothing breaks. | — | M |
| 13 | ⬜ | 1.2c leftover: API key screen, invite email, own domain | 2026-10-24 | Low | Settings (new admin section) · server public-api, webhook-dispatch, invite | Admins make and revoke API keys; people added by API get an invitation; optional api.muntej.app. | Enterprises connect HR / ERP on their own. | Keys need our help; API-added people get no invite. | Apply the API migration and deploy first; decide the domain | M |
| 14 | ⬜ | 4.3 Every linked account of a tool | 2026-10-23 | Low | Your tools (42), Tool (55) · useSources | The tool card lists every linked account, not only the first. | People see both Gmail accounts are read. | People link the second account again. | — | S |
| 15 | ⬜ | 4.8 Company name from the email domain | 2026-10-29 | Low | Sign-up trigger · Setup chat (63) | "najm-logistics" → "Najm Logistics". | Cleaner first impression. | Admin fixes the name by hand. | — | S |
| 16 | ⬜ | 4.9 Hindi checked by a person + Hindi templates | 2026-11-05 | Low | Main screens (01, 02, 14, 38) · server whatsapp | A Hindi speaker checks the machine translation before Hindi is advertised. | Hindi can be sold. | Machine wording risks a poor first impression. | A Hindi reviewer; send the templates to Meta | M |
| 17 | ⬜ | 4.13 Demo Faisal has no profile | 2026-11-05 | Low | Sign in demo picker · seed | Re-link Faisal's demo login to his seeded profile. | Demos show a full employee view. | The demo shows an empty screen. | — | S |
| 18 | ⬜ | 1.2d Muntej add-on inside Google Meet | 2026-10-24 | Low | New Meet side panel · server sync-sources, intake | A panel in Meet for quick-add and reading the meeting the moment it ends. | Meeting tasks captured right away. | Meet tasks still come from transcripts (works today). | Workspace Marketplace SDK setup; Meet Media API preview | L |
| 19 | ⬜ | 4.1 Meeting bot for Zoom / Teams / Meet | 2026-10-23 | Low | New integration · server sync-sources, intake, transcribe | A paid meeting-bot service turns any call into tasks. | Covers Zoom and Teams companies. | Zoom and Teams calls are missed. | Pick and pay for a bot service | L |
| 20 | ⬜ | 5.1 Drop old invite-code tables | 2026-10-23 | Low | New migration · invite function still uses them | Remove the code paths first, then the tables. | Cleaner database, less security surface. | Clutter only. | OK to delete data | S |
| 21 | ⬜ | 5.2 Old side branches (hindi, task-translation) | 2026-10-23 | Low | Git only | Confirm both went live on 5 Nov, then delete the branches. | Tidy repo, no lost work. | Nothing for users. | OK to delete the branches | S |

Checked and already built (rows below kept for history): 1.7 App Store link in invitations, 4.11 task page shows the
description and definition of done. 4.4 (old follow-up text) no longer matters: those follow-ups have gone out.

---

## 0. Nouran's testing, 9 Nov (fix one by one, owner picks the order)
| # | Item |
|---|---|
| N1 | ✅ Cancel / Delete → one Cancel, only whoever gave the task (shipping 9 Nov) |
| N2 | ✅ (built 9 Nov, shipping) Task page: only «غيرها مع منتج» → need Close / Send for review / Ask for more time / Comment to the owner (the button shows only after every step is ticked) |
| N3 | ✅ (built 9 Nov, shipping) Some tasks show «ارسلها للمراجعة»: confirm that the giver picks auto-close or review when making a task |
| N4 | ✅ (built 9 Nov, shipping) Busy flow writes an AI reply: let her write her own reason; check Sameer got it |
| N5 | ✅ (built 9 Nov, shipping) The 3 cards at the bottom of the Busy screen make no sense: removed |
| N6 | ✅ (built 9 Nov) Refused / busy task still in her tasks, still with Send for review; manager approved the busy and the dashboard still shows «استلمت» |
| N7 | ✅ (built 9 Nov) Thanks sent to Nouranemira: check it reached her |
| N8 | ✅ (built 9 Nov) Settings → Alerts «ارسل لي تجربة» says no phone registered (she expected app push) and didn't work |
| N9 | ✅ (built 9 Nov) Decisions: can't try; asking the chat for a manager approval should reach the manager (chat side fixed 9 Nov: no longer out of scope) |
| N10 | ✅ (built 9 Nov) Someone assigning her a task over the chat didn't reach her |
| N11 | ✅ (built 9 Nov) She gets alerts for her own actions (status change) |
| N12 | ⏳ OWNER: Push doesn't arrive on the phone; she has to open the app. **Cause found 9 Nov: no APNs push key in Expo for sa.muntej.app (every iPhone push fails "InvalidCredentials"; Android fine). Owner: Apple Developer → Keys → + APNs → download .p8 → expo.dev → Credentials → iOS → Push key. No new build needed.** (N8's "no phone" was a test before her iPhone registered.) |
| N13 | ✅ (built 9 Nov) Chat → tap المهام opens an empty screen until another tab is tapped; app freezes often |
| N14 | ✅ (built 9 Nov) Objective made in the chat: a task "under it" shows no link in the UI |
| N15 | ✅ (built 9 Nov) As Nouranemira: alert "task between N Emira and Sameer done" opens as hers, not N Emira's |
| N16 | ✅ (built 9 Nov) «ننتظر منهم» tab: a pending task can't be tapped |
| N17 | ✅ (built 9 Nov) Manager answered her question on WhatsApp; WhatsApp said done, nothing changed on her side |
| N18 | ✅ (built 9 Nov) «اسأل المدير عن موعد التسليم»: the manager got nothing on WhatsApp |
| N19 | ✅ (built 9 Nov) Sent for review: the manager got no WhatsApp review request |
| N20 | ✅ (built 9 Nov) Add a «يحتاجك» tab under المهام; her questions, due date ask and refusal don't show on the manager's side |
| N22 | ✅ (built 9 Nov) Done closes at once when the giver is below you (or you're an admin) |
| N23 | ✅ (built 9 Nov) Tasks from tools say who sent them («من: X · إيميل»), not «لسه ما أحد» |
| N21 | ✅ (built 9 Nov) WhatsApp (manager's side, Nouran's screenshot 9 Nov): the review requests all arrived at once; the last one («يسأل Nouranemira عن الموعد / عن تعريف الإنجاز») needs an answer but doesn't say how to send it |

## 0b. Owner and Nouran, 10–11 Nov (in testing, testers first)
| # | Item |
|---|---|
| O1 | 🧪 Cancel a task in one tap: ✕ on each row, «تلغيها؟» then 6 s «رجّعها», «اطلب إلغاءها» (quick_cancel) |
| O2 | 🧪 A found task in full before you decide (WhatsApp card + «⋯ خيارات», Your tools «خلصتها قبل», date, undo) (found_task_choices) |
| O3 | 🧪 One «يحتاجك»: everything waiting on you in one tab with filters, one number everywhere (one_needs_you) |
| O4 | 🧪 An ask you can't give (above you, another team) goes to your manager as a request (ask_up_requests) |
| O5 | 🧪 «لما تخلصها» on the task page, the giver's switch (when_finished); the doer can no longer change it (live) |
| O6 | 🧪 Meet: read meetings you only attended (needs a fresh Google sign-in, Google Drive API enabled) + why-zero line (meet_attended) |
| O7 | 🧪 No pull-to-refresh spinner unless you pulled (iOS Alerts, every screen) |
| O8 | ⏳ «❓ اسأل المرسل» from a found task (consultant item 8, 11 Nov) — not built yet |
| O9 | 🧪 «اقرا الحين» you can follow: one line per source (Gmail ✓ · Chat ✓ · Meet …), «خلصت ✓» even after leaving, plain errors (read_progress, owner 12 Nov) |

## 1. Needs the owner (accounts, keys, settings outside the app)

| # | Item | What's left | Code status |
|---|------|-------------|-------------|
| 1.1 | **WhatsApp voice notes → tasks** (number 0115209855) | Meta setup: business app + WhatsApp, add 0115209855 (voice-call verification; must not be on the WhatsApp app), permanent token, run `scripts/set-whatsapp-keys.ps1`, paste webhook URL + verify token in Meta, subscribe to `messages`. Then test end to end. | Built and deployed (`supabase/functions/whatsapp`, WhatsApp card on Connect your tools) |
| 1.2 | **Google Meet transcripts → tasks** | Google Cloud → enable **Google Meet REST API**; reconnect Google in the app ("Allow" on the Meet line); Workspace plan with transcripts; host turns on Transcripts / Take notes with Gemini. Test end to end. | Built and deployed |
| 1.2b | **Google Chat → tasks** | Google Cloud → enable **Google Chat API**; its **Configuration** tab: app name "Muntej", avatar URL, description, uncheck "Interactive features", Visibility = your domain, Save. OAuth consent screen → Data access → add chat.spaces.readonly, chat.messages.readonly, chat.memberships.readonly. Then in the app: Connected tools → Google → "Allow" on the Chat line. Workspace accounts only. Test end to end. | Built and deployed |
| 1.2c | **Public API v1 + webhooks go-live** | Built, **not applied/deployed** (waits for the owner): apply `supabase/migrations/20261024200000_public_api.sql`; deploy `public-api` (--no-verify-jwt via config) and `webhook-dispatch`; create a key (`create_api_key`). Then: an admin screen in Settings to make / revoke keys (today: RPC only), invitation email for people added through the API, optional custom domain api.muntej.app. Docs: docs/api/README.md, docs/api/openapi.yaml, docs/design/HLD.md + LLD.md. | Built, not deployed |
| 1.2d | **Muntej add-on inside Google Meet** | Waits for the owner's Workspace setup: Google Cloud → enable **Google Workspace Marketplace SDK** → App configuration → Meet add-on (side panel URL from us) → publish privately to muntej.app. Then build the panel: "Start task listener" (Saree3 reads that meeting's transcript right when it ends + one push), live quick-add by voice / text in the panel with owner + date, sign-in with the connected Google account. Truly live listening needs Google's **Meet Media API Developer Preview** (apply; weeks). Public listing for other companies needs Google review. | Planned |
| 1.3 | **Google sign-in for everyone** | Google Cloud → Branding: add authorized domain `muntej.app`, Save → Audience: **Publish app**. Later: Google verification (Gmail is a restricted scope → security assessment) to remove the "unverified app" warning and the 100-user cap. In test mode refresh tokens expire every 7 days. | Done in code |
| 1.4 | **Code emails land in spam** | Add DNS TXT on muntej.app: `v=spf1 include:_spf.google.com include:spf.brevo.com ~all`. Then turn the shared code off. | — |
| 1.5 | **Shared sign-in code 123456** | On for every existing person until **6 Nov 2026** (`QUICK_LOGIN_ALL`). Turn off once 1.4 works: `scripts/enable-quick-login.ps1 -Off`. | Temporary |
| 1.6 | **Microsoft 365 / Outlook / Teams** | Azure app registration, run `scripts/set-microsoft-keys.ps1`. Card shows "needs setup" until then. | Built |
| 1.7 | **App Store link in invitations** | Invitations, the join page and the download button now open Google Play. Add the App Store link next to it once the iPhone app is live; until then someone on an iPhone can't download from the invitation. | Waits for the App Store |
| 1.8 | **Exposed secrets** | Delete the Expo tokens pasted in chat (three, the newest on 27 Oct is in the EXPO_TOKEN env var: make a new one and tell Claude) in Expo → Access tokens; rotate the SMTP app password that was pasted earlier; **change the Intercom password** (sales@muntej.app) that was pasted on 25 Oct. | — |
| 1.9 | **Intercom support chat** (Saree3 → "Talk to the Muntej team") | In Intercom: Settings → Installation → copy the **Android** (and iOS) API key; Settings → Security → turn on identity verification and copy its **secret**. Run `scripts/set-intercom-keys.ps1` (hidden prompts). Then a new build (2.5). Optional: Messenger colors + greeting. After it's installed, apply `docs/support-chat-announcement.sql` as a migration so Saree3 announces it. | Built (app + `support-identity` deployed); waits for keys + build |
| 1.10 | **WhatsApp report templates** (muntej_report, muntej_action; ar + en, Utility) | Submitted to Meta on 26 Oct, waiting for approval. Until approved, people who haven't written to Muntej's WhatsApp in the last 24 h get the reports by push only. Check: whatsapp setup with {"templates": true, "waba": "1359354379602818"} (lists their status). | Waiting for Meta |
| 1.11 | **Intercom chat inside the app** | Done differently (26 Oct): Intercom's Android SDK froze on an empty screen, so it was removed; the chat is Intercom's web Messenger inside the app (screen 57, web view, from version 1.2.0). Unread badge on the phone is not available this way. Optional: Messenger → Install → secure the messenger (identity verification). | Built, test in 1.2.0 |
| 1.12 | **Push when the Muntej team replies** (support chat) | Intercom → Settings → Integrations → Developer Hub → New app → Webhooks: URL https://katwiedukkvssuxbjbqf.supabase.co/functions/v1/intercom-webhook, topic conversation.admin.replied. Then run scripts/set-intercom-webhook-secret.ps1 with the app's Client secret. Function deployed and waiting. | Waiting for setup |
| 1.13 | **WhatsApp invite template** (muntej_join, ar + en, Utility) | Submitted 26 Oct, waiting for Meta. Until approved, invites fall back to email (when the person has one). The first version (muntej_invite) was rejected because it carried a PIN: Meta allows codes only in authentication templates. | Waiting for Meta |
| 1.14 | **WhatsApp sign-in code by template** (muntej_code, authentication) | Meta refused to create it: this business account needs permission for authentication templates (business verification in Meta Business Settings). Not blocking: people get their code by sending «رمز الدخول» to Muntej's number (the app opens it), and Saree3 replies. | Needs Meta business verification |
| 1.15 | **Read the company directory** (Build your team → Connect your system) | Google Workspace: add the scope admin.directory.user.readonly to the OAuth consent screen (Google Cloud → APIs & Services → Data access) and enable the Admin SDK API; needs a Workspace admin to sign in. Microsoft 365: set the Azure app keys (1.6) and add the delegated permission User.Read.All (admin consent). Jisr: no public API for us yet; the Jisr Excel export works through Upload a file. | Built, needs setup |
| 1.16 | **Go live on Google Play** | Play Console account (25 USD + identity; an Organization account skips the 12-testers × 14-days test), create the app, upload the .aab from the GitHub release to Internal testing, then listing / App content / Data safety from docs/store/google-play.md with graphics from store/android/, Production → send for review. Then a service-account JSON so later uploads go by themselves. Review login for App access: play-review@muntej.app + the code in REVIEW_LOGIN_CODE (demo company from scripts/store/review-seed.sql). Optional: an alias for play-review@muntej.app in Google Workspace so its code emails stop bouncing. | On hold by owner (28 Oct): Internal testing is live; Production / Send for review waits until a batch of enhancements is done |
| 1.17 | **New Expo token** | The one in EXPO_TOKEN stopped working on 27 Oct (deleted?): app updates and builds are blocked. Make one in expo.dev → Access tokens, give it to Claude (saved as the user env var and the GitHub secret). Then ship the waiting app changes: authenticator option removed from Sign-in & security (no one has it any more: removed on the server already), code screen asks for the fingerprint. | Blocked |
| 1.18 | **iPhone app in the App Store** | Apple rejected build 2 on 11 Nov for 3 things: an error at sign-in on an iPad (its request never reached our server), "looks like an app for one business" (self sign-up already works, but the screen said "Work email"), and background audio declared but unused. Fixed, in testing: the sign-in screen says "Sign in or start free · New here? This creates your own free workspace"; every sign-in failure shows its cause with a ref and reaches our log (kept on the phone when offline); background audio off. Left: switch out of Auto mode so the new table and function go live, then the test release; Mohammed makes build 3 and tests it on an iPad Air 11" simulator; you record the deletion on an iPhone; then resubmit with [docs/store/apple-resubmission.md](store/apple-resubmission.md). | Waits for you (Auto mode), then build 3 |
| 1.19 | **Report emails are off for now** | muntej.app is verified and the sender is sales@muntej.app. On the owner's call (5 Nov) only invitations and sign-in codes go by email; set the secret REPORT_EMAILS to on to bring the daily and weekly reports back. The email channel still shows in Alerts settings meanwhile. | Off until the owner asks |
| 1.20 | **WhatsApp stopped on 3 Nov: replies don't reach Muntej** | A colleague registered +966 11 520 9855 on the WhatsApp app, which took it off Muntej (she has since deleted that account). The number is re-added in nizamy.app and Meta shows it CONNECTED (new phone ID set on the server), and sending to it shows two ticks, but nothing reaches the server: linking the app to the new WhatsApp account fails ("not supported for this WhatsApp Business Account"), and the Meta app Muntej is unpublished, so Meta sends no real webhooks. Next: in the Meta app check Step 2 → Register your WhatsApp number (account and number), publish the app, then send «وش المتأخر؟» again. Templates need approval again after this. Reminder set for Sunday 8 Nov, 9:00. 9 Nov recheck: Meta refuses every API question about the WhatsApp account 1896356361727400 (even reading its name or its numbers), while the number answers, so the account itself is closed to the API, not just the link. Needs a look in WhatsApp Manager (account status / a new account for the number). **Fixed 9 Nov:** Meta now keeps the number under a "Messaging account" (1909591930011235) whose **Subscribe webhooks** switch was off (Meta app → Use cases → WhatsApp → Step 2 → Register your phone number). The owner switched it on and the app was published; messages reach Muntej again. | Done |

## 2. Needs a new app build (can't come by over-the-air update)

| # | Item |
|---|------|
| 2.1 | Muntej logo as the notification icon (configured in `app.json`, shows gray until a build) |
| 2.2 | Copy buttons + "Paste code" on the sign-in code screen (`expo-clipboard`) |
| 2.3 | Photo / file proof (`expo-image-picker`, `expo-document-picker`) |
| 2.4 | New app icon and splash |
| 2.5 | Intercom Messenger (`@intercom/intercom-react-native`, keys from EAS env via `app.config.js`): after 1.9 |

Build: `scripts/build-android.ps1` (needs an Expo token in the Terminal).

**2026-10-23: built** (build ff6a1108, all four inside). Left: install it on the phones and confirm, then move 2.1–2.4 to Done. Also point the download links (`DOWNLOAD_URL`, invite email, website) at this build.

## 3. To test on a phone (built, not verified end to end)

| # | Item |
|---|------|
| 3.0 | **Added to a company, on a real phone:** Add someone who already uses Muntej: they should get a push and the card on top, Open takes them in and you hear they joined. Share a join link with someone who has no mobile or email. Checked on the web build and against the database, not yet on a phone. Known gap: someone who joined by link and signs out can't sign in again until they have a mobile or email on their profile. |
| 3.00a | **Late tasks told at their due time (1 Dec 2026, in testing):** the minute a task passes its due time, the doer gets a reminder on the app and/or WhatsApp per their settings, and the giver gets one line. A task not confirmed yet is no longer silenced after the one «got it?» push. Several late at once = one message. Reached nobody → the giver hears why. Every skipped reminder records a reason. Tools can be read every 5 min. To check on a phone: a task given to someone due in 2 minutes; both phones get it at the due time. |
| 3.00b | **Escalation matrix + snooze (approved 2 Dec 2026):** proposal in `docs/escalation-matrix.md` (Level 1 giver at 2 days, Level 2 doer's manager at 3, Level 3 next level up at 7; snooze 2 h / tomorrow, never stops escalation). Owner: Level 2 goes to the doer's own manager; snooze is only 2 hours or tomorrow 8:00. **In testing (5 Dec 2026, testers first):** built: reminder 2 names who hears it next and offers 🔕 (2 h / next working morning 8:00, twice a day, never stops escalation); Level 1 card to the giver (⏳ 2 days · 🔁 the freest teammate · ⬆️ now); Level 2 to the doer's manager with «✋ أتابعها أنا / 💬 اسأله عني / 🔁», doer and giver told «بلّغت»; Level 3 + escalation contact; missed new date → Level 2 next morning; «ثالث تأجيل» not recommended; done → one line to everyone told; Fri/Sat not counted, after hours waits for 8:00; grouped messages; company admin settings (Level 2 ≥ 3 days, Level 3, new dates, contact); card answers in the app, «يحتاجك», the task page and WhatsApp. Left: the per-task «escalate to» choice and saying it by voice («لو تأخرت صعّدها لسعد»). |
| 3.00c | **What is finished leaves (all 8 approved, 2 Dec 2026, next to build):** decided cards leave «يحتاجك» once saved (a failed save comes back), alerts and phone notifications clear, a reply in the chat closes the request, the whole chat is read before adding, undo. 8 items, picture in `docs/finished-leaves-1.png` and `-2.png`. Not built. |
| 3.00d | **New chat per subject (2 Dec 2026, in testing):** button for a new chat, «محادثاتي» list, fresh start after a gap, old subject never leaks into the new one, WhatsApp as its own chat. Owner picked option A (2 Dec). On Muntej Test. Left out: rename / hide / search (item 8). |
| 3.00e | **Muntej in Chrome (option A, all 7 items approved 2 Dec 2026; after Calendar):** side panel + «أضفها لمنتج» on selected text. Needs the owner: Chrome Web Store account. Not built. |
| 3.00f | **Google Calendar both ways (option A, all 6 items approved 2 Dec 2026; events and invites first):** invites, prep and meeting notes in; a meeting card that sends the invite only after his tap. Needs the owner: one Google write scope. Found on the way, real today: repeating meetings read again weekly; people-in-the-meeting filter not on calendar items; private / declined events not skipped; a failed calendar read still says it works; Outlook items show under Google Calendar. Owner 4 Dec: build next, ahead of escalation, in ONE release with 3.00n; a make-a-meeting task closes once the invite is sent. Building. |
| 3.00g | **Slow follow-up counts (fixed 2 Dec 2026, applied):** Home counts follow-ups (`HEAD /followups`, mean 579 ms, 7 timed out 13:30–13:50 during QA); same pattern as the activity list (R169). Also fixed and applied: the lock clash at 12:54 where set_task_status and save_task_translation timed out (cause: a translation locks the task then its decisions, answering locks the decision then its task). |
| 3.00h | **supermuntej signs in with an emailed code only (2 Dec 2026, server live, app in testing):** no password, no WhatsApp backup; each sign-in is emailed. A stranger with many addresses could still pause it: `setup` in admin-login unlocks. Apple note wording changed, waits for the owner. |
| 3.00i | **Email when a task reached someone by neither push nor WhatsApp (approved 2 Dec 2026):** the giver is still told too. Not built. |
| 3.00j | **Super admin dashboard couldn't load (owner's screenshot, 2 Dec 2026):** the jobs count read the whole run history (23 s, limit 8). Fixed and live 2 Dec (last day only; alert counts on an index): 0.5 s first time, 0.03 s after, as the super admin. |
| 3.00k | **Super admin dashboard: gear to Settings / sign out, numbers without the QA company and the Super account (the store demo, Horizon Trading, still counts: owner not asked yet), «الخميس» on one line (owner, 2 Dec 2026):** built; the migration waits to be applied. |
| 3.00l | **Who owns it, from the chat (owner, 3 Dec 2026, all 8 approved, option A, two names = first owns + second helps):** «خليها عندي» / names settled by the server, one-tap «عندي» / names under the card and on WhatsApp, «اضفها فقط» keeps it as is, no false «تم», same meeting asked again updates its draft, no-owner tasks in «يحتاجك» and the morning report. For everyone (not testers first): it fixes his complaint and he approved all 8 items; goes live only on his OK. On Muntej Test 4 Dec (with the same-meeting fix); live on his OK. |
| 3.00n | **«✓ يبان إنها خلصت» note (owner 4 Dec 2026, all 8 approved, option B; picture docs/done-note.png):** when Muntej finds evidence a task is done (later mail, WhatsApp, Chat, Outlook, a meeting that happened, the chat) it shows the quote with one-tap close, on found cards before adding and on open tasks; never closes by itself except its own actions (sent invite); option B: the same-thread «تم» reply becomes a note too; proof tasks go to review with the quote as proof; giver told with the evidence; push / WhatsApp «نقفّلها؟», morning report outside 24 h; undo 7 days, «لا، باقية» never asks again; several folded into one line. Building, one release with 3.00f. |
| 3.00o | **Meetings app-only (owner, 5 Dec 2026: «No need for WhatsApp» … «Yes»):** take the meeting card, its buttons, free times and «خلها …» off WhatsApp; a meeting ask on WhatsApp gets a plain line pointing to the app. Next update. |
| 3.00m | **Background QA round: the screen checks don't start the web app in its own copy (../muntej-qa-bg)** (4 Dec 2026): the server checks all ran (110/112 passed), the screens failed with «connection refused» on :8099. Started by hand in that copy it answers in 90 s, so it is the detached start (or its 4-min wait). The release gate still runs the core screens. Fix: keep the web log in the report, and wait longer / start it like the gate does. |
| 3.01 | **Arabic and English on a real Android phone:** Arabic on the right, English sentences on the left, no cut letters ("مدير"), Reject all shows its bar. Checked on the web build only |
| 3.1 | Saree3's setup guide (owner + invited member), the setup bar on main screens, the 10:00 setup reminder |
| 3.2 | One-time screen tips (Home, Chat, Tasks, Tasks from email, task page, Team, Decisions, More) |
| 3.3 | Tasks from email: owner / time / priority / details from the email, 3 email accounts, Gmail switches |
| 3.4 | Invite by email + WhatsApp message; chat "invite Faisal on WhatsApp" |
| 3.5 | Weekly summary read aloud (`speak` function) |
| 3.6 | Shorter chat replies with one next step |
| 3.7 | Reset onboarding / screen tips on the test accounts (salsabilsamir@gmail.com, sales@nizamy.app) to try the new guide |
| 3.8 | Saree3's guided walkthrough on Home, Tasks, Tasks from email, task page, Team, Decisions (highlight lines up with the element; "Show me how" demos; "Teach me this page") |
| 3.9 | Notification background is drawn by Android (dark in dark mode): only the icon and name color are ours (Muntej purple, in the new build) |
| 3.10 | Muntej from WhatsApp: chat as you (questions, new task, move / give a task with Confirm), "وش يحتاجني" cards (approve a decision, approve / send back a review with a note, Done / Need time / Need help), forwarded message → Approve / Ignore, "تقرير". Tested as dry runs only (nothing sent). |
| 3.11 | Three reports a day on WhatsApp (08:00 / 13:00 / 17:30): full report + buttons inside the 24 h window, the template outside it |
| 3.12 | Fingerprint on version 1.3.0 (Play install): Home offer «تبي تفتح منتج ببصمتك؟», then sign out → «ادخل ببصمتي» goes straight in. Sign-in is now fingerprint, email code or WhatsApp only (authenticator step removed 27 Oct) |
| 3.13 | Team → «تحديد»: pick several people and delete; deleting a manager deletes their team after the confirm; Restore brings the whole group back (Select bar on Android) |
| 3.14 | Proof optional by default + «اطلب إثبات» on a task; late tile shows only unfinished tasks; «خلصت متأخرة» / «انرسلت متأخرة» labels |
| 3.15 | Admin setup chat with Saree3 (screen 63): sign up with a new email → company card → team by voice / photo / file → first task → Home; leave halfway → Home card resumes. Tested on web with a test company (Najm, khalid@najm-logistics.test) |
| 3.16 | Manager / employee setup chat (screen 63): invited person signs in → confirm role, manager and team → how to reach you → fingerprint (phone) → first task with وصلت / أحتاج وقت / مساعدة → manager: who joined + remind → Home. Tested on web as test Faisal (manager) and Saad (employee) in the Najm test company; fingerprint only on a phone |
| 3.17 | Onboarding on WhatsApp + reminders: an invited person who writes to Muntej's number is signed in by it and set up there (صح / فيه غلط → first task or team reminder); whoever invited them hears «X في منتج الحين 🎉»; the daily 09:30 job nudges setups left halfway (day 1 and 3, from 29 Oct on) and resends unopened invites (day 1 and 3). Tested in simulation with test Maha (fake mobile 966500000777) |

## 4. Later ideas (not started)

| # | Item |
|---|------|
| 4.1 | Meeting bot for any platform (Zoom, Teams, Meet) via a paid meeting-bot service |
| 4.2 | ~~Rename "Tasks from email"~~ done: "Tasks from your tools" (24 Oct) |
| 4.3 | Connect your tools: show every linked account of the same tool (today the card status shows the first one) |
| 4.4 | Follow-ups scheduled before 23 Oct keep the old text; only new tasks get Saree3's new voice |
| 4.5 | Clear "you deleted your account" message on sign-in (today a generic error) and let a manager re-add someone who left |
| 4.7 | Onboarding: a «كمّل هنا في الواتساب» button on the WhatsApp invite itself (needs a new template version once muntej_join is approved), and set-up status (set up / not yet) next to invite status on the Team list |
| 4.8 | Better company name from the email domain ("najm-logistics" → "Najm Logistics"; today the dash stays) in the sign-up trigger |
| 4.9 | **Hindi: a Hindi speaker should read the main screens** before it's advertised (all 4,167 strings are machine translated). Hindi WhatsApp templates still need submitting to Meta through the `whatsapp` setup action; until approved, the English template goes out with the Hindi text inside |
| 4.10 | Translate more than tasks: chat and direct messages, proof notes and comments still stay in the words they were written in |
| 4.11 | The task screen doesn't show the description or definition of done, so their translations aren't visible there yet |
| 4.12 | Tasks listed under a connected tool (`useToolTasks`) and in lists that come straight from database functions still show the original title |
| 4.13 | Demo picker: Faisal (966500000002) signs in to a login with no profile, so he sees "not added yet" and no tasks (found 5 Nov, not caused by translation) |

## 5. Cleanup

| # | Item |
|---|------|
| 5.1 | Invite-code tables and functions are unused since codes were dropped (`invite_codes`, `invite_joins`, `invite_attempts`, `create_invite_code`, `redeem_invite`…): drop them in a migration |
| 5.2 | Side sessions started earlier (chat table card, logo, review countdown) are idle: confirm nothing is left unmerged |

---

## Done

(move finished items here with the date)

- 2026-12-05 · In testing: Escalation: late tasks go to the giver at 2 working days, the person above at 3, the next level at 7, with a done line to everyone told; «ذكّرني بعدين» 2 hours or tomorrow 8:00 (escalation still runs); Fri/Sat skipped; company settings; clear wording (server: autopilot, daily-summary, intercom-webhook, muntej-chat, onboarding-nudges, send-followups, sync-sources, team-alerts, whatsapp · Muntej Test update 1.0.0)
- 2026-12-05 · In testing: Meetings: never on a clashing time (nearest time free for everyone with why, «خلها …», a clashing send asks first, 10-min gap); meetings app-only on WhatsApp (server: connect, intake, muntej-chat, sync-sources, team-import, whatsapp · Muntej Test update 1.0.0)
- 2026-12-04 · In testing: Meeting card: every invitee's email, team/outside, free/busy; «عدّل» on the same card; WhatsApp lines, free times and «خلها …»; what invitees receive; length and time zone; description in the invite; email typo warning (server: connect, intake, muntej-chat, sync-sources, team-import, whatsapp · Muntej Test update 1.0.0)
- 2026-12-04 · In testing: Google Calendar: ask for a meeting, the invite goes after your tap (clashes, free times, change/cancel, invites and prep in, reading fixes); «✓ يبان إنها خلصت» note with the words found, one tap to close, nothing closes on a guess (server: autopilot, connect, daily-summary, intake, intercom-webhook, invite, muntej-chat, onboarding-nudges, phone-auth, public-api, send-followups, sync-sources, team-alerts, team-import, whatsapp · Muntej Test update 1.0.0)
- 2026-12-04 · In testing: Same meeting asked again: no false «رتبت لك مهمة», answered from the data with the owner choices (server: muntej-chat)
- 2026-12-04 · In testing: Who owns it, from the chat: «عندي» and names, one-tap choices, no false «تم», no-owner tasks in «يحتاجك»; faster QA (critical checks first, the rest in the background) (server: autopilot, daily-summary, intercom-webhook, muntej-chat, onboarding-nudges, send-followups, sync-sources, team-alerts, whatsapp · Muntej Test update 1.0.0)
- 2026-12-03 · In testing: Super admin dashboard: gear to Settings and sign out, numbers without our test companies, day names on one line (Muntej Test update 1.0.0)
- 2026-12-02 · In testing: supermuntej signs in with a code sent to their email only (no password) (server: admin-login · Muntej Test update 1.0.0)
- 2026-12-02 · In testing: Late tasks are told at their due time on the app and WhatsApp, and the giver hears what really happened; a new chat for every subject (＋ and «محادثاتي»); Home's follow-up count is fast; Google tools can be read every 5 minutes (server: autopilot, connect, daily-summary, intercom-webhook, muntej-chat, onboarding-nudges, send-followups, sync-sources, team-alerts, whatsapp · Muntej Test update 1.0.0)
- 2026-12-01 · In testing: Home's activity list loads in under a second (was 2–23 s and sometimes failed)
- 2026-12-01 · In testing: Saree3 never moves a date by himself and late reminders reach WhatsApp; instant Done/Add; tasks by person; bigger objective text; Saree3 38 px; «ابدأ من هنا» one step; notifications-off line; giver told when a task reached nobody; one name each; plain errors with a ref; honest load failures; Saree3 chat never hangs; invites open the right store (server: autopilot, client-error, daily-summary, intake, muntej-chat, send-followups, whatsapp · Muntej Test update 1.0.0)
- 2026-11-21 · Live: Cancel a task in one tap: ✕ on each task, «تلغيها؟» then «رجّعها» for 6 seconds; ask the giver to cancel («اطلب إلغاءها»); Found tasks in full before you decide; one «يحتاجك» with filters and one number; asks you can't give go to your manager; «لما تخلصها» on the task page; Meet reads meetings you attended; no stray spinner on iPhone; faster QA; Sign in or start free; every sign-in failure shows its cause with a ref and reaches our log; background audio off (Apple 11 Nov); read now you can follow; one «يحتاجك» number; Apple review status docs (no app change); Saree3 is the Muntej mark; Home drops «اللي عيني عليه عنك»; closed-tasks list from the data; faster QA; Saree3 is a lightning bolt on a light turquoise orb; Your shortcuts: side tab or from Saree3, chosen in Settings; Home drops the shortcut row; WhatsApp late tasks: summary, a card per task with its own buttons, then the next; «المتأخر» and «الأدوات» answer straight away; WhatsApp late tasks: «🛑 ألغها» in a card's options, with «↩️ رجّعها» (on for everyone: quick_cancel, found_task_choices, one_needs_you, ask_up_requests, when_finished, meet_attended, read_progress, shortcuts)
- 2026-11-21 · In testing: WhatsApp late tasks: «🛑 ألغها» in a card's options, with «↩️ رجّعها» (server: whatsapp)
- 2026-11-21 · In testing: WhatsApp late tasks: summary, a card per task with its own buttons, then the next; «المتأخر» and «الأدوات» answer straight away (server: muntej-chat, whatsapp)
- 2026-11-20 · In testing: Your shortcuts: side tab or from Saree3, chosen in Settings; Home drops the shortcut row (Muntej Test update 1.0.0)
- 2026-11-20 · In testing: Saree3 is a lightning bolt on a light turquoise orb (Muntej Test update 1.0.0)
- 2026-11-20 · In testing: Saree3 is the Muntej mark; Home drops «اللي عيني عليه عنك»; closed-tasks list from the data; faster QA (server: muntej-chat · Muntej Test update 1.0.0)
- 2026-11-12 · In testing: Apple review status docs (no app change)
- 2026-11-12 · In testing: Sign in or start free; every sign-in failure shows its cause with a ref and reaches our log; background audio off (Apple 11 Nov); read now you can follow; one «يحتاجك» number (server: client-error, connect, intake, sync-sources, team-import · Muntej Test update 1.0.0)
- 2026-11-11 · In testing: Found tasks in full before you decide; one «يحتاجك» with filters and one number; asks you can't give go to your manager; «لما تخلصها» on the task page; Meet reads meetings you attended; no stray spinner on iPhone; faster QA (server: autopilot, connect, daily-summary, intake, intercom-webhook, muntej-chat, onboarding-nudges, public-api, send-followups, sync-sources, team-alerts, team-import, whatsapp · Muntej Test update 1.0.0)
- 2026-11-10 · In testing: Cancel a task in one tap: ✕ on each task, «تلغيها؟» then «رجّعها» for 6 seconds; ask the giver to cancel («اطلب إلغاءها») (server: autopilot, daily-summary, intercom-webhook, muntej-chat, onboarding-nudges, send-followups, sync-sources, team-alerts, whatsapp · Muntej Test update 1.0.0)
- 2026-11-10 · Live: One Cancel, split row with X, chat stops inventing cards; Task page buttons (N2) + close or review choice (N3); Nouran's testing N1-N23: task buttons, busy in own words, real thanks, approvals, needs-you tab, WhatsApp replies; Decisions: clean header, already-done, no spinner; DM work to the right person; reminders for invited people; reviewer + consultant agents; Super admin: system dashboard, no notifications; one report per phone with the company name and the same numbers; Tools bring only your work; answer questions on WhatsApp; AI on by default; one need-you count; closed tasks in the chat; iPhone Muntej Test build setup; Task page shows details and «جاوب»; WhatsApp tools drop-down with who/when; clearer tools alert; due-date buttons fixed; own asks never on your list; ideas send again (on for everyone: decision_finish, tools_only_mine, task_answers)
- 2026-11-10 · In testing: Task page shows details and «جاوب»; WhatsApp tools drop-down with who/when; clearer tools alert; due-date buttons fixed; own asks never on your list; ideas send again (server: admin-login, answer-detail, autopilot, connect, daily-summary, intake, intercom-webhook, invite, muntej-chat, onboarding-nudges, phone-auth, public-api, send-followups, sync-sources, team-alerts, team-import, whatsapp · Muntej Test update 1.0.0)
- 2026-11-10 · In testing: Tools bring only your work; answer questions on WhatsApp; AI on by default; one need-you count; closed tasks in the chat; iPhone Muntej Test build setup (server: autopilot, connect, daily-summary, intake, intercom-webhook, muntej-chat, onboarding-nudges, public-api, send-followups, sync-sources, team-alerts, team-import, whatsapp · Muntej Test update 1.0.0)
- 2026-11-10 · In testing: Super admin: system dashboard, no notifications; one report per phone with the company name and the same numbers (server: admin-login, autopilot, connect, daily-summary, delete-account, intake, intercom-webhook, invite, localize-text, muntej-chat, onboarding-nudges, parse-task, phone-auth, public-api, quick-login, send-followups, speak, suggest-skills, suggest-steps, support-identity, sync-sources, team-alerts, team-import, transcribe, translate-task, verify-proof, webhook-dispatch, whatsapp · Muntej Test update 1.0.0)
- 2026-11-10 · In testing: Decisions: clean header, already-done, no spinner; DM work to the right person; reminders for invited people; reviewer + consultant agents (server: connect, intake, onboarding-nudges, public-api, sync-sources, team-import, whatsapp · Muntej Test update 1.0.0)
- 2026-11-09 · In testing: Nouran's testing N1-N23: task buttons, busy in own words, real thanks, approvals, needs-you tab, WhatsApp replies (server: autopilot, connect, daily-summary, intake, intercom-webhook, muntej-chat, onboarding-nudges, public-api, send-followups, sync-sources, team-alerts, team-import, whatsapp · Muntej Test update 1.0.0)
- 2026-11-09 · In testing: Task page buttons (N2) + close or review choice (N3) (server: autopilot, daily-summary, intercom-webhook, muntej-chat, onboarding-nudges, send-followups, sync-sources, team-alerts · Muntej Test update 1.0.0)
- 2026-11-09 · In testing: One Cancel, split row with X, chat stops inventing cards (server: muntej-chat, whatsapp · Muntej Test update 1.0.0)
- 2026-11-09 · Live: Ask sends a real question; small language menu on sign-in; AI permission before anything goes to OpenAI; From → To on tasks with one-tap change; meeting tasks grouped by meeting and person; meeting and email tasks only for the right people; Task page sections (needed from you / where it stands); From → To on found tasks; steps only on tap; Team from mail: real contacts only, email decides, faster; joined people reminded of their tasks; meeting tasks show from → to; tool page loaders stop; Connect your system removed; chat no longer breaks after marking a task done (Android); Team from mail: Add or No on each person, outside people apart, never you; who sees and gives tasks: your team, tasks your team handed out, tasks naming you, give to your team and your level (admins see all); Team from mail: Add asks under whom, then invitations go out; budget is optional everywhere; tasks load about 15x faster (on for everyone: ai_consent, assign_rules)
- 2026-11-08 · In testing: Team from mail: Add asks under whom, then invitations go out; budget is optional everywhere; tasks load about 15x faster (server: muntej-chat, parse-task · Muntej Test update 1.0.0)
- 2026-11-08 · In testing: Team from mail: Add or No on each person, outside people apart, never you; who sees and gives tasks: your team, tasks your team handed out, tasks naming you, give to your team and your level (admins see all) (server: connect, muntej-chat, team-import · Muntej Test update 1.0.0)
- 2026-11-08 · In testing: Team from mail: real contacts only, email decides, faster; joined people reminded of their tasks; meeting tasks show from → to; tool page loaders stop; Connect your system removed; chat no longer breaks after marking a task done (Android) (server: team-import · Muntej Test update 1.0.0)
- 2026-11-08 · In testing: Task page sections (needed from you / where it stands); From → To on found tasks; steps only on tap (server: muntej-chat · Muntej Test update 1.0.0)
- 2026-11-08 · In testing: From → To on tasks with one-tap change; meeting tasks grouped by meeting and person; meeting and email tasks only for the right people (server: connect, intake, public-api, sync-sources, team-import, whatsapp · Muntej Test update 1.0.0)
- 2026-11-08 · In testing: Ask sends a real question; small language menu on sign-in; AI permission before anything goes to OpenAI (server: admin-login, autopilot, connect, daily-summary, delete-account, intake, intercom-webhook, invite, localize-text, muntej-chat, onboarding-nudges, parse-task, phone-auth, public-api, quick-login, send-followups, speak, suggest-skills, suggest-steps, support-identity, sync-sources, team-alerts, team-import, transcribe, translate-task, verify-proof, webhook-dispatch, whatsapp · Muntej Test update 1.0.0)
- 2026-11-08 · Live: Team from your mail; test-before-live releases (on for everyone: team_from_mail)
- 2026-11-06 · In testing: Team from your mail; test-before-live releases (server: autopilot, daily-summary, team-import · Muntej Test update 1.0.0 · new build android-test-1.0.0-mw51fc3z)
- 2026-11-06 · Arabic task messages can't swap who gave the task and who received it (server: connect, intake, muntej-chat, public-api, sync-sources, whatsapp)
- 2026-11-05 · Muntej in Hindi: a language people can choose, with Arabic staying the default (server: admin-login, autopilot, connect, daily-summary, delete-account, intake, intercom-webhook, invite, localize-text, muntej-chat, onboarding-nudges, parse-task, phone-auth, public-api, quick-login, send-followups, speak, suggest-skills, suggest-steps, support-identity, sync-sources, team-alerts, team-import, transcribe, translate-task, verify-proof, webhook-dispatch, whatsapp · app update 1.0.0)
- 2026-11-05 · Tasks reach each person in their language, with the original one tap away (server: autopilot, daily-summary, intercom-webhook, muntej-chat, onboarding-nudges, send-followups, sync-sources, team-alerts, translate-task, whatsapp · app update 1.0.0)
- 2026-11-05 · Decisions and task buttons answer at once; Saree3 stops showing a false error on polite replies (server: muntej-chat · app update 1.0.0)
- 2026-11-05 · Main buttons always show their label; invitations open Google Play; report emails off for now; admins can delete their account; Saree3 spots more duplicates and dates every task it just made (server: daily-summary, delete-account, muntej-chat, quick-login · app update 1.0.0)
- 2026-11-04 · Active means really signed in; direct messages go to the right person; Arabic reads right to left; Reject all shows progress (server: connect, intake, invite, muntej-chat, onboarding-nudges, public-api, sync-sources, whatsapp · app update 1.0.0)
- 2026-11-04 · People added to a company are really told; Team shows who knows (server: admin-login, autopilot, daily-summary, intercom-webhook, invite, muntej-chat, onboarding-nudges, phone-auth, quick-login, send-followups, sync-sources, team-alerts, whatsapp · app update 1.0.0)
- 2026-11-04 · Chat makes a real task per person, counts match Home, QA checks real cases (server: connect, daily-summary, intake, muntej-chat, public-api, sync-sources, whatsapp · app update 1.0.0)
- 2026-11-04 · Chats: your own asks to others are not your tasks (server: connect, intake, public-api, sync-sources, whatsapp)
- 2026-11-04 · Email and chat bring only work asked of you (server: connect, intake, public-api, sync-sources, whatsapp)
- 2026-11-04 · Email and chat bring only work asked of you (server: connect, intake, public-api, sync-sources, whatsapp)
- 2026-11-02 · Support replies notify at once, chat stays on tasks (server: intercom-webhook, muntej-chat)
- 2026-11-02 · Chat asks one sharp question for vague tasks, clear errors with auto retry, full month tab label, WhatsApp needs your number (server: muntej-chat · app update 1.0.0)
- 2026-11-02 · Clearer scroll-down hint in Saree3's tour (app update 1.0.0)
- 2026-11-02 · Setup chat understands a no instead of naming the company no (app update 1.0.0)
- 2026-11-02 · Tapping a notification never shows Page could not be found (server: autopilot, daily-summary, intercom-webhook, muntej-chat, onboarding-nudges, send-followups, sync-sources, team-alerts · app update 1.0.0)
- 2026-11-02 · Super admin signs in as supermuntej: password + code on email (server: admin-login, phone-auth · app update 1.0.0)
- 2026-11-02 · WhatsApp: a tapped button acts in the account it belongs to (server: whatsapp)
- 2026-11-02 · Manager alerts reach WhatsApp: decisions, work to review, help asked (server: autopilot, daily-summary, intercom-webhook, muntej-chat, onboarding-nudges, send-followups, sync-sources, team-alerts · app update 1.0.0)
- 2026-11-02 · No fake numbers for new users; updates never restart mid-onboarding (app update 1.0.0)
- 2026-11-01 · Setup chat: employees can fix their name, one welcome message (app update 1.0.0)
- 2026-11-01 · Team: no duplicate people, recording indicator, Team title and tags (server: connect, muntej-chat, team-import · app update 1.0.0)
- 2026-11-01 · Store version 1.0.0 (app update 1.0.0)
- 2026-10-29 · Onboarding release 3: setup on WhatsApp, joined notices, daily reminders (server: autopilot, daily-summary, intercom-webhook, invite, muntej-chat, onboarding-nudges, send-followups, sync-sources, team-alerts, whatsapp · app update 1.3.0)
- 2026-10-29 · Onboarding release 2: manager and employee setup chat (app update 1.3.0)
- 2026-10-29 · Onboarding release 1: admin setup chat with Saree3 (app update 1.3.0)
- 2026-10-29 · Arabic by default + language button; How should I reach you?; WhatsApp numbered list (server: autopilot, daily-summary, intercom-webhook, muntej-chat, send-followups, sync-sources, team-alerts, whatsapp · app update 1.3.0)
- 2026-10-28 · Add on a found task: expired sign-in is refreshed and retried; plain error otherwise (server: autopilot, connect, daily-summary, intake, intercom-webhook, muntej-chat, public-api, send-followups, sync-sources, team-alerts, whatsapp · app update 1.3.0)
- 2026-10-29 · Arabic by default with an English / العربية button before sign-in; "How should I reach you?" (App / WhatsApp / Both) in Settings; WhatsApp: tasks found in tools as one numbered list, approve / ignore all or by numbers (app update + server)
- 2026-10-28 · Add on a found task no longer fails with "non-2xx status code": an expired sign-in is refreshed and retried once; other failures say so plainly (app update)
- 2026-10-28 · Chats aren't tasks: call / meeting set-ups, answered asks and someone's own work list are no longer tasks; in a chat a teammate gets work only when named (server only, live)
- 2026-10-28 · "Your steps in Muntej" moves for everyone: recorded for admins too, and your own tasks count (opened, moved, finished) (server only, live)
- 2026-10-28 · WhatsApp: one report per number (the account you work in, same as the chat); "What needs me" also lists the team's late tasks (server only, live)
- 2026-10-28 · Sign-in is fingerprint, email code or WhatsApp only; code screen offers the fingerprint; shorter WhatsApp report (server: daily-summary, quick-login · app update 1.3.0)
- 2026-10-28 · Short WhatsApp report: one message (counts + up to 3 things that need you + buttons); full report stays in email (server only, live)
- 2026-10-27 · Backlog updates itself on every release
- 2026-10-27 · Fingerprint-only sign-in, Home fingerprint offer, "Sign-in & security" row
- 2026-10-27 · `npm run ship` one-step release; Android builds on GitHub (1.3.0 APK built)
- 2026-10-27 · Delete several people / a whole team with restore; proof optional; late vs finished late
- 2026-10-26 · QA robot (`npm run qa`)
