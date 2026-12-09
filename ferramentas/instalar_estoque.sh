#!/bin/zsh
# Instala a sincronização do estoque de vídeos no Mac (só no Mac do Ryan; NÃO é do modelo dos alunos).
# 1) copia o script para ~/Library/Application Support/painel-estoque/
# 2) guarda a chave PÚBLICA do painel (a do config.js) em config.json
# 3) liga a rotina de 30 em 30 minutos (launchd)
# A chave da sincronização NÃO passa por aqui: você mesmo guarda no Chaves com o comando do passo final.
set -euo pipefail
AQUI="${0:A:h}"
DEST="$HOME/Library/Application Support/painel-estoque"
PLIST="$HOME/Library/LaunchAgents/com.imryanbr.painel-estoque.plist"
CONFIGJS="${1:-$AQUI/../config.js}"
mkdir -p "$DEST" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cp "$AQUI/sincronizar_estoque.py" "$DEST/"
CHAVE=$(sed -n 's/.*SUPABASE_ANON_KEY: *"\([^"]*\)".*/\1/p' "$CONFIGJS")
case "$CHAVE" in sb_publishable_*|eyJ*) ;; *) echo "Não achei a chave pública no $CONFIGJS"; exit 1;; esac
printf '{"chave_publica": "%s"}\n' "$CHAVE" > "$DEST/config.json"
sed "s#__SCRIPT__#$DEST/sincronizar_estoque.py#; s#__LOG__#$HOME/Library/Logs/painel-estoque.log#g" "$AQUI/com.imryanbr.painel-estoque.plist" > "$PLIST"
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Rotina de 30 min ligada."
security find-generic-password -s painel-estoque -a sync >/dev/null 2>&1 && echo "Chave da sincronização já está no Chaves." || \
  echo 'Falta guardar a chave: rode  security add-generic-password -U -s painel-estoque -a sync -w  e cole a chave quando pedir.'
