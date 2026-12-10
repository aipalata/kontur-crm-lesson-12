-- Enable pg_cron and pg_net in the dedicated Supabase project first.
-- Replace the URL with the verified Vercel production URL.
-- Execute once; cron.alter_job can change or disable the job after submission.
select cron.schedule('kontur-crm-due', '10 seconds', $job$
  select net.http_post(
    url := 'https://kontur-crm-lesson-12.vercel.app/api/cron',
    body := '{}'::jsonb,
    timeout_milliseconds := 150000
  ) where exists (
    select 1 from crm_private.workspaces
    where pending_at<=now() and lease_until<=now() and expires_at>now()
  );
$job$);
