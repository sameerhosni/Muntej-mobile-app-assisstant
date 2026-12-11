-- Build your team from mail, fixed (owner, 11 Dec 2026: "Do all fixes … in the best ux"): ticks and one-tap choices,
-- «هذا نفس …؟», no-email people asked for a contact, colleagues' emails from the company directory, the Team screen's
-- waiting lines. Testers first (R209): the directory permission and the same-person question wait on this row.
insert into public.features (key, audience, released_at, testing, title, title_ar, benefit, benefit_ar, sort) values
  ('team_mail_fixes', 'manager', now(), true, 'Build your team from your mail: tick and add in one go',
   'ابنِ فريقك من إيميلاتك: علّم وأضف مرة وحدة',
   'Colleagues from your mail and chats come as a short list with ticks, with their emails from your company directory. Muntej asks when someone looks like a teammate, and Team says who hasn''t joined and what to do.',
   'زملاءك من إيميلاتك ومحادثاتك يجون في قائمة قصيرة تعلّم عليها، وإيميلاتهم من دليل الشركة. وإذا أحد يشبه واحد من فريقك منتج يسألك، وصفحة الفريق تقول لك مين ما دخل ووش تسوي.', -41)
on conflict (key) do nothing;
