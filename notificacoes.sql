-- =============================================================
-- Avisos do painel (Fase 1): histórico, categorias e status de leitura.
-- Só do painel do Ryan. NÃO faz parte do banco.sql do modelo dos alunos.
-- Pode rodar de novo sem medo: não apaga nada.
-- =============================================================

create table if not exists public.notificacoes (
  id           bigint generated always as identity primary key,
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  chave        text not null check (char_length(chave) <= 200),          -- identidade do aviso: o mesmo aviso nunca é criado duas vezes
  categoria    text not null check (categoria in ('estoque', 'comissao', 'oportunidade', 'videos', 'falha', 'rotina')),
  prioridade   smallint not null default 1 check (prioridade between 0 and 2),   -- 0 baixa · 1 normal · 2 urgente
  titulo       text not null check (char_length(titulo) <= 200),
  texto        text not null default '' check (char_length(texto) <= 800),
  tela         text check (char_length(tela) <= 40),                      -- tela do painel que resolve o aviso
  dados        jsonb not null default '{}'::jsonb,
  criado_em    timestamptz not null default now(),
  lida_em      timestamptz,
  arquivada_em timestamptz,
  resolvida_em timestamptz,                                                -- a situação acabou (ex.: o produto ganhou vídeos)
  unique (user_id, chave)
);
create index if not exists notificacoes_user_data on public.notificacoes (user_id, criado_em desc);

alter table public.notificacoes enable row level security;
drop policy if exists "so o dono" on public.notificacoes;
create policy "so o dono" on public.notificacoes for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

grant select, insert, update, delete on public.notificacoes to authenticated;
