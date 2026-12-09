-- =============================================================
-- Estoque de vídeos por arquivo (painel do Ryan).
-- Só do painel do Ryan. NÃO faz parte do banco.sql do modelo dos alunos.
-- Não mexe em pedidos, comissões, vendas, vídeos da agenda nem amostras.
-- Pode rodar de novo sem medo: só cria o que falta e troca as funções.
--
-- O que este arquivo cria:
--   1. produto_apelidos : lista configurável "nome -> produto" (nome normalizado exato, sem palpite)
--   2. video_arquivos   : foto das pastas agendar/ e agendados/ do Mac (1 linha por arquivo)
--   3. estoque_sync     : quando foi a última sincronização boa e a última falha
--   4. estoque_tokens   : chave da sincronização do Mac (só o hash fica guardado)
--   5. sincronizar_estoque()       : troca a foto inteira de uma vez (tudo ou nada)
--   6. registrar_falha_estoque()   : anota a falha sem tocar no estoque
--   7. gerar_token_estoque(email)  : cria a chave do Mac (rodar 1 vez no SQL Editor)
-- =============================================================

create extension if not exists pgcrypto with schema extensions;

-- 1. APELIDOS: cada nome (do arquivo ou da agenda) aponta para um produto.
--    apelido = nome em minúsculas, sem acento, só letras/números e espaço (igual ao normNome do painel).
--    produto_chave = produto_id do TikTok Shop, ou "proprio:<nome>" para produto que ainda não vendeu.
create table if not exists public.produto_apelidos (
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  apelido       text not null check (char_length(apelido) between 1 and 300),
  produto_chave text not null check (char_length(produto_chave) between 1 and 80),
  nome          text check (char_length(nome) <= 160),          -- nome que o painel mostra
  criado_em     timestamptz not null default now(),
  primary key (user_id, apelido)
);
create index if not exists produto_apelidos_chave on public.produto_apelidos (user_id, produto_chave);

-- 2. ARQUIVOS: foto das pastas. arquivo_id = nome do arquivo normalizado (o mesmo nas duas pastas:
--    mover de agendar/ para agendados/ não cria outro). A chave primária impede duplicidade.
create table if not exists public.video_arquivos (
  user_id         uuid not null references auth.users (id) on delete cascade,
  arquivo_id      text not null check (char_length(arquivo_id) between 1 and 300),
  arquivo         text not null check (char_length(arquivo) between 1 and 300),
  pasta           text not null check (pasta in ('agendar', 'agendados')),
  data_agendada   date,                                          -- só em agendados/ (nome da subpasta)
  produto_arquivo text not null check (char_length(produto_arquivo) between 1 and 300),
  tamanho         bigint,
  primary key (user_id, arquivo_id),
  check ((pasta = 'agendados') = (data_agendada is not null))
);

-- 3. SITUAÇÃO DA SINCRONIZAÇÃO
create table if not exists public.estoque_sync (
  user_id          uuid primary key references auth.users (id) on delete cascade,
  ultima_ok        timestamptz,             -- última foto aceita (é a que o painel mostra)
  total            int,
  prontos          int,
  agendados        int,
  duplicados       int,
  origem           text check (char_length(origem) <= 40),
  ultima_tentativa timestamptz,
  ultimo_erro      text check (char_length(ultimo_erro) <= 400)   -- vazio quando a última tentativa deu certo
);

-- 4. CHAVE DO MAC: só o hash SHA-256. Ninguém lê esta tabela pela API.
create table if not exists public.estoque_tokens (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  token_hash text not null unique,
  criado_em  timestamptz not null default now()
);

-- Segurança: o dono lê o que é dele; só o dono edita os apelidos.
-- Arquivos e situação só mudam pelas funções abaixo.
alter table public.produto_apelidos enable row level security;
alter table public.video_arquivos   enable row level security;
alter table public.estoque_sync     enable row level security;
alter table public.estoque_tokens   enable row level security;

drop policy if exists "so o dono" on public.produto_apelidos;
create policy "so o dono" on public.produto_apelidos for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "dono le" on public.video_arquivos;
create policy "dono le" on public.video_arquivos for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "dono le" on public.estoque_sync;
create policy "dono le" on public.estoque_sync for select to authenticated using (user_id = (select auth.uid()));
-- estoque_tokens: sem política nenhuma = ninguém lê nem grava pela API

revoke all on public.produto_apelidos, public.video_arquivos, public.estoque_sync, public.estoque_tokens from anon, authenticated;
grant select, insert, update, delete on public.produto_apelidos to authenticated;
grant select on public.video_arquivos, public.estoque_sync to authenticated;

-- 5. SINCRONIZAR: troca a foto inteira numa transação só.
--    Qualquer erro (chave errada, lista inválida, arquivo repetido...) desfaz tudo e a foto anterior continua.
--    Lista vazia só apaga o estoque se p_confirmar_vazio = true (protege contra pasta que não abriu).
create or replace function public.sincronizar_estoque(p_token text, p_arquivos jsonb, p_origem text default 'mac', p_confirmar_vazio boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid uuid; v_recebidos int; v_antes int; v_total int; v_prontos int; v_agendados int;
begin
  select user_id into v_uid from public.estoque_tokens
   where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex');
  if v_uid is null then raise exception 'chave de sincronização inválida' using errcode = '28000'; end if;
  if p_arquivos is null or jsonb_typeof(p_arquivos) <> 'array' then raise exception 'lista de arquivos inválida'; end if;
  v_recebidos := jsonb_array_length(p_arquivos);
  if v_recebidos > 3000 then raise exception 'lista grande demais (% arquivos)', v_recebidos; end if;
  select count(*) into v_antes from public.video_arquivos where user_id = v_uid;
  if v_recebidos = 0 and v_antes > 0 and not coalesce(p_confirmar_vazio, false) then
    raise exception 'lista vazia sem confirmação: o estoque anterior (% arquivos) foi mantido', v_antes;
  end if;

  delete from public.video_arquivos where user_id = v_uid;
  -- o mesmo arquivo nas duas pastas entra uma vez só: vale o de agendados/
  insert into public.video_arquivos (user_id, arquivo_id, arquivo, pasta, data_agendada, produto_arquivo, tamanho)
  select distinct on (x.arquivo_id) v_uid, x.arquivo_id, x.arquivo, x.pasta, x.data_agendada, x.produto_arquivo, x.tamanho
    from jsonb_to_recordset(p_arquivos) as x(arquivo_id text, arquivo text, pasta text, data_agendada date, produto_arquivo text, tamanho bigint)
   order by x.arquivo_id, (x.pasta = 'agendados') desc, x.data_agendada desc nulls last;

  select count(*), count(*) filter (where pasta = 'agendar'), count(*) filter (where pasta = 'agendados')
    into v_total, v_prontos, v_agendados from public.video_arquivos where user_id = v_uid;

  insert into public.estoque_sync as s (user_id, ultima_ok, total, prontos, agendados, duplicados, origem, ultima_tentativa, ultimo_erro)
  values (v_uid, now(), v_total, v_prontos, v_agendados, v_recebidos - v_total, left(coalesce(p_origem, 'mac'), 40), now(), null)
  on conflict (user_id) do update set ultima_ok = excluded.ultima_ok, total = excluded.total, prontos = excluded.prontos, agendados = excluded.agendados,
    duplicados = excluded.duplicados, origem = excluded.origem, ultima_tentativa = excluded.ultima_tentativa, ultimo_erro = null;

  return jsonb_build_object('ok', true, 'total', v_total, 'prontos', v_prontos, 'agendados', v_agendados, 'duplicados', v_recebidos - v_total);
end $$;

-- 6. FALHA: anota a tentativa que deu errado. Não toca em video_arquivos (o estoque válido continua).
create or replace function public.registrar_falha_estoque(p_token text, p_erro text, p_origem text default 'mac')
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare v_uid uuid;
begin
  select user_id into v_uid from public.estoque_tokens
   where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex');
  if v_uid is null then raise exception 'chave de sincronização inválida' using errcode = '28000'; end if;
  insert into public.estoque_sync as s (user_id, origem, ultima_tentativa, ultimo_erro)
  values (v_uid, left(coalesce(p_origem, 'mac'), 40), now(), left(coalesce(p_erro, 'erro sem descrição'), 400))
  on conflict (user_id) do update set origem = excluded.origem, ultima_tentativa = excluded.ultima_tentativa, ultimo_erro = excluded.ultimo_erro;
end $$;

-- 7. GERAR A CHAVE DO MAC (rodar só no SQL Editor; troca a chave anterior). Mostra a chave uma vez só.
create or replace function public.gerar_token_estoque(p_email text)
returns text
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare v_uid uuid; v_token text;
begin
  select id into v_uid from auth.users where lower(email) = lower(p_email);
  if v_uid is null then raise exception 'e-mail não encontrado'; end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.estoque_tokens (user_id, token_hash) values (v_uid, encode(extensions.digest(v_token, 'sha256'), 'hex'))
  on conflict (user_id) do update set token_hash = excluded.token_hash, criado_em = now();
  return v_token;
end $$;

revoke all on function public.sincronizar_estoque(text, jsonb, text, boolean) from public, anon, authenticated;
revoke all on function public.registrar_falha_estoque(text, text, text) from public, anon, authenticated;
revoke all on function public.gerar_token_estoque(text) from public, anon, authenticated;
-- o Mac chama com a chave publishable (anon) + a chave da sincronização
grant execute on function public.sincronizar_estoque(text, jsonb, text, boolean) to anon, authenticated;
grant execute on function public.registrar_falha_estoque(text, text, text) to anon, authenticated;
-- gerar_token_estoque: sem grant = só o SQL Editor (dono do banco) roda
