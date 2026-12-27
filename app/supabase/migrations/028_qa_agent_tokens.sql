-- 028: טוקנים חד פעמיים לכניסת סוכן הבדיקה (בעל המערכת, 2026-12-27: סוכן אוטומטי שעובר על
-- מסלול רכישת הקרדיטים בפרודקשן, עד עמוד הסליקה ולא כולל חיוב).
-- הסוכן מייצר טוקן אקראי, רושם כאן רק את ה-sha256 שלו עם תוקף קצר (service role בלבד),
-- ו-/api/qa/agent-login שורף אותו בשימוש הראשון. אין סוד קבוע: טוקן שדלף הוא חסר ערך אחרי דקות.
-- RLS פעיל בלי מדיניות: ללקוחות (anon / authenticated) אין שום גישה לטבלה.

create table if not exists public.qa_agent_tokens (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

alter table public.qa_agent_tokens enable row level security;

comment on table public.qa_agent_tokens is
  'One-time login tokens (sha256 hashes) for the QA monitoring agent; written and read by the service role only';
