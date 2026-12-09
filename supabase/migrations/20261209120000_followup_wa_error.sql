-- Why a WhatsApp reminder didn't go (owner, 9 Dec 2026: "I didn't receive a notification from the WhatsApp"): Meta's own
-- answer was only in the function log, which nobody can read later. Kept with the reminder, server only (like the rest).
alter table public.followups add column if not exists wa_error text;
