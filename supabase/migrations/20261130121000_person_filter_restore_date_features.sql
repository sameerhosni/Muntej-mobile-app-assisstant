-- Owner, 30 Nov 2026 (consultant items 6 and 8, all approved): two new things to announce (R69). Testers first.
--  person_filter  Tasks → «⋯» → «حسب الشخص»: whose hands it is in (عنده) or who asked for it (منه)
--  restore_date   a task Saree3 moved by himself before: «رجّع الموعد الأصلي» on its page
insert into public.features (key, audience, released_at, testing, title, title_ar, benefit, benefit_ar, sort) values
  ('person_filter', 'all', now(), true, 'Tasks by person',
   'المهام حسب الشخص',
   'In Tasks, tap ⋯ and pick a person: the tasks they are doing, or the ones they asked you for (from the team or from Google Chat and Gmail).',
   'في المهام اضغط ⋯ واختر شخص: المهام اللي عنده، أو اللي طلبها منك (من الفريق أو من قوقل شات والإيميل).', -33),
  ('restore_date', 'all', now(), true, 'Your dates are yours',
   'مواعيدك بيدك',
   'I no longer move a late task''s date by myself: I remind you, and you pick. A task I moved before shows «Put the first date back».',
   'ما عاد أغيّر موعد مهمة متأخرة بنفسي: أذكّرك وأنت تختار. والمهمة اللي أجّلتها قبل يطلع فيها «رجّع الموعد الأصلي».', -34)
on conflict (key) do nothing;

-- «ابدأ من هنا» (owner, 30 Nov 2026, consultant item 2): one card with one next step instead of four onboarding layers
insert into public.features (key, audience, released_at, testing, title, title_ar, benefit, benefit_ar, sort) values
  ('start_here', 'all', now(), true, 'Start here: one step at a time',
   'ابدأ من هنا: خطوة وحدة كل مرة',
   'One card on Home shows your next step and one button. It ticks by itself as you go.',
   'بطاقة وحدة في الرئيسية فيها خطوتك الجاية وزر واحد، وتتعلّم لحالها كل ما خلصت خطوة.', -35)
on conflict (key) do nothing;
