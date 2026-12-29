-- 029: ניקוי אוטומטי של טוקני הכניסה של סוכן הבדיקה (בעל המערכת, 2026-12-29).
-- עד עכשיו סוכן הניטור היומי הריץ delete בעצמו בכל ריצה, אבל משפט delete דרך מחבר
-- Supabase דורש אישור ידני, ובריצה מתוזמנת אין מי שיאשר. לכן הניקוי עבר לתוך
-- הדאטהבייס: עבודת pg_cron יומית שמוחקת טוקנים שפג תוקפם לפני יותר מיום.
-- הסוכן ממשיך רק להכניס טוקן חדש (insert) בכל ריצה.

create extension if not exists pg_cron;

-- אידמפוטנטי: אם עבודה בשם הזה כבר קיימת, הסר אותה קודם.
do $$
begin
  perform cron.unschedule('cleanup-qa-agent-tokens');
exception when others then
  null;
end;
$$;

-- כל יום ב-03:10 UTC (05:10 שעון ישראל בחורף): מחיקת טוקנים שפגו לפני יותר מיום.
select cron.schedule(
  'cleanup-qa-agent-tokens',
  '10 3 * * *',
  $job$ delete from public.qa_agent_tokens where expires_at < now() - interval '1 day' $job$
);
