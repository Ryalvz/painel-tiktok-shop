-- =============================================================
-- BANCO DO MEU PAINEL TIKTOK SHOP (curso Shopflow)
-- Cole este arquivo inteiro no Supabase: SQL Editor > New query > Run.
-- Pode rodar de novo sem problema: não apaga nada.
-- Se aparecer "Potential issue detected", clique em "Run query": é só porque ele recria as regras de segurança.
--
-- Regra de ouro: cada usuário só enxerga e só mexe nas linhas dele.
-- Todas as tabelas têm user_id e a trava (RLS) "user_id = auth.uid()".
-- Ninguém deslogado lê nada.
-- =============================================================

-- 1. PERFIL: seu nome, seu @, suas metas e a aparência do painel
create table if not exists public.perfis (
  user_id        uuid primary key references auth.users (id) on delete cascade,
  email          text,
  nome           text check (char_length(nome) <= 120),
  whatsapp       text check (char_length(whatsapp) <= 20),
  tiktok         text check (char_length(tiktok) <= 60),
  aceite_avisos  boolean not null default false,
  meta_videos    integer not null default 15 check (meta_videos between 1 and 60),
  meta_comissao  numeric(12, 2),
  criado_em      timestamptz not null default now()
);
-- Meta do mês em vendas (GMV) e a aparência que o aluno escolheu
alter table public.perfis add column if not exists meta_gmv numeric(12, 2);
-- Aparência: 4 modelos (minimal, editorial, glass, neon) e 8 paletas, mais uma cor principal opcional (#rrggbb).
-- Os nomes antigos continuam aceitos: o painel converte sozinho para a direção nova.
alter table public.perfis add column if not exists estilo text not null default 'editorial';
alter table public.perfis add column if not exists cor text not null default 'cafe';
alter table public.perfis drop constraint if exists perfis_estilo_check;
alter table public.perfis add constraint perfis_estilo_check check (estilo in ('minimal', 'editorial', 'glass', 'neon', 'light', 'dark', 'bold', 'clean', 'colorful', 'classico', 'grafico')) not valid;
alter table public.perfis alter column estilo set default 'minimal';
-- Menu lateral recolhido ou aberto (a escolha de cada usuário)
alter table public.perfis add column if not exists menu_recolhido boolean not null default false;
alter table public.perfis drop constraint if exists perfis_cor_check;
alter table public.perfis add constraint perfis_cor_check check (cor in ('cafe', 'oliva', 'grafite', 'rosa', 'azul', 'lavanda', 'terracota', 'energia')) not valid;
alter table public.perfis add column if not exists cor_custom text check (cor_custom ~ '^#[0-9a-fA-F]{6}$');
-- Como você quer ser chamado e os primeiros passos marcados (modo Começando)
alter table public.perfis add column if not exists apelido text check (char_length(apelido) <= 40);
alter table public.perfis add column if not exists passos jsonb not null default '{}'::jsonb;
-- A sua chave da Supadata (transcrição da aba Criar). Só você lê: a trava do perfil vale para ela também.
alter table public.perfis add column if not exists supadata_key text check (char_length(supadata_key) <= 200);
alter table public.perfis enable row level security;
drop policy if exists "aluno le o proprio perfil" on public.perfis;
create policy "aluno le o proprio perfil" on public.perfis
  for select to authenticated using (user_id = auth.uid());
drop policy if exists "aluno edita o proprio perfil" on public.perfis;
create policy "aluno edita o proprio perfil" on public.perfis
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "aluno cria o proprio perfil" on public.perfis;
create policy "aluno cria o proprio perfil" on public.perfis
  for insert to authenticated with check (user_id = auth.uid());

-- O perfil nasce sozinho quando a pessoa cria a conta, com os dados do cadastro
create or replace function public.novo_aluno() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.perfis (user_id, email, nome, whatsapp, tiktok, aceite_avisos)
  values (
    new.id, new.email,
    left(new.raw_user_meta_data ->> 'nome', 120),
    left(regexp_replace(coalesce(new.raw_user_meta_data ->> 'whatsapp', ''), '\D', '', 'g'), 20),
    left(new.raw_user_meta_data ->> 'tiktok', 60),
    coalesce((new.raw_user_meta_data ->> 'aceite')::boolean, false)
  )
  on conflict (user_id) do nothing;
  return new;
end $$;
drop trigger if exists ao_criar_aluno on auth.users;
create trigger ao_criar_aluno after insert on auth.users
  for each row execute function public.novo_aluno();

-- 2. PEDIDOS: o arquivo "Pedidos de afiliados" exportado do TikTok Shop
create table if not exists public.pedidos (
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  pedido_id      text not null check (char_length(pedido_id) <= 40),
  sku_id         text not null default '' check (char_length(sku_id) <= 40),
  produto_id     text check (char_length(produto_id) <= 40),
  produto        text check (char_length(produto) <= 400),
  loja           text check (char_length(loja) <= 200),
  itens          integer not null default 0,
  reembolsados   integer not null default 0,
  status         text check (char_length(status) <= 40),
  tipo_conteudo  text check (char_length(tipo_conteudo) <= 40),
  conteudo_id    text check (char_length(conteudo_id) <= 40),
  gmv            numeric(12, 2) not null default 0,
  comissao_est   numeric(12, 2) not null default 0,
  comissao_real  numeric(12, 2),
  data           timestamp not null,
  liquidado_em   timestamp,
  atualizado_em  timestamptz not null default now(),
  primary key (user_id, pedido_id, sku_id)
);
create index if not exists pedidos_user_data on public.pedidos (user_id, data);

-- 3. PRODUTOS: categoria e apelido que o aluno escolhe pra cada anúncio
create table if not exists public.produtos (
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  produto_id  text not null check (char_length(produto_id) <= 40),
  apelido     text check (char_length(apelido) <= 120),
  categoria   text check (categoria in ('tech', 'casa', 'beleza', 'moda', 'fitness', 'infantil', 'outros')),
  primary key (user_id, produto_id)
);

-- Categorias novas (10 + Outros) com subcategoria, e produto esgotado (sai das sugestões até vender de novo).
-- Os nomes antigos de categoria continuam aceitos: o painel converte sozinho.
alter table public.produtos drop constraint if exists produtos_categoria_check;
alter table public.produtos add constraint produtos_categoria_check check (categoria in ('moda', 'beleza', 'casa', 'eletronicos', 'auto', 'pets', 'bebe', 'saude', 'alimentos', 'joias', 'outros', 'tech', 'fitness', 'infantil')) not valid;
alter table public.produtos add column if not exists subcategoria text check (char_length(subcategoria) <= 60);
alter table public.produtos add column if not exists esgotado_em date;

-- 4. IMPORTAÇÕES: um registro por arquivo enviado
create table if not exists public.importacoes (
  id            bigint generated always as identity primary key,
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  arquivo       text check (char_length(arquivo) <= 200),
  periodo_ini   timestamp,
  periodo_fim   timestamp,
  linhas        integer not null default 0,
  novas         integer not null default 0,
  atualizadas   integer not null default 0,
  importado_em  timestamptz not null default now()
);
create index if not exists importacoes_user on public.importacoes (user_id, importado_em desc);

-- 5. VÍDEOS: o plano de cada dia
create table if not exists public.videos (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  data       date not null,
  hora       time,
  produto    text not null check (char_length(produto) between 1 and 300),
  bloco      text check (bloco in ('principal', 'com_vendas', 'teste')),
  status     text not null default 'rascunho' check (status in ('rascunho', 'editado', 'agendado', 'postado')),
  criado_em  timestamptz not null default now()
);
create index if not exists videos_user_data on public.videos (user_id, data);
-- 'editado' = o Claude editou e o vídeo ainda não foi agendado (o painel conta o estoque de vídeos por produto)
alter table public.videos drop constraint if exists videos_status_check;
alter table public.videos add constraint videos_status_check check (status in ('rascunho', 'editado', 'agendado', 'postado')) not valid;

-- 6. AMOSTRAS: produtos recebidos pra testar
create table if not exists public.amostras (
  id            bigint generated always as identity primary key,
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  produto       text not null check (char_length(produto) between 1 and 300),
  recebida_em   date,
  prazo_postar  date,
  custo         numeric(12, 2) not null default 0,
  decisao       text not null default 'testando' check (decisao in ('testando', 'escalar', 'monitorar', 'pausar')),
  obs           text check (char_length(obs) <= 500),
  criado_em     timestamptz not null default now()
);
-- Quantos vídeos postar da amostra antes de decidir (bateu e não vendeu: o painel avisa pra parar)
alter table public.amostras add column if not exists meta_videos integer check (meta_videos between 1 and 100);
-- Esgotou antes de postar: a data em que esgotou (o prazo fica parado). Vazio = disponível.
alter table public.amostras add column if not exists esgotada_em date;

-- 7. REFERÊNCIAS: vídeos que deram certo, para modelar a copy (aba Criar)
create table if not exists public.referencias (
  id         text primary key check (char_length(id) <= 40),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  link       text check (char_length(link) <= 400),
  autor      text check (char_length(autor) <= 120),
  texto      text check (char_length(texto) <= 6000),
  copy       text check (char_length(copy) <= 20000),
  criado_em  timestamptz not null default now()
);
create index if not exists referencias_user on public.referencias (user_id, criado_em desc);

-- 8. REFERÊNCIAS EM PASTAS: uma pasta por produto ou tema, com vídeos, ideias, anotações e roteiro (aba Referências)
create table if not exists public.ref_pastas (
  id         text primary key check (char_length(id) <= 40),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  nome       text not null check (char_length(nome) between 1 and 200),
  tipo       text not null default 'produto' check (tipo in ('produto', 'tema')),
  situacao   text not null default 'pesquisando' check (situacao in ('pesquisando', 'gravar', 'gravado', 'pausado')),
  link_shop  text check (char_length(link_shop) <= 400),
  comissao   numeric(5, 2) check (comissao between 0 and 100),
  videos     jsonb not null default '[]'::jsonb,
  ideias     jsonb not null default '[]'::jsonb,
  notas      text not null default '' check (char_length(notas) <= 10000),
  roteiro    text not null default '' check (char_length(roteiro) <= 20000),
  criado_em  timestamptz not null default now()
);
create index if not exists ref_pastas_user on public.ref_pastas (user_id, criado_em desc);

-- Segurança igual em todas: o aluno só vê e mexe no que é dele
do $$
declare t text;
begin
  foreach t in array array['pedidos', 'produtos', 'importacoes', 'videos', 'amostras', 'referencias', 'ref_pastas'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "so o dono" on public.%I', t);
    execute format('create policy "so o dono" on public.%I for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
  end loop;
end $$;

-- Libera as tabelas para o painel logado (vale mesmo se "Grant API access to new tables" ficou desmarcado).
-- Quem garante que cada um só vê o que é seu são as travas (RLS) acima.
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.perfis, public.pedidos, public.produtos, public.importacoes, public.videos, public.amostras, public.referencias, public.ref_pastas to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke all on public.perfis, public.pedidos, public.produtos, public.importacoes, public.videos, public.amostras, public.referencias, public.ref_pastas from anon;

-- Se você criou o seu usuário ANTES de rodar este arquivo, o perfil nasce aqui
insert into public.perfis (user_id, email)
select id, email from auth.users
on conflict (user_id) do nothing;

-- Mais de um perfil do TikTok no mesmo painel. '' = perfil principal; os outros ficam listados em perfis.contas.
alter table public.perfis add column if not exists contas jsonb not null default '[]'::jsonb;
alter table public.pedidos add column if not exists conta text not null default '' check (char_length(conta) <= 40);
alter table public.videos add column if not exists conta text not null default '' check (char_length(conta) <= 40);
alter table public.amostras add column if not exists conta text not null default '' check (char_length(conta) <= 40);
alter table public.importacoes add column if not exists conta text not null default '' check (char_length(conta) <= 40);
create index if not exists pedidos_user_conta on public.pedidos (user_id, conta);

-- Divisão do dia (Meu perfil): % de principais, com vendas e testes. Padrão 40-40-20.
alter table public.perfis add column if not exists divisao text not null default '40-40-20' check (divisao ~ '^[0-9]{1,3}-[0-9]{1,3}-[0-9]{1,3}$');

-- Vídeos do mesmo produto por dia (Meu perfil). 0 = sem limite, 1 = não repetir produto.
alter table public.perfis add column if not exists max_produto smallint not null default 0 check (max_produto between 0 and 5);

-- Aba Criar: para qual produto a copy foi modelada e quando foi gravada. Hoje: estratégias salvas.
alter table public.referencias add column if not exists produto text check (char_length(produto) <= 300);
alter table public.referencias add column if not exists gravado_em timestamptz;
alter table public.perfis add column if not exists estrategias jsonb not null default '[]'::jsonb;

-- Avisa o Supabase que as colunas mudaram (sem isso o painel pode dizer "column ... schema cache")
notify pgrst, 'reload schema';
