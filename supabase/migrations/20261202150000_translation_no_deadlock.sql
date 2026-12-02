-- Found 2 Dec 2026 by QA (a deadlock at 12:54; set_task_status and save_task_translation timed out right after): saving a
-- translation locks the task, then its decisions; answering a decision locks the decision, then its task (a trigger).
-- A person answering while their task was being translated could get an error. The translation no longer waits for a
-- decision that is being answered: that decision keeps its words, everything else is as before (the function is the
-- live one, only that line changed).
CREATE OR REPLACE FUNCTION public.save_task_translation(p_task uuid, p_lang text, p_source jsonb, p_out jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  t public.tasks;
  cur jsonb;
  f text;
  s record;
  first_time boolean;
begin
  select * into t from public.tasks where id = p_task for update;
  if t.id is null then return false; end if;
  first_time := not (t.translations ? p_lang);
  cur := coalesce(t.translations -> p_lang, '{}'::jsonb);
  foreach f in array array['title', 'description', 'goal', 'definition_of_done'] loop
    if nullif(trim(p_out ->> f), '') is not null and p_source ->> f is not distinct from to_jsonb(t) ->> f then
      cur := jsonb_set(cur, array[f], p_out -> f);
    end if;
  end loop;
  for s in select id, title from public.subtasks where task_id = p_task loop
    if nullif(trim(p_out -> 'steps' ->> s.id::text), '') is not null and p_source -> 'steps' ->> s.id::text is not distinct from s.title then
      cur := jsonb_set(cur, array['steps'], coalesce(cur -> 'steps', '{}'::jsonb) || jsonb_build_object(s.id::text, p_out -> 'steps' -> s.id::text));
    end if;
  end loop;
  update public.tasks set translations = jsonb_set(translations, array[p_lang], cur) where id = p_task;

  update public.alerts set
    title = public.task_text_in(title, p_task, 'en'), body = public.task_text_in(body, p_task, 'en'),
    title_ar = public.task_text_in(title_ar, p_task, 'ar'), body_ar = public.task_text_in(body_ar, p_task, 'ar')
   where task_id = p_task;
  update public.followups set
    message = public.task_text_in(message, p_task, 'en'), message_ar = public.task_text_in(message_ar, p_task, 'ar')
   where task_id = p_task;
  update public.decisions set
    title = public.task_text_in(title, p_task, 'en'), recommendation = public.task_text_in(recommendation, p_task, 'en'),
    title_ar = public.task_text_in(title_ar, p_task, 'ar'), recommendation_ar = public.task_text_in(recommendation_ar, p_task, 'ar')
   -- one being answered right now is left alone: answering locks the decision, then its task (busy_agreed_back_to_giver);
   -- here the task is locked already, so waiting would be a deadlock (12:54, 2 Dec 2026)
   where id in (select d.id from public.decisions d where d.task_id = p_task for update skip locked);

  if first_time then
    insert into public.activity_log (actor_type, task_id, action, summary, summary_ar, reason, undoable)
    values (
      'muntej', p_task, 'task_translated',
      format('Translated "%s" so everyone on it can read it', t.title),
      format('ترجمت «%s» عشان كل اللي عليها يقرونها', t.title),
      format('%s → %s', t.source_language, p_lang),
      false
    );
  end if;
  return first_time;
end;
$function$;
