#!/usr/bin/env python3
"""Sincroniza o estoque de vídeos do Mac com o painel (tabela video_arquivos).

Lê ~/Movies/TikTok Shop/agendar imryanbr/*.mp4 (prontos) e agendados/AAAA-MM-DD/*.mp4 com data de hoje
em diante (agendados) e manda a lista inteira para a função sincronizar_estoque do Supabase,
que troca a foto do estoque numa transação só. Faz isso para cada perfil do TikTok (PERFIS, abaixo),
um por vez: se a pasta de um perfil falhar, o outro sincroniza normalmente. Se qualquer coisa falhar, nada é mandado ou a
função desfaz tudo: o painel continua com o último estoque válido.

Uso:
  python3 sincronizar_estoque.py                 # sincroniza
  python3 sincronizar_estoque.py --teste         # só mostra o que mandaria (não chama o Supabase)
  python3 sincronizar_estoque.py --perfil c2 --confirmar-vazio   # aceita zerar o estoque desse perfil
  python3 sincronizar_estoque.py --origem skill-editar

A chave da sincronização fica no Chaves (Keychain) do Mac, serviço "painel-estoque", conta "sync".
Nunca vai para arquivo, log ou conversa.
"""
import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import unicodedata
import urllib.error
import urllib.request
from pathlib import Path

# Endereço e chave PÚBLICA (publishable) do painel principal: as mesmas do config.js.
SUPABASE_URL = os.environ.get("PAINEL_SUPABASE_URL", "https://heajflidlhgmzvhpjtuy.supabase.co")
CHAVE_PUBLICA = os.environ.get("PAINEL_SUPABASE_PUBLICA", "")   # preenchida pelo instalar_estoque.sh a partir do config.js
PASTA_PADRAO = Path.home() / "Movies" / "TikTok Shop"
# (id do perfil no painel, pasta, subpasta dos prontos). "" = perfil principal; "c2" = o id em Meu perfil > Perfis do TikTok.
PERFIS = [
    ("", PASTA_PADRAO, "agendar imryanbr"),
    ("c2", Path.home() / "Movies" / "TikTok Shop achadinhosdoalvz", "agendar achadinhos"),
]
KEYCHAIN_SERVICO, KEYCHAIN_CONTA = "painel-estoque", "sync"
LOG = Path.home() / "Library" / "Logs" / "painel-estoque.log"
CONFIG = Path.home() / "Library" / "Application Support" / "painel-estoque" / "config.json"
EXTENSOES = {".mp4", ".mov"}
DATA_PASTA = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def norm(txt: str) -> str:
    """Igual ao normNome do painel: minúsculas, sem acento, só letras/números e um espaço."""
    t = unicodedata.normalize("NFD", str(txt or "").lower())
    t = "".join(c for c in t if unicodedata.category(c) != "Mn")
    return re.sub(r"[^a-z0-9]+", " ", t).strip()


def produto_do_arquivo(nome: str) -> str:
    """'Vedo 80W teste 18.mp4' -> 'Vedo 80W' (tira extensão, número final e 'teste')."""
    base = Path(nome).stem.strip()
    base = re.sub(r"\s+\d+$", "", base)
    base = re.sub(r"\s+teste$", "", base, flags=re.I)
    return base.strip() or Path(nome).stem


def eh_video(p: Path) -> bool:
    n = p.name
    return p.is_file() and not n.startswith(".") and not n.startswith("~") and p.suffix.lower() in EXTENSOES and ".tmp" not in n.lower()


def ler_pastas(raiz: Path, hoje: dt.date, prontos: str = "agendar imryanbr"):
    agendar, agendados = raiz / prontos, raiz / "agendados"
    for p in (raiz, agendar, agendados):
        if not p.is_dir():
            raise RuntimeError(f"pasta não encontrada: {p}")
        os.listdir(p)   # levanta erro se não der para ler (permissão, iCloud fora do ar)
    itens = []
    for f in sorted(agendar.iterdir()):
        if eh_video(f):
            itens.append({"arquivo": f.name, "pasta": "agendar", "data_agendada": None, "tamanho": f.stat().st_size})
    for d in sorted(agendados.iterdir()):
        if not d.is_dir() or not DATA_PASTA.match(d.name):
            continue
        try:
            dia = dt.date.fromisoformat(d.name)
        except ValueError:
            continue
        if dia < hoje:
            continue   # dia que passou já foi ao ar: não é estoque
        for f in sorted(d.iterdir()):
            if eh_video(f):
                itens.append({"arquivo": f.name, "pasta": "agendados", "data_agendada": d.name, "tamanho": f.stat().st_size})
    # identidade única por arquivo: o nome normalizado (igual nas duas pastas)
    vistos, saida, repetidos = {}, [], []
    for it in itens:
        it["arquivo_id"] = norm(it["arquivo"])
        it["produto_arquivo"] = produto_do_arquivo(it["arquivo"])
        if it["arquivo_id"] in vistos:
            repetidos.append(it["arquivo"])
            antigo = vistos[it["arquivo_id"]]
            if it["pasta"] == "agendados" and antigo["pasta"] == "agendar":   # vale o de agendados/
                saida[saida.index(antigo)] = it
                vistos[it["arquivo_id"]] = it
            continue
        vistos[it["arquivo_id"]] = it
        saida.append(it)
    return saida, repetidos


def ler_token() -> str:
    r = subprocess.run(["security", "find-generic-password", "-s", KEYCHAIN_SERVICO, "-a", KEYCHAIN_CONTA, "-w"], capture_output=True, text=True)
    if r.returncode != 0 or not r.stdout.strip():
        raise RuntimeError("chave da sincronização não está no Chaves do Mac (serviço painel-estoque)")
    return r.stdout.strip()


def chave_publica() -> str:
    if CHAVE_PUBLICA:
        return CHAVE_PUBLICA
    try:
        return json.loads(CONFIG.read_text())["chave_publica"]
    except Exception:
        raise RuntimeError(f"falta a chave pública do painel em {CONFIG}")


def rpc(funcao: str, corpo: dict, chave: str):
    req = urllib.request.Request(f"{SUPABASE_URL}/rest/v1/rpc/{funcao}", data=json.dumps(corpo).encode(), method="POST",
                                 headers={"apikey": chave, "Authorization": f"Bearer {chave}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            txt = r.read().decode() or "null"
            return json.loads(txt)
    except urllib.error.HTTPError as e:
        det = e.read().decode(errors="replace")
        try:
            det = json.loads(det).get("message", det)
        except Exception:
            pass
        raise RuntimeError(f"Supabase recusou ({e.code}): {det}"[:390])


def log(msg: str):
    linha = f"{dt.datetime.now():%Y-%m-%d %H:%M:%S} {msg}"
    print(linha)
    try:
        LOG.parent.mkdir(parents=True, exist_ok=True)
        with LOG.open("a") as f:
            f.write(linha + "\n")
    except Exception:
        pass


def sincronizar(conta: str, raiz: Path, pasta_prontos: str, hoje: dt.date, a) -> int:
    quem = f"[{conta or 'principal'}] "
    extra = {"p_conta": conta} if conta else {}   # o principal vai sem p_conta
    lido_em = dt.datetime.now(dt.timezone.utc).isoformat()   # hora da leitura: o banco recusa foto mais velha que a atual

    def falhou(erro: str):
        try:
            rpc("registrar_falha_estoque", {"p_token": ler_token(), "p_erro": erro[:390], "p_origem": a.origem, **extra}, chave_publica())
        except Exception as e2:
            log(f"{quem}não deu para registrar a falha: {e2}")

    try:
        itens, repetidos = ler_pastas(raiz, hoje, pasta_prontos)
    except Exception as e:
        # não deu para ler as pastas: não manda nada (o painel continua com o último estoque válido)
        log(f"{quem}FALHA leitura: {e}")
        if not a.teste:
            falhou(f"leitura das pastas: {e}")
        return 2

    prontos = sum(1 for i in itens if i["pasta"] == "agendar")
    resumo = f"{quem}{len(itens)} arquivos ({prontos} prontos, {len(itens) - prontos} agendados)"
    if repetidos:
        resumo += f"; repetidos nas duas pastas (contados uma vez): {', '.join(repetidos)}"
    if a.teste:
        print(json.dumps(itens, ensure_ascii=False, indent=1))
        log(f"TESTE {resumo} (nada foi enviado)")
        return 0
    if not itens and not a.confirmar_vazio:
        log(f"{quem}FALHA: pastas vazias; nada enviado. Se estiver certo, rode com --confirmar-vazio.")
        falhou("pastas vazias sem confirmação")
        return 3
    try:
        r = rpc("sincronizar_estoque", {"p_token": ler_token(), "p_arquivos": itens, "p_origem": a.origem, "p_confirmar_vazio": bool(a.confirmar_vazio), "p_lido_em": lido_em, **extra}, chave_publica())
        if isinstance(r, dict) and r.get("ok") is False:
            log(f"IGNORADO {resumo}: {r.get('motivo')}")
            return 0
        log(f"OK {resumo} -> {r}")
        return 0
    except Exception as e:
        log(f"{quem}FALHA envio: {e}")
        falhou(str(e))
        return 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--perfil", choices=["principal"] + [c for c, _, _ in PERFIS if c], help="só este perfil (sem isto, todos)")
    ap.add_argument("--teste", action="store_true", help="só mostra o que mandaria")
    ap.add_argument("--confirmar-vazio", action="store_true", help="aceita zerar o estoque; pede --perfil")
    ap.add_argument("--origem", default="mac")
    ap.add_argument("--hoje", help="AAAA-MM-DD (só para testes)")
    a = ap.parse_args()
    if a.confirmar_vazio and not a.perfil:
        ap.error("--confirmar-vazio precisa de --perfil, para não zerar os dois perfis")
    hoje = dt.date.fromisoformat(a.hoje) if a.hoje else dt.date.today()
    alvo = None if not a.perfil else "" if a.perfil == "principal" else a.perfil
    return max(sincronizar(c, raiz, pr, hoje, a) for c, raiz, pr in PERFIS if alvo is None or c == alvo)


if __name__ == "__main__":
    sys.exit(main())
