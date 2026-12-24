-- ============================================================================
-- Migration 0005 — Autorização administrativa explícita
-- ============================================================================
-- Fonte de verdade: `app_metadata.role = 'admin'` no JWT do Supabase.
--
-- `app_metadata` só pode ser alterado pelo service_role/dashboard. O usuário
-- não consegue promovê-lo via signup, update de perfil ou API pública.
--
-- PRÉ-REQUISITO DE DEPLOY:
--   Antes de aplicar esta migration em produção, defina
--   `app_metadata.role = "admin"` para cada conta administrativa legítima no
--   Supabase Dashboard (Authentication > Users > app_metadata) ou via
--   Admin API/service_role. Depois, o administrador deve sair e entrar
--   novamente para receber um JWT atualizado.
--
--   Se nenhuma conta tiver o claim, o painel ficará bloqueado. Isso é
--   intencional: não há fallback para "qualquer autenticado".
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Helpers de autorização
-- ----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin',
    false
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;

create or replace function public.assert_admin()
returns void
language plpgsql
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Acesso restrito a administradores.'
      using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.assert_admin() from public, anon;
grant execute on function public.assert_admin() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Projetos
-- ----------------------------------------------------------------------------
drop policy if exists "projects_select_public" on public.projects;
drop policy if exists "projects_insert_authenticated" on public.projects;
drop policy if exists "projects_update_authenticated" on public.projects;
drop policy if exists "projects_delete_authenticated" on public.projects;
drop policy if exists "projects_select_published" on public.projects;
drop policy if exists "projects_select_admin" on public.projects;
drop policy if exists "projects_insert_admin" on public.projects;
drop policy if exists "projects_update_admin" on public.projects;
drop policy if exists "projects_delete_admin" on public.projects;

create policy "projects_select_published"
  on public.projects
  for select
  to anon, authenticated
  using (published = true);

create policy "projects_select_admin"
  on public.projects
  for select
  to authenticated
  using ((select public.is_admin()));

create policy "projects_insert_admin"
  on public.projects
  for insert
  to authenticated
  with check ((select public.is_admin()));

create policy "projects_update_admin"
  on public.projects
  for update
  to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy "projects_delete_admin"
  on public.projects
  for delete
  to authenticated
  using ((select public.is_admin()));

-- ----------------------------------------------------------------------------
-- 3. Imagens de projetos
-- ----------------------------------------------------------------------------
drop policy if exists "project_images_select_public" on public.project_images;
drop policy if exists "project_images_insert_authenticated" on public.project_images;
drop policy if exists "project_images_update_authenticated" on public.project_images;
drop policy if exists "project_images_delete_authenticated" on public.project_images;
drop policy if exists "project_images_select_published" on public.project_images;
drop policy if exists "project_images_select_admin" on public.project_images;
drop policy if exists "project_images_insert_admin" on public.project_images;
drop policy if exists "project_images_update_admin" on public.project_images;
drop policy if exists "project_images_delete_admin" on public.project_images;

create policy "project_images_select_published"
  on public.project_images
  for select
  to anon, authenticated
  using (
    exists (
      select 1
      from public.projects p
      where p.id = project_images.project_id
        and p.published = true
    )
  );

create policy "project_images_select_admin"
  on public.project_images
  for select
  to authenticated
  using ((select public.is_admin()));

create policy "project_images_insert_admin"
  on public.project_images
  for insert
  to authenticated
  with check ((select public.is_admin()));

create policy "project_images_update_admin"
  on public.project_images
  for update
  to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy "project_images_delete_admin"
  on public.project_images
  for delete
  to authenticated
  using ((select public.is_admin()));

-- ----------------------------------------------------------------------------
-- 4. Storage (bucket legado project-images)
-- ----------------------------------------------------------------------------
drop policy if exists "project_images_storage_select_public" on storage.objects;
drop policy if exists "project_images_storage_insert_authenticated" on storage.objects;
drop policy if exists "project_images_storage_update_authenticated" on storage.objects;
drop policy if exists "project_images_storage_delete_authenticated" on storage.objects;
drop policy if exists "project_images_storage_insert_admin" on storage.objects;
drop policy if exists "project_images_storage_update_admin" on storage.objects;
drop policy if exists "project_images_storage_delete_admin" on storage.objects;

create policy "project_images_storage_select_public"
  on storage.objects
  for select
  to anon, authenticated
  using (bucket_id = 'project-images');

create policy "project_images_storage_insert_admin"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'project-images'
    and name like 'projects/%'
    and name !~ '(^|/)\.\.(/|$)'
    and (select public.is_admin())
  );

create policy "project_images_storage_update_admin"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'project-images'
    and name like 'projects/%'
    and name !~ '(^|/)\.\.(/|$)'
    and (select public.is_admin())
  )
  with check (
    bucket_id = 'project-images'
    and name like 'projects/%'
    and name !~ '(^|/)\.\.(/|$)'
    and (select public.is_admin())
  );

create policy "project_images_storage_delete_admin"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'project-images'
    and name like 'projects/%'
    and name !~ '(^|/)\.\.(/|$)'
    and (select public.is_admin())
  );

-- ----------------------------------------------------------------------------
-- 5. Analytics — leitura apenas para admin
-- ----------------------------------------------------------------------------
drop policy if exists "analytics_sessions_select_authenticated" on public.analytics_sessions;
drop policy if exists "analytics_daily_aggregates_select_authenticated" on public.analytics_daily_aggregates;
drop policy if exists "analytics_sessions_select_admin" on public.analytics_sessions;
drop policy if exists "analytics_daily_aggregates_select_admin" on public.analytics_daily_aggregates;

create policy "analytics_sessions_select_admin"
  on public.analytics_sessions
  for select
  to authenticated
  using ((select public.is_admin()));

create policy "analytics_daily_aggregates_select_admin"
  on public.analytics_daily_aggregates
  for select
  to authenticated
  using ((select public.is_admin()));

-- ----------------------------------------------------------------------------
-- 6. Privilégios de tabela (defesa em profundidade; RLS continua obrigatória)
-- ----------------------------------------------------------------------------
revoke all on public.projects, public.project_images from anon;
grant select on public.projects, public.project_images to anon;

revoke all on public.projects, public.project_images from authenticated;
grant select, insert, update, delete
  on public.projects, public.project_images
  to authenticated;

revoke all on public.analytics_sessions, public.analytics_daily_aggregates
  from anon, authenticated;
grant select on public.analytics_sessions, public.analytics_daily_aggregates
  to authenticated;

-- ----------------------------------------------------------------------------
-- 7. RPCs do dashboard — exigem admin explicitamente
-- ----------------------------------------------------------------------------
create or replace function public.analytics_summary(p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cutoff_day date := (current_date - 180);
  v jsonb;
begin
  perform public.assert_admin();

  with
    agg_part as (
      select
        coalesce(sum(a.sessions), 0)                                as sessions,
        coalesce(sum(a.pageviews), 0)                               as pageviews,
        coalesce(sum(a.unique_sessions), 0)                         as unique_sessions,
        coalesce(sum(a.sessions * a.avg_duration_seconds), 0)::bigint as total_duration
      from public.analytics_daily_aggregates a
      where a.day >= (p_from at time zone 'America/Sao_Paulo')::date
        and a.day <  (p_to   at time zone 'America/Sao_Paulo')::date
        and a.day <  cutoff_day
    ),
    raw_part as (
      select
        count(*)                                      as sessions,
        coalesce(sum(s.pageviews), 0)                 as pageviews,
        count(distinct s.session_id)                  as unique_sessions,
        coalesce(sum(s.duration_seconds), 0)          as total_duration
      from public.analytics_sessions s
      where s.started_at >= p_from and s.started_at < p_to
        and (s.started_at at time zone 'America/Sao_Paulo')::date >= cutoff_day
    )
  select jsonb_build_object(
    'sessions',          a.sessions + r.sessions,
    'pageviews',         a.pageviews + r.pageviews,
    'unique_sessions',   a.unique_sessions + r.unique_sessions,
    'avg_duration',      case when (a.sessions + r.sessions) > 0
                              then round((a.total_duration + r.total_duration)::numeric
                                         / (a.sessions + r.sessions))
                              else 0 end,
    'pages_per_session', case when (a.sessions + r.sessions) > 0
                              then round((a.pageviews + r.pageviews)::numeric
                                         / (a.sessions + r.sessions), 2)
                              else 0 end
  )
  into v
  from agg_part a
  cross join raw_part r;

  return v;
end;
$$;

create or replace function public.analytics_series(
  p_from timestamptz, p_to timestamptz
) returns table (day date, sessions bigint, pageviews bigint, avg_duration numeric)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();

  return query
  with cutoff as (
    select (current_date - 180) as d
  ),
  agg_part as (
    select
      a.day,
      a.sessions::bigint                  as sessions,
      a.pageviews::bigint                 as pageviews,
      a.avg_duration_seconds::numeric     as avg_duration
    from public.analytics_daily_aggregates a
    where a.day >= (p_from at time zone 'America/Sao_Paulo')::date
      and a.day <  (p_to   at time zone 'America/Sao_Paulo')::date
      and a.day <  (select d from cutoff)
  ),
  raw_part as (
    select
      (s.started_at at time zone 'America/Sao_Paulo')::date as day,
      count(*)                                             as sessions,
      coalesce(sum(s.pageviews), 0)                        as pageviews,
      coalesce(round(avg(s.duration_seconds)), 0)::numeric as avg_duration
    from public.analytics_sessions s
    where s.started_at >= p_from and s.started_at < p_to
      and (s.started_at at time zone 'America/Sao_Paulo')::date >= (select d from cutoff)
    group by 1
  )
  select day, sessions, pageviews, avg_duration
  from agg_part
  union all
  select day, sessions, pageviews, avg_duration
  from raw_part
  order by 1;
end;
$$;

create or replace function public.analytics_top_paths(
  p_from timestamptz, p_to timestamptz, p_limit integer default 10
)
returns table (path text, views bigint)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();

  return query
  with exploded as (
    select jsonb_array_elements(s.paths) as p
    from public.analytics_sessions s
    where s.started_at >= p_from and s.started_at < p_to
  )
  select p->>'p' as path, count(*) as views
  from exploded
  where p->>'p' is not null
    and p->>'p' <> '/'
  group by 1
  order by views desc
  limit p_limit;
end;
$$;

create or replace function public.analytics_top_projects(
  p_from timestamptz, p_to timestamptz, p_limit integer default 10
)
returns table (path text, views bigint)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();

  return query
  with exploded as (
    select jsonb_array_elements(s.paths) as p
    from public.analytics_sessions s
    where s.started_at >= p_from and s.started_at < p_to
  )
  select p->>'p' as path, count(*) as views
  from exploded
  where p->>'p' ~ '^/projetos/[^/]+/?$'
  group by 1
  order by views desc
  limit p_limit;
end;
$$;

create or replace function public.analytics_conversions(
  p_from timestamptz, p_to timestamptz
)
returns table (type text, count bigint)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();

  return query
  with ev as (
    select jsonb_array_elements(s.events) as e
    from public.analytics_sessions s
    where s.started_at >= p_from and s.started_at < p_to
  )
  select e->>'type' as type, count(*) as count
  from ev
  group by 1
  order by count desc;
end;
$$;

create or replace function public.analytics_by_device(p_from timestamptz, p_to timestamptz)
returns table (name text, count bigint)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();

  return query
  select coalesce(s.device_type, 'desktop') as name, count(*) as count
  from public.analytics_sessions s
  where s.started_at >= p_from and s.started_at < p_to
  group by 1 order by count desc;
end;
$$;

create or replace function public.analytics_by_browser(p_from timestamptz, p_to timestamptz)
returns table (name text, count bigint)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();

  return query
  select coalesce(s.browser, 'other') as name, count(*) as count
  from public.analytics_sessions s
  where s.started_at >= p_from and s.started_at < p_to
  group by 1 order by count desc;
end;
$$;

create or replace function public.analytics_by_os(p_from timestamptz, p_to timestamptz)
returns table (name text, count bigint)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();

  return query
  select coalesce(s.os, 'other') as name, count(*) as count
  from public.analytics_sessions s
  where s.started_at >= p_from and s.started_at < p_to
  group by 1 order by count desc;
end;
$$;

create or replace function public.analytics_by_country(p_from timestamptz, p_to timestamptz)
returns table (name text, count bigint)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();

  return query
  select coalesce(nullif(s.country, ''), 'XX') as name, count(*) as count
  from public.analytics_sessions s
  where s.started_at >= p_from and s.started_at < p_to
  group by 1 order by count desc;
end;
$$;

create or replace function public.analytics_by_referrer(p_from timestamptz, p_to timestamptz)
returns table (name text, count bigint)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_admin();

  return query
  select coalesce(s.referrer_category, 'direct') as name, count(*) as count
  from public.analytics_sessions s
  where s.started_at >= p_from and s.started_at < p_to
  group by 1 order by count desc;
end;
$$;

-- Grants explícitos: somente authenticated pode executar as RPCs do dashboard;
-- a função ainda valida is_admin() antes de retornar qualquer dado.
revoke all on function public.analytics_summary(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.analytics_series(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.analytics_top_paths(timestamptz, timestamptz, integer) from public, anon, authenticated;
revoke all on function public.analytics_top_projects(timestamptz, timestamptz, integer) from public, anon, authenticated;
revoke all on function public.analytics_conversions(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.analytics_by_device(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.analytics_by_browser(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.analytics_by_os(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.analytics_by_country(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.analytics_by_referrer(timestamptz, timestamptz) from public, anon, authenticated;

grant execute on function public.analytics_summary(timestamptz, timestamptz) to authenticated;
grant execute on function public.analytics_series(timestamptz, timestamptz) to authenticated;
grant execute on function public.analytics_top_paths(timestamptz, timestamptz, integer) to authenticated;
grant execute on function public.analytics_top_projects(timestamptz, timestamptz, integer) to authenticated;
grant execute on function public.analytics_conversions(timestamptz, timestamptz) to authenticated;
grant execute on function public.analytics_by_device(timestamptz, timestamptz) to authenticated;
grant execute on function public.analytics_by_browser(timestamptz, timestamptz) to authenticated;
grant execute on function public.analytics_by_os(timestamptz, timestamptz) to authenticated;
grant execute on function public.analytics_by_country(timestamptz, timestamptz) to authenticated;
grant execute on function public.analytics_by_referrer(timestamptz, timestamptz) to authenticated;

-- ----------------------------------------------------------------------------
-- 8. Escrita de analytics — exclusiva do service_role (cron/Worker)
-- ----------------------------------------------------------------------------
create or replace function public.analytics_upsert_session(p_row jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Acesso restrito ao serviço de analytics.'
      using errcode = '42501';
  end if;

  insert into public.analytics_sessions (
    session_id, started_at, ended_at, duration_seconds, pageviews,
    landing_path, exit_path, paths, referrer_category, referrer_domain,
    device_type, browser, os, country, region, city, events
  )
  values (
    (p_row->>'session_id')::uuid,
    (p_row->>'started_at')::timestamptz,
    nullif(p_row->>'ended_at', '')::timestamptz,
    coalesce((p_row->>'duration_seconds')::int, 0),
    coalesce((p_row->>'pageviews')::int, 0),
    coalesce(p_row->>'landing_path', '/'),
    p_row->>'exit_path',
    coalesce(p_row->'paths', '[]'::jsonb),
    coalesce(p_row->>'referrer_category', 'direct'),
    p_row->>'referrer_domain',
    coalesce(p_row->>'device_type', 'desktop'),
    p_row->>'browser',
    p_row->>'os',
    (p_row->>'country')::char(2),
    p_row->>'region',
    p_row->>'city',
    coalesce(p_row->'events', '[]'::jsonb)
  )
  on conflict (session_id) do update set
    started_at         = excluded.started_at,
    ended_at           = excluded.ended_at,
    duration_seconds   = excluded.duration_seconds,
    pageviews          = excluded.pageviews,
    landing_path       = excluded.landing_path,
    exit_path          = excluded.exit_path,
    paths              = excluded.paths,
    referrer_category  = excluded.referrer_category,
    referrer_domain    = excluded.referrer_domain,
    device_type        = excluded.device_type,
    browser            = excluded.browser,
    os                 = excluded.os,
    country            = excluded.country,
    region             = excluded.region,
    city               = excluded.city,
    events             = excluded.events
  where
    public.analytics_sessions.ended_at is null
    or public.analytics_sessions.ended_at < excluded.ended_at;
end;
$$;

create or replace function public.analytics_rollup(p_from date, p_to date)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Acesso restrito ao serviço de analytics.'
      using errcode = '42501';
  end if;

  insert into public.analytics_daily_aggregates
    (day, sessions, pageviews, unique_sessions, avg_duration_seconds,
     whatsapp_clicks, email_clicks, contact_submissions)
  select
    (s.started_at at time zone 'America/Sao_Paulo')::date as day,
    count(*)                                              as sessions,
    coalesce(sum(s.pageviews), 0)                         as pageviews,
    count(distinct s.session_id)                          as unique_sessions,
    coalesce(round(avg(s.duration_seconds)::numeric), 0)::integer as avg_duration_seconds,
    coalesce((select count(*) from jsonb_array_elements(s.events) e
              where e->>'type' = 'whatsapp'), 0)          as whatsapp_clicks,
    coalesce((select count(*) from jsonb_array_elements(s.events) e
              where e->>'type' = 'email'), 0)             as email_clicks,
    coalesce((select count(*) from jsonb_array_elements(s.events) e
              where e->>'type' = 'contact'), 0)           as contact_submissions
  from public.analytics_sessions s
  where (s.started_at at time zone 'America/Sao_Paulo')::date between p_from and p_to
  group by 1
  on conflict (day) do update set
    sessions              = excluded.sessions,
    pageviews             = excluded.pageviews,
    unique_sessions       = excluded.unique_sessions,
    avg_duration_seconds  = excluded.avg_duration_seconds,
    whatsapp_clicks       = excluded.whatsapp_clicks,
    email_clicks          = excluded.email_clicks,
    contact_submissions   = excluded.contact_submissions;
end;
$$;

revoke all on function public.analytics_upsert_session(jsonb)
  from public, anon, authenticated;
revoke all on function public.analytics_rollup(date, date)
  from public, anon, authenticated;

grant execute on function public.analytics_upsert_session(jsonb) to service_role;
grant execute on function public.analytics_rollup(date, date) to service_role;

commit;
