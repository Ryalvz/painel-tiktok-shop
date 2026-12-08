-- =============================================================
-- NOTIFICAÇÕES NO CELULAR (Fase 2) — só o painel do Ryan
-- Rode uma vez no SQL Editor do Supabase. Pode rodar de novo sem estragar nada.
-- Não mexe em push_inscricoes nem na função lembrete-push (as dos alunos).
-- =============================================================

-- 1. Aparelhos que recebem notificação, cada um preso à conta de quem ativou
create table if not exists public.push_aparelhos (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint    text not null unique check (char_length(endpoint) <= 600 and endpoint like 'https://%'),
  p256dh      text not null check (char_length(p256dh) <= 200),
  auth        text not null check (char_length(auth) <= 100),
  aparelho    text check (char_length(aparelho) <= 80),
  painel      text check (char_length(painel) <= 200),
  criado_em   timestamptz not null default now(),
  ultimo_lembrete date
);
create index if not exists push_aparelhos_user on public.push_aparelhos (user_id);
alter table public.push_aparelhos enable row level security;
drop policy if exists "so o dono" on public.push_aparelhos;
create policy "so o dono" on public.push_aparelhos for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.push_aparelhos from anon, authenticated;
grant select, delete on public.push_aparelhos to authenticated;   -- inscrever é só pela função (que confere quem está logado)

-- 2. O que já foi enviado (limite de 6 por dia e histórico); só o dono lê, só a função escreve
create table if not exists public.push_envios (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  enviado_em  timestamptz not null default now(),
  dia         date not null,
  tipo        text not null check (tipo in ('lembrete', 'urgente', 'teste')),
  assunto     text check (char_length(assunto) <= 200),
  aparelhos   smallint not null default 0
);
create index if not exists push_envios_user_dia on public.push_envios (user_id, dia);
alter table public.push_envios enable row level security;
drop policy if exists "so o dono le" on public.push_envios;
create policy "so o dono le" on public.push_envios for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.push_envios from anon, authenticated;
grant select on public.push_envios to authenticated;

-- 3. Quando o aviso foi para o celular (para nunca mandar o mesmo aviso duas vezes)
alter table public.notificacoes add column if not exists push_em timestamptz;
create index if not exists notificacoes_push on public.notificacoes (user_id, prioridade) where push_em is null and resolvida_em is null and arquivada_em is null;

-- 4. Preferências de notificação (cada um edita as suas pelo Perfil)
alter table public.perfis add column if not exists notif_prefs jsonb not null default '{}'::jsonb;

-- 5. De hora em hora (no minuto 2), a função confere o que mandar. O horário de silêncio de cada conta é respeitado lá dentro.
--    Chamar de novo não repete nada: cada aviso e cada lembrete só sai uma vez.
select cron.unschedule('notificacoes-push') where exists (select 1 from cron.job where jobname = 'notificacoes-push');
select cron.schedule('notificacoes-push', '2 * * * *', $$
  select net.http_post(
    url := 'https://heajflidlhgmzvhpjtuy.supabase.co/functions/v1/notificacoes/enviar',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 20000)
$$);
