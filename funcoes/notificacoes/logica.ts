// Regras de envio das notificações no celular (Fase 2). Sem banco e sem rede: só decide O QUE mandar.
// A função notificacoes (index.ts) busca os dados, chama planejar() e faz os envios.

export type Prefs = {
  lembrete_hora: number | null;           // 5 a 12; null = sem lembrete do extrato
  silencio: { de: number; ate: number };   // nada sai entre "de" e "ate" (ex.: 22 → 7)
  modo: "na_hora" | "resumo";              // urgente na hora ou só junto do lembrete da manhã
  push: { falha: boolean; estoque: boolean };
  ocultas: string[];                       // categorias que não aparecem no sino (decisão do painel)
};
export type Aviso = {
  id: number; chave: string; categoria: string; prioridade: number; titulo: string; texto?: string;
  criado_em: string; lida_em: string | null; arquivada_em: string | null; resolvida_em: string | null; push_em: string | null;
};
export type Aparelho = { endpoint: string; ultimo_lembrete: string | null; criado_em: string };
export type Msg = { titulo: string; corpo: string; tela: string; tag: string };
export type Envio = { tipo: "lembrete" | "urgente"; msg: Msg; aparelhos: string[]; marcar: number[]; assunto: string };

export const LIMITE_DIA = 6;
export const URGENTES = ["falha", "estoque"] as const;

export function prefsDe(x: unknown): Prefs {
  const p = (x && typeof x === "object" ? x : {}) as Record<string, any>;
  const hora = (v: unknown, pad: number) => { const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= 23 ? n : pad; };
  const lh = p.lembrete_hora == null ? NaN : Number(p.lembrete_hora);
  return {
    lembrete_hora: Number.isInteger(lh) && lh >= 5 && lh <= 12 ? lh : null,
    silencio: { de: hora(p.silencio?.de, 22), ate: hora(p.silencio?.ate, 7) },
    modo: p.modo === "resumo" ? "resumo" : "na_hora",
    push: { falha: p.push?.falha !== false, estoque: p.push?.estoque !== false },
    ocultas: Array.isArray(p.ocultas) ? p.ocultas.filter((c: unknown) => typeof c === "string").slice(0, 10) : [],
  };
}

// Hora e dia em Brasília
export function relogioBR(agora: Date) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
  const o = Object.fromEntries(f.formatToParts(agora).map((x) => [x.type, x.value]));
  return { dia: `${o.year}-${o.month}-${o.day}`, hora: Number(o.hour) % 24 };
}

export function emSilencio(h: number, s: { de: number; ate: number }) {
  if (s.de === s.ate) return false;                         // sem horário de silêncio
  return s.de < s.ate ? h >= s.de && h < s.ate : h >= s.de || h < s.ate;   // atravessa a meia-noite
}

// Push nunca leva valor em dinheiro nem percentual: só o assunto
export function semValores(t: string) {
  return String(t || "")
    .replace(/R\$\s*-?[\d.,]+(\s*(mil|k))?/gi, "")
    .replace(/-?\d+(?:[.,]\d+)?\s*%/g, "")
    .replace(/\s{2,}/g, " ").replace(/\s+([,.:;])/g, "$1").trim();
}

const ativo = (a: Aviso) => !a.arquivada_em && !a.resolvida_em;
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;
const prefDe = (ch: string) => { const i = ch.lastIndexOf("#"); return i > 0 ? ch.slice(0, i) : ch; };

// Resumo do lembrete da manhã: só quantidades (mesmas frases do lembrete de antes), sem nome nem valor
export function resumo(avisos: Aviso[]) {
  let l = avisos.filter(ativo);
  // com vários perfis do TikTok, conta só a visão "Todos" (senão o mesmo produto contaria duas vezes)
  if (l.some((a) => a.chave.startsWith("@"))) l = l.filter((a) => a.chave.startsWith("@todos|"));
  const est = l.filter((a) => a.categoria === "estoque").length;
  const com = l.filter((a) => a.categoria === "comissao" && !a.lida_em).length;
  const pa = l.filter((a) => /:parar$/.test(prefDe(a.chave))).length;
  const co = l.filter((a) => /:concluido$/.test(prefDe(a.chave))).length;
  const p: string[] = [];
  if (est) p.push(plural(est, "produto ficando sem vídeo", "produtos ficando sem vídeo"));
  if (com) p.push(`comissão mudou em ${plural(com, "produto", "produtos")}`);
  if (pa) p.push(plural(pa, "amostra pra parar de testar", "amostras pra parar de testar"));
  if (co) p.push(plural(co, "teste de amostra concluído", "testes de amostra concluídos"));
  return p.join(" · ").slice(0, 200);
}

export function msgLembrete(av: string): Msg {
  return av
    ? { titulo: "Bom dia! Tem aviso no seu painel", corpo: `${av.charAt(0).toUpperCase()}${av.slice(1)}. Suba o extrato e veja em Avisos.`, tela: "importar", tag: "lembrete-extrato" }
    : { titulo: "Bom dia! Hora de subir o extrato", corpo: "Baixe o extrato de pedidos no app do TikTok e suba no seu painel.", tela: "importar", tag: "lembrete-extrato" };
}

// Só o que é urgente: falha e produto que acaba hoje (prioridade 2), ainda não enviado, recente e com o push ligado
export function urgentes(avisos: Aviso[], prefs: Prefs, desde: string) {
  return avisos.filter((a) => ativo(a) && !a.lida_em && !a.push_em && a.prioridade === 2 && a.criado_em >= desde &&
    (a.categoria === "falha" ? prefs.push.falha : a.categoria === "estoque" ? prefs.push.estoque : false) && !prefs.ocultas.includes(a.categoria));
}

export function msgUrgente(l: Aviso[]): Msg {
  const um = l.length === 1 ? l[0] : null;
  if (um && um.categoria === "falha") return { titulo: semValores(um.titulo), corpo: "Abra o painel para ver o que aconteceu.", tela: "avisos", tag: "aviso-urgente" };
  if (um) return { titulo: "Produto ficando sem vídeo hoje", corpo: semValores(um.titulo), tela: "avisos", tag: "aviso-urgente" };
  const assuntos = [...new Set(l.map((a) => (a.categoria === "falha" ? semValores(a.titulo) : `Sem vídeo hoje: ${semValores(a.titulo)}`)))];
  return { titulo: `${l.length} avisos urgentes no painel`, corpo: assuntos.join(" · ").slice(0, 160), tela: "avisos", tag: "aviso-urgente" };
}

// Decide o que sai agora para UMA conta
export function planejar(o: { agora: Date; prefs: Prefs; aparelhos: Aparelho[]; avisos: Aviso[]; enviadosHoje: number }): { envios: Envio[]; motivo: string } {
  const { dia, hora } = relogioBR(o.agora);
  if (!o.aparelhos.length) return { envios: [], motivo: "sem aparelho" };
  if (emSilencio(hora, o.prefs.silencio)) return { envios: [], motivo: "silêncio" };
  let resta = Math.max(0, LIMITE_DIA - o.enviadosHoje);
  if (!resta) return { envios: [], motivo: "limite do dia" };
  const envios: Envio[] = [];
  // avisos urgentes valem por 12 horas (cobre a noite em silêncio) e nunca de antes do aparelho ser ativado
  const primeiro = o.aparelhos.map((a) => a.criado_em).sort()[0];
  const meioDia = new Date(o.agora.getTime() - 12 * 3600e3).toISOString();
  const urg = urgentes(o.avisos, o.prefs, primeiro > meioDia ? primeiro : meioDia);

  const lh = o.prefs.lembrete_hora;
  const devem = lh !== null && hora >= lh && hora <= 12 ? o.aparelhos.filter((a) => !a.ultimo_lembrete || a.ultimo_lembrete < dia) : [];
  if (devem.length) {
    envios.push({ tipo: "lembrete", msg: msgLembrete(resumo(o.avisos)), aparelhos: devem.map((a) => a.endpoint), marcar: o.prefs.modo === "resumo" ? urg.map((a) => a.id) : [], assunto: "Lembrete do extrato" });
    resta--;
  }
  if (o.prefs.modo === "na_hora" && urg.length && resta > 0) {
    const m = msgUrgente(urg);
    envios.push({ tipo: "urgente", msg: m, aparelhos: o.aparelhos.map((a) => a.endpoint), marcar: urg.map((a) => a.id), assunto: m.titulo });
  }
  return { envios, motivo: envios.length ? "ok" : urg.length ? "limite do dia" : "nada a enviar" };
}
