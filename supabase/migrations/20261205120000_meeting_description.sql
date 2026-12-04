-- The meeting card's description (owner, 5 Dec 2026, picture docs/meeting-card-details.png): what he said the meeting is
-- for (or the linked task's title / goal), shown as «الوصف: …», editable in «عدّل», and sent as the Google event's
-- description. Idempotent; apply as UTF-8 (R74).
alter table public.meetings add column if not exists description text;
