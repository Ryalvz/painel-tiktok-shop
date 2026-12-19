-- =============================================================
-- Estoque de vídeos por arquivo (painel do Ryan).
-- Só do painel do Ryan. NÃO faz parte do banco.sql do modelo dos alunos.
-- Não mexe em pedidos, comissões, vendas, vídeos da agenda (tabela videos) nem amostras.
-- Pode rodar de novo: só cria o que falta e troca as funções. Para desfazer: desfazer-estoque-videos.sql.
--
-- Cria:
--   1. produto_apelidos : lista configurável "nome -> produto" (nome normalizado exato, sem palpite)
--   2. video_arquivos   : foto das pastas agendar/ e agendados/ do Mac (1 linha por arquivo)
--   3. estoque_sync     : última sincronização boa, última tentativa e último erro
--   4. estoque_tokens   : chave da sincronização do Mac (só o hash SHA-256)
--   5. sincronizar_estoque(token, arquivos, origem, confirmar_vazio, lido_em) : troca a foto inteira (tudo ou nada)
--   6. registrar_falha_estoque(token, erro, origem) : anota a falha sem tocar no estoque
--   7. gerar_token_estoque(email)  : cria/troca a chave do Mac (só no SQL Editor)
--   8. revogar_token_estoque(email): apaga a chave do Mac (só no SQL Editor)
-- =============================================================

create extension if not exists pgcrypto with schema extensions;

-- 1. APELIDOS ---------------------------------------------------
-- apelido = nome em minúsculas, sem acento, só letras/números e um espaço (igual ao normNome do painel e ao norm() do script).
-- produto_chave = produto_id do TikTok Shop, ou "proprio:<nome>" para produto que ainda não vendeu.
create table if not exists public.produto_apelidos (
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  apelido       text not null check (char_length(apelido) between 1 and 300 and apelido = lower(apelido)),
  produto_chave text not null check (char_length(produto_chave) between 1 and 80),
  nome          text check (char_length(nome) <= 160),
  criado_em     timestamptz not null default now(),
  primary key (user_id, apelido)
);
create index if not exists produto_apelidos_chave on public.produto_apelidos (user_id, produto_chave);

-- 2. ARQUIVOS ---------------------------------------------------
-- arquivo_id = nome do arquivo normalizado: o mesmo nas duas pastas (mover de agendar/ para agendados/ não cria outro).
-- A chave primária (user_id, arquivo_id) impede duplicidade.
create table if not exists public.video_arquivos (
  user_id         uuid not null references auth.users (id) on delete cascade,
  arquivo_id      text not null check (char_length(arquivo_id) between 1 and 300),
  arquivo         text not null check (char_length(arquivo) between 1 and 300),
  pasta           text not null check (pasta in ('agendar', 'agendados')),
  data_agendada   date,
  produto_arquivo text not null check (char_length(produto_arquivo) between 1 and 300),
  tamanho         bigint check (tamanho is null or tamanho >= 0),
  primary key (user_id, arquivo_id),
  constraint video_arquivos_data_ok check ((pasta = 'agendados') = (data_agendada is not null))
);

-- 3. SITUAÇÃO DA SINCRONIZAÇÃO ---------------------------------
create table if not exists public.estoque_sync (
  user_id          uuid primary key references auth.users (id) on delete cascade,
  ultima_ok        timestamptz,             -- quando a última foto foi aceita (é a que o painel mostra)
  lido_em          timestamptz,             -- quando o Mac leu as pastas dessa foto (foto mais velha que esta é recusada)
  total            int,
  prontos          int,
  agendados        int,
  duplicados       int,
  origem           text check (char_length(origem) <= 40),
  ultima_tentativa timestamptz,
  ultimo_erro      text check (char_length(ultimo_erro) <= 400)   -- null quando a última tentativa deu certo
);

-- POR PERFIL DO TIKTOK (19/12/2026): cada perfil tem as suas pastas no Mac. conta '' = perfil principal; as outras são os ids de perfis.contas.
-- O que já existia fica como perfil principal. A chave passa a incluir a conta (o mesmo nome de arquivo pode existir nos dois perfis).
alter table public.video_arquivos add column if not exists conta text not null default '' check (char_length(conta) <= 40);
alter table public.estoque_sync   add column if not exists conta text not null default '' check (char_length(conta) <= 40);
alter table public.video_arquivos drop constraint if exists video_arquivos_pkey;
alter table public.video_arquivos add constraint video_arquivos_pkey primary key (user_id, conta, arquivo_id);
alter table public.estoque_sync   drop constraint if exists estoque_sync_pkey;
alter table public.estoque_sync   add constraint estoque_sync_pkey primary key (user_id, conta);

-- 4. CHAVE DO MAC ----------------------------------------------
create table if not exists public.estoque_tokens (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  criado_em  timestamptz not null default now()
);

-- RLS e permissões ---------------------------------------------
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
-- estoque_tokens: nenhuma política = ninguém lê nem grava pela API (nem logado)

-- O Supabase dá acesso padrão a anon/authenticated em tabela nova: tira tudo e devolve só o necessário.
revoke all on public.produto_apelidos, public.video_arquivos, public.estoque_sync, public.estoque_tokens from public, anon, authenticated;
grant select, insert, update, delete on public.produto_apelidos to authenticated;
grant select on public.video_arquivos, public.estoque_sync to authenticated;

-- Valida a chave do Mac e devolve o dono (uso interno das funções; ninguém chama direto)
create or replace function public._dono_token_estoque(p_token text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.user_id from public.estoque_tokens t
   where p_token ~ '^[0-9a-f]{64}$'
     and t.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
$$;

-- 5. SINCRONIZAR ------------------------------------------------
-- Uma função = uma transação: se qualquer passo falhar (chave errada, lista inválida, campo inválido), tudo é desfeito
-- e a foto anterior continua. Duas sincronizações ao mesmo tempo esperam a vez (trava por usuário).
-- Foto lida antes da última aceita é ignorada (não volta o estoque para trás).
-- Lista vazia só apaga o estoque com p_confirmar_vazio = true (protege contra pasta que não abriu).
-- p_conta: troca só a foto daquele perfil; a dos outros não é tocada. Sem p_conta = perfil principal (o script antigo continua funcionando).
drop function if exists public.sincronizar_estoque(text, jsonb, text, boolean, timestamptz);
create or replace function public.sincronizar_estoque(p_token text, p_arquivos jsonb, p_origem text default 'mac',
  p_confirmar_vazio boolean default false, p_lido_em timestamptz default now(), p_conta text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid; v_recebidos int; v_antes int; v_total int; v_prontos int; v_agendados int; v_lido timestamptz;
begin
  v_uid := public._dono_token_estoque(p_token);
  if v_uid is null then raise exception 'chave de sincronização inválida' using errcode = '28000'; end if;
  if p_conta is null or (p_conta <> '' and not exists (select 1 from public.perfis p, pg_catalog.jsonb_array_elements(p.contas) c where p.user_id = v_uid and c->>'id' = p_conta)) then
    raise exception 'perfil do TikTok não existe no painel';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('estoque:' || v_uid::text, 0));

  if p_arquivos is null or pg_catalog.jsonb_typeof(p_arquivos) <> 'array' then raise exception 'lista de arquivos inválida'; end if;
  v_recebidos := pg_catalog.jsonb_array_length(p_arquivos);
  if v_recebidos > 3000 then raise exception 'lista grande demais (% arquivos)', v_recebidos; end if;
  if p_lido_em is null or p_lido_em > now() + interval '10 minutes' then raise exception 'data de leitura inválida'; end if;

  select s.lido_em into v_lido from public.estoque_sync s where s.user_id = v_uid and s.conta = p_conta;
  if v_lido is not null and p_lido_em < v_lido then
    return pg_catalog.jsonb_build_object('ok', false, 'motivo', 'foto mais antiga que a atual: ignorada');
  end if;

  select count(*) into v_antes from public.video_arquivos a where a.user_id = v_uid and a.conta = p_conta;
  if v_recebidos = 0 and v_antes > 0 and not coalesce(p_confirmar_vazio, false) then
    raise exception 'lista vazia sem confirmação: o estoque anterior (% arquivos) foi mantido', v_antes;
  end if;

  delete from public.video_arquivos a where a.user_id = v_uid and a.conta = p_conta;
  -- o mesmo arquivo nas duas pastas entra uma vez só: vale o de agendados/
  insert into public.video_arquivos (user_id, conta, arquivo_id, arquivo, pasta, data_agendada, produto_arquivo, tamanho)
  select distinct on (x.arquivo_id) v_uid, p_conta, x.arquivo_id, x.arquivo, x.pasta, x.data_agendada, x.produto_arquivo, x.tamanho
    from pg_catalog.jsonb_to_recordset(p_arquivos) as x(arquivo_id text, arquivo text, pasta text, data_agendada date, produto_arquivo text, tamanho bigint)
   order by x.arquivo_id, (x.pasta = 'agendados') desc, x.data_agendada desc nulls last;

  select count(*), count(*) filter (where a.pasta = 'agendar'), count(*) filter (where a.pasta = 'agendados')
    into v_total, v_prontos, v_agendados from public.video_arquivos a where a.user_id = v_uid and a.conta = p_conta;

  insert into public.estoque_sync as s (user_id, conta, ultima_ok, lido_em, total, prontos, agendados, duplicados, origem, ultima_tentativa, ultimo_erro)
  values (v_uid, p_conta, now(), p_lido_em, v_total, v_prontos, v_agendados, v_recebidos - v_total, left(coalesce(p_origem, 'mac'), 40), now(), null)
  on conflict (user_id, conta) do update set ultima_ok = excluded.ultima_ok, lido_em = excluded.lido_em, total = excluded.total, prontos = excluded.prontos,
    agendados = excluded.agendados, duplicados = excluded.duplicados, origem = excluded.origem, ultima_tentativa = excluded.ultima_tentativa, ultimo_erro = null;

  return pg_catalog.jsonb_build_object('ok', true, 'total', v_total, 'prontos', v_prontos, 'agendados', v_agendados, 'duplicados', v_recebidos - v_total);
end $$;

-- 6. FALHA ------------------------------------------------------
-- Anota a tentativa que deu errado. Não toca em video_arquivos: o estoque válido continua.
drop function if exists public.registrar_falha_estoque(text, text, text);
create or replace function public.registrar_falha_estoque(p_token text, p_erro text, p_origem text default 'mac', p_conta text default '')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare v_uid uuid;
begin
  v_uid := public._dono_token_estoque(p_token);
  if v_uid is null then raise exception 'chave de sincronização inválida' using errcode = '28000'; end if;
  if p_conta is null or (p_conta <> '' and not exists (select 1 from public.perfis p, pg_catalog.jsonb_array_elements(p.contas) c where p.user_id = v_uid and c->>'id' = p_conta)) then
    raise exception 'perfil do TikTok não existe no painel';
  end if;
  insert into public.estoque_sync as s (user_id, conta, origem, ultima_tentativa, ultimo_erro)
  values (v_uid, p_conta, left(coalesce(p_origem, 'mac'), 40), now(), left(coalesce(p_erro, 'erro sem descrição'), 400))
  on conflict (user_id, conta) do update set origem = excluded.origem, ultima_tentativa = excluded.ultima_tentativa, ultimo_erro = excluded.ultimo_erro;
end $$;

-- 7. GERAR A CHAVE DO MAC (só SQL Editor). Troca a anterior na hora (a velha para de funcionar). Mostra a chave uma vez.
create or replace function public.gerar_token_estoque(p_email text)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare v_uid uuid; v_token text;
begin
  select u.id into v_uid from auth.users u where lower(u.email) = lower(p_email);
  if v_uid is null then raise exception 'e-mail não encontrado'; end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');   -- 256 bits aleatórios
  insert into public.estoque_tokens (user_id, token_hash) values (v_uid, encode(extensions.digest(v_token, 'sha256'), 'hex'))
  on conflict (user_id) do update set token_hash = excluded.token_hash, criado_em = now();
  return v_token;
end $$;

-- 8. REVOGAR A CHAVE DO MAC (só SQL Editor). Depois disso o Mac não sincroniza mais; o estoque já gravado continua.
create or replace function public.revogar_token_estoque(p_email text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare v_n int;
begin
  delete from public.estoque_tokens t using auth.users u where t.user_id = u.id and lower(u.email) = lower(p_email);
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

-- Permissões das funções: o Supabase dá EXECUTE padrão a anon/authenticated em função nova: tira tudo.
revoke all on function public._dono_token_estoque(text) from public, anon, authenticated;
revoke all on function public.sincronizar_estoque(text, jsonb, text, boolean, timestamptz, text) from public, anon, authenticated;
revoke all on function public.registrar_falha_estoque(text, text, text, text) from public, anon, authenticated;
revoke all on function public.gerar_token_estoque(text) from public, anon, authenticated;
revoke all on function public.revogar_token_estoque(text) from public, anon, authenticated;
-- O Mac chama só estas duas, com a chave publishable (papel anon) + a chave da sincronização no corpo
grant execute on function public.sincronizar_estoque(text, jsonb, text, boolean, timestamptz, text) to anon;
grant execute on function public.registrar_falha_estoque(text, text, text, text) to anon;
