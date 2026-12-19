-- =============================================================
-- DESFAZ o estoque-videos.sql (painel do Ryan).
-- Apaga as 4 tabelas novas e as 5 funções. Não toca em pedidos, vendas, comissões, videos nem amostras.
-- ATENÇÃO: apaga também a lista de apelidos. Para guardar uma cópia antes, rode primeiro:
--   select apelido, produto_chave, nome from public.produto_apelidos order by produto_chave, apelido;
-- e salve o resultado (botão de exportar CSV do SQL Editor).
-- Depois disso o painel mostra "Falta criar as tabelas do estoque" no cartão de estoque e não gera alerta de estoque.
-- Desligar também a rotina do Mac:
--   launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.imryanbr.painel-estoque.plist
-- =============================================================
begin;
drop function if exists public.sincronizar_estoque(text, jsonb, text, boolean, timestamptz, text);
drop function if exists public.registrar_falha_estoque(text, text, text, text);
drop function if exists public.gerar_token_estoque(text);
drop function if exists public.revogar_token_estoque(text);
drop function if exists public._dono_token_estoque(text);
drop table if exists public.video_arquivos;
drop table if exists public.estoque_sync;
drop table if exists public.estoque_tokens;
drop table if exists public.produto_apelidos;
commit;
-- A extensão pgcrypto fica (o Supabase já vem com ela e outras partes podem usar).
