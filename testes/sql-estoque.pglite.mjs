// Teste dos SQLs do estoque num Postgres local (PGlite), imitando o Supabase. Nada vai para o Supabase.
// Como rodar: numa pasta à parte, "npm install @electric-sql/pglite" e depois
// node sql-estoque.pglite.mjs estoque-videos.sql desfazer-estoque-videos.sql apelidos-iniciais.sql
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import fs from "fs";
const [SQL, UNDO, APEL] = process.argv.slice(2).map((f) => fs.readFileSync(f, "utf8"));
const db = new PGlite({ extensions: { pgcrypto } });
let ok = 0, falhas = 0;
const t = async (nome, f) => { try { await f(); ok++; console.log("ok   -", nome); } catch (e) { falhas++; console.log("FALHA-", nome, "->", e.message); } };
const erro = async (sql, params, trecho) => { try { await db.query(sql, params); } catch (e) { if (trecho && !e.message.includes(trecho)) throw new Error("erro diferente: " + e.message); return e.message; } throw new Error("deveria ter dado erro"); };
const um = async (sql, p) => (await db.query(sql, p)).rows[0];
const igual = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: esperado ${JSON.stringify(b)}, veio ${JSON.stringify(a)}`); };
const comoAnon = async (f) => { await db.exec("set role anon"); try { return await f(); } finally { await db.exec("reset role"); } };
const comoUsuario = async (uid, f) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${uid}',false)`); try { return await f(); } finally { await db.exec("reset role; select set_config('request.jwt.claim.sub','',false)"); } };
const A = "11111111-1111-1111-1111-111111111111", B = "22222222-2222-2222-2222-222222222222";

// Ambiente parecido com o Supabase: schemas auth/extensions, auth.users, auth.uid(), papéis anon/authenticated e o acesso padrão que o Supabase dá
await db.exec(`
create schema auth; create schema extensions;
create table auth.users (id uuid primary key, email text);
insert into auth.users values ('${A}', 'ryan@teste.local'), ('${B}', 'outra@teste.local');
create table public.perfis (user_id uuid primary key, contas jsonb not null default '[]');
insert into public.perfis values ('${A}', '[{"id":"c2","nome":"@extra"}]'), ('${B}', '[]');
create role anon nologin; create role authenticated nologin;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema public, auth, extensions to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
`);
const APELT = APEL.replace("SEU_EMAIL_DE_LOGIN_DO_PAINEL", "ryan@teste.local");
const arq = (nome, pasta, dia) => ({ arquivo_id: nome.toLowerCase(), arquivo: nome, pasta, data_agendada: dia || null, produto_arquivo: nome.replace(/ \d+\.mp4$/, ""), tamanho: 10 });
const lista = [arq("Vedo 80W teste 18.mp4", "agendar"), arq("Caneta Bettdow 6.mp4", "agendar"), arq("Fone X55 4.mp4", "agendados", "2026-12-09")];
const sync = (tok, arr, extra = "") => db.query(`select public.sincronizar_estoque($1, $2::jsonb, 'teste'${extra}) as r`, [tok, JSON.stringify(arr)]);
const contar = async (uid = A) => +(await um("select count(*) n from public.video_arquivos where user_id = $1", [uid])).n;
let TOK, TOKB;

await t("estoque-videos.sql roda sem erro", () => db.exec(SQL));
await t("estoque-videos.sql roda de novo sem erro (pode repetir)", () => db.exec(SQL));
await t("apelidos-iniciais.sql: 34 apelidos", async () => { await db.exec(APELT); igual(+(await um("select count(*) n from public.produto_apelidos")).n, 34, "apelidos"); });
await t("apelidos-iniciais.sql de novo não duplica", async () => { await db.exec(APELT); igual(+(await um("select count(*) n from public.produto_apelidos")).n, 34, "apelidos"); });

// ---- CHAVE DO MAC ----
await t("gerar chave: 64 hex e o banco guarda só o hash", async () => {
  TOK = (await um("select public.gerar_token_estoque('ryan@teste.local') t")).t; TOKB = (await um("select public.gerar_token_estoque('outra@teste.local') t")).t;
  if (!/^[0-9a-f]{64}$/.test(TOK)) throw new Error("formato");
  const r = await um("select token_hash = encode(extensions.digest($1::text,'sha256'),'hex') bate, token_hash = $1 igual from public.estoque_tokens where user_id = $2", [TOK, A]);
  igual(r, { bate: true, igual: false }, "hash");
});
await t("anon não lê estoque_tokens", () => comoAnon(() => erro("select * from public.estoque_tokens", [], "permission denied")));
await t("usuário logado não lê estoque_tokens", () => comoUsuario(A, () => erro("select * from public.estoque_tokens", [], "permission denied")));
await t("anon não gera chave", () => comoAnon(() => erro("select public.gerar_token_estoque('ryan@teste.local')", [], "permission denied")));
await t("usuário logado não gera nem revoga chave", () => comoUsuario(A, async () => { await erro("select public.gerar_token_estoque('ryan@teste.local')", [], "permission denied"); await erro("select public.revogar_token_estoque('ryan@teste.local')", [], "permission denied"); }));
await t("anon não chama a função interna da chave", () => comoAnon(() => erro("select public._dono_token_estoque($1)", [TOK], "permission denied")));
await t("chave errada é recusada (anon)", () => comoAnon(() => erro("select public.sincronizar_estoque($1, '[]'::jsonb)", ["0".repeat(64)], "chave de sincronização inválida")));
await t("chave fora do formato é recusada", () => comoAnon(() => erro("select public.sincronizar_estoque($1, '[]'::jsonb)", ["' or 1=1 --"], "chave de sincronização inválida")));
await t("chave nula é recusada", () => comoAnon(() => erro("select public.sincronizar_estoque(null, '[]'::jsonb)", [], "chave de sincronização inválida")));
await t("o hash no lugar da chave não funciona", async () => { const h = (await um("select token_hash from public.estoque_tokens where user_id=$1", [A])).token_hash; await comoAnon(() => erro("select public.sincronizar_estoque($1, '[]'::jsonb)", [h], "inválida")); });

// ---- SINCRONIZAÇÃO ----
await t("sincroniza com a chave certa (anon): 3 arquivos", async () => { const r = (await comoAnon(() => sync(TOK, lista))).rows[0].r; igual([r.ok, r.total, r.prontos, r.agendados], [true, 3, 2, 1], "retorno"); igual(await contar(), 3, "linhas"); });
await t("a chave de A só grava na conta de A", async () => { await comoAnon(() => sync(TOKB, [arq("Outro 1.mp4", "agendar")])); igual(await contar(A), 3, "A"); igual(await contar(B), 1, "B"); });
await t("usuário logado não chama sincronizar (só o Mac)", () => comoUsuario(A, () => erro("select public.sincronizar_estoque($1, '[]'::jsonb)", [TOK], "permission denied")));
await t("atômica: item inválido no meio desfaz tudo", async () => { const ruim = [...lista.slice(0, 2), arq("X 1.mp4", "lixeira")]; await comoAnon(() => erro(...[`select public.sincronizar_estoque($1, $2::jsonb)`, [TOK, JSON.stringify([arq("Novo 1.mp4", "agendar"), ...ruim])]])); igual(await contar(), 3, "estoque anterior mantido"); });
await t("atômica: data inválida desfaz tudo", async () => { await comoAnon(() => erro("select public.sincronizar_estoque($1, $2::jsonb)", [TOK, JSON.stringify([arq("Novo 1.mp4", "agendados", "2026-13-40")])])); igual(await contar(), 3, "mantido"); });
await t("atômica: agendados sem data é recusado", async () => { await comoAnon(() => erro("select public.sincronizar_estoque($1, $2::jsonb)", [TOK, JSON.stringify([{ ...arq("Novo 1.mp4", "agendar"), pasta: "agendados" }])])); igual(await contar(), 3, "mantido"); });
await t("lista vazia sem confirmação é recusada e mantém o estoque", async () => { await comoAnon(() => erro("select public.sincronizar_estoque($1, '[]'::jsonb)", [TOK], "lista vazia sem confirmação")); igual(await contar(), 3, "mantido"); });
await t("mais de 3000 arquivos é recusado", async () => { const g = Array.from({ length: 3001 }, (_, i) => arq(`G ${i}.mp4`, "agendar")); await comoAnon(() => erro("select public.sincronizar_estoque($1, $2::jsonb)", [TOK, JSON.stringify(g)], "grande demais")); igual(await contar(), 3, "mantido"); });
await t("mesmo arquivo nas duas pastas entra uma vez (vale agendados)", async () => {
  const r = (await comoAnon(() => sync(TOK, [arq("Vedo 80W teste 18.mp4", "agendar"), arq("Vedo 80W teste 18.mp4", "agendados", "2026-12-09"), arq("Caneta Bettdow 6.mp4", "agendar")]))).rows[0].r;
  igual([r.total, r.duplicados], [2, 1], "retorno"); igual((await um("select pasta from public.video_arquivos where arquivo_id='vedo 80w teste 18.mp4'")).pasta, "agendados", "pasta");
});
await t("foto mais antiga que a atual é ignorada", async () => {
  await comoAnon(() => db.query("select public.sincronizar_estoque($1, $2::jsonb, 'teste', false, now())", [TOK, JSON.stringify(lista)]));
  const r = (await comoAnon(() => db.query("select public.sincronizar_estoque($1, $2::jsonb, 'teste', false, now() - interval '1 hour') r", [TOK, JSON.stringify([arq("Velho 1.mp4", "agendar")])]))).rows[0].r;
  igual(r.ok, false, "ok"); igual(await contar(), 3, "estoque não voltou");
});
await t("falha registrada não mexe no estoque", async () => {
  await comoAnon(() => db.query("select public.registrar_falha_estoque($1, 'pasta não encontrada')", [TOK]));
  const s = await um("select ultimo_erro, ultima_tentativa >= ultima_ok depois from public.estoque_sync where user_id=$1", [A]); igual([s.ultimo_erro, s.depois], ["pasta não encontrada", true], "sync"); igual(await contar(), 3, "estoque");
});
await t("falha com chave errada é recusada", () => comoAnon(() => erro("select public.registrar_falha_estoque($1, 'x')", ["f".repeat(64)], "inválida")));
await t("lista vazia com confirmação zera", async () => { await comoAnon(() => db.query("select public.sincronizar_estoque($1, '[]'::jsonb, 'teste', true)", [TOK])); igual(await contar(), 0, "zerou"); await comoAnon(() => sync(TOK, lista)); });

// ---- POR PERFIL DO TIKTOK ----
const syncC = (conta, arr, conf = false) => db.query("select public.sincronizar_estoque(p_token => $1, p_arquivos => $2::jsonb, p_conta => $3, p_confirmar_vazio => $4) r", [TOK, JSON.stringify(arr), conta, conf]);
const porConta = async (c) => +(await um("select count(*) n from public.video_arquivos where user_id=$1 and conta=$2", [A, c])).n;
await t("perfil extra: grava só o dele, mesmo com arquivo de nome igual", async () => { await comoAnon(() => syncC("c2", [lista[0], arq("Pelicula 1.mp4", "agendar")])); igual([await porConta(""), await porConta("c2")], [3, 2], "contas"); });
await t("sincronizar o principal não mexe no extra", async () => { await comoAnon(() => sync(TOK, lista)); igual([await porConta(""), await porConta("c2")], [3, 2], "contas"); });
await t("extra vazio sem confirmação é recusado e nada muda", async () => { await comoAnon(() => erro("select public.sincronizar_estoque(p_token => $1, p_arquivos => '[]'::jsonb, p_conta => 'c2')", [TOK], "lista vazia")); igual([await porConta(""), await porConta("c2")], [3, 2], "contas"); });
await t("falha do extra não marca o principal", async () => { await comoAnon(() => db.query("select public.registrar_falha_estoque(p_token => $1, p_erro => 'x', p_conta => 'c2')", [TOK])); const r = (await db.query("select conta, ultimo_erro from public.estoque_sync where user_id=$1 order by conta", [A])).rows; igual(r, [{ conta: "", ultimo_erro: null }, { conta: "c2", ultimo_erro: "x" }], "sync"); });
await t("perfil que não existe é recusado", () => comoAnon(() => erro("select public.sincronizar_estoque(p_token => $1, p_arquivos => '[]'::jsonb, p_conta => 'c9')", [TOK], "não existe")));
await t("rodar o SQL de novo com dois perfis não perde nada", async () => { await db.exec(SQL); igual([await porConta(""), await porConta("c2")], [3, 2], "contas"); });
await t("extra vazio com confirmação zera só ele", async () => { await comoAnon(() => syncC("c2", [], true)); igual([await porConta(""), await porConta("c2")], [3, 0], "contas"); await db.query("delete from public.estoque_sync where conta='c2'"); });

// ---- O QUE O PAINEL (usuário logado) PODE ----
await t("logado lê só os próprios arquivos e a própria situação", () => comoUsuario(A, async () => { igual(+(await um("select count(*) n from public.video_arquivos")).n, 3, "arquivos"); igual(+(await um("select count(*) n from public.estoque_sync")).n, 1, "sync"); }));
await t("logado não grava arquivos nem situação direto", () => comoUsuario(A, async () => { await erro("insert into public.video_arquivos values ($1,'x','x','agendar',null,'x',1)", [A], "permission denied"); await erro("delete from public.video_arquivos", [], "permission denied"); await erro("update public.estoque_sync set total = 0", [], "permission denied"); }));
await t("logado edita os próprios apelidos", () => comoUsuario(A, async () => { await db.query("insert into public.produto_apelidos (apelido, produto_chave, nome) values ('garrafa termica','proprio:garrafa','Garrafa')"); igual((await um("select user_id from public.produto_apelidos where apelido='garrafa termica'")).user_id, A, "dono"); }));
await t("logado não grava apelido em nome de outra conta", () => comoUsuario(A, () => erro("insert into public.produto_apelidos (user_id, apelido, produto_chave) values ($1,'x','y')", [B], "row-level security")));
await t("outra conta não vê os apelidos de A", () => comoUsuario(B, async () => igual(+(await um("select count(*) n from public.produto_apelidos")).n, 0, "apelidos")));
await t("anon não lê nada das tabelas", () => comoAnon(async () => { for (const tb of ["produto_apelidos", "video_arquivos", "estoque_sync"]) await erro(`select * from public.${tb}`, [], "permission denied"); }));

// ---- TROCAR E REVOGAR A CHAVE ----
await t("trocar a chave: a antiga para de funcionar na hora", async () => { const nova = (await um("select public.gerar_token_estoque('ryan@teste.local') t")).t; await comoAnon(() => erro("select public.sincronizar_estoque($1, '[]'::jsonb)", [TOK], "inválida")); await comoAnon(() => sync(nova, lista)); TOK = nova; });
await t("revogar: a chave para, o estoque fica", async () => { igual((await um("select public.revogar_token_estoque('ryan@teste.local') r")).r, true, "revogou"); await comoAnon(() => erro("select public.sincronizar_estoque($1, '[]'::jsonb)", [TOK], "inválida")); igual(await contar(), 3, "estoque"); });

// ---- DESFAZER ----
await t("desfazer-estoque-videos.sql apaga tudo o que foi criado", async () => { await db.exec(UNDO); const r = await um("select count(*) n from pg_tables where schemaname='public' and tablename in ('produto_apelidos','video_arquivos','estoque_sync','estoque_tokens')"); const f = await um("select count(*) n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and proname like '%estoque%'"); igual([+r.n, +f.n], [0, 0], "restou"); });
await t("depois de desfazer, instalar de novo funciona", async () => { await db.exec(SQL); await db.exec(APELT); igual(+(await um("select count(*) n from public.produto_apelidos")).n, 34, "apelidos"); });
await t("auth.users e outras tabelas não foram tocadas", async () => igual(+(await um("select count(*) n from auth.users")).n, 2, "users"));
console.log(`\n${ok} ok, ${falhas} falhas`); process.exit(falhas ? 1 : 0);
