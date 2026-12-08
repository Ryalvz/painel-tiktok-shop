// =============================================================
// NOTIFICAÇÕES NO CELULAR — Supabase Edge Function "notificacoes" (só o painel do Ryan)
// Separada da "lembrete-push" (a dos alunos), que continua igual.
//
//   POST /inscrever { sub, aparelho, painel }  logado: liga este aparelho na conta de quem está logado
//   POST /sair      { endpoint }               logado: desliga este aparelho (só se for da própria conta)
//   POST /testar    { endpoint }               logado: manda um teste agora para este aparelho
//   POST /avisar                               logado: confere agora os avisos urgentes desta conta
//   POST /enviar                               agendamento de hora em hora: confere todas as contas
//
// Chamar /enviar ou /avisar de novo não repete nada: cada aviso sai uma vez só (notificacoes.push_em)
// e o lembrete do extrato uma vez por dia por aparelho (push_aparelhos.ultimo_lembrete).
// Segredos (Edge Functions > Secrets): NOTIF_VAPID_PUBLIC e NOTIF_VAPID_PRIVATE.
// Publicar com "Verify JWT" desligado: quem está logado é conferido aqui dentro.
// =============================================================
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { type Aparelho, type Aviso, type Msg, LIMITE_DIA, planejar, prefsDe, relogioBR } from "./logica.ts";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
webpush.setVapidDetails("https://ugc.ryalvz.com.br", Deno.env.get("NOTIF_VAPID_PUBLIC")!, Deno.env.get("NOTIF_VAPID_PRIVATE")!);
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Quem está logado (pelo token da sessão do painel)
async function quem(req: Request): Promise<string | null> {
  const t = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!t) return null;
  const { data, error } = await sb.auth.getUser(t);
  return error || !data?.user ? null : data.user.id;
}

type Ap = Aparelho & { p256dh: string; auth: string; painel: string | null };
async function mandar(a: Ap, m: Msg): Promise<boolean> {
  const url = (a.painel || "./") + "#" + m.tela;
  try {
    await webpush.sendNotification({ endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } }, JSON.stringify({ titulo: m.titulo, corpo: m.corpo, url, tag: m.tag }), { TTL: 4 * 3600, urgency: "high" });
    return true;
  } catch (e) {
    const st = (e as { statusCode?: number }).statusCode;
    if (st === 404 || st === 410) await sb.from("push_aparelhos").delete().eq("endpoint", a.endpoint);   // aparelho desinstalou ou bloqueou
    return false;
  }
}

// Confere e manda o que for devido para UMA conta
async function processar(uid: string, agora = new Date()) {
  const { dia } = relogioBR(agora);
  const [ap, pf, av, ev] = await Promise.all([
    sb.from("push_aparelhos").select("endpoint,p256dh,auth,painel,criado_em,ultimo_lembrete").eq("user_id", uid),
    sb.from("perfis").select("notif_prefs").eq("user_id", uid).maybeSingle(),
    sb.from("notificacoes").select("id,chave,categoria,prioridade,titulo,criado_em,lida_em,arquivada_em,resolvida_em,push_em").eq("user_id", uid)
      .gte("criado_em", new Date(agora.getTime() - 8 * 864e5).toISOString()).is("resolvida_em", null).is("arquivada_em", null).limit(500),
    sb.from("push_envios").select("id", { count: "exact", head: true }).eq("user_id", uid).eq("dia", dia).neq("tipo", "teste"),
  ]);
  if (ap.error || av.error || pf.error || ev.error) throw new Error((ap.error || av.error || pf.error || ev.error)!.message);
  const aparelhos = (ap.data || []) as Ap[];
  const plano = planejar({ agora, prefs: prefsDe(pf.data?.notif_prefs), aparelhos, avisos: (av.data || []) as Aviso[], enviadosHoje: ev.count || 0 });
  const feitos: { tipo: string; ok: number }[] = [];
  for (const e of plano.envios) {
    // reserva os avisos antes de mandar: se o agendamento e o painel conferirem ao mesmo tempo, só um manda
    if (e.tipo === "urgente") {
      const { data: meus } = await sb.from("notificacoes").update({ push_em: agora.toISOString() }).in("id", e.marcar).eq("user_id", uid).is("push_em", null).select("id");
      if (!meus || meus.length !== e.marcar.length) { if (meus?.length) await sb.from("notificacoes").update({ push_em: null }).in("id", meus.map((x: { id: number }) => x.id)); continue; }
    }
    const alvo = aparelhos.filter((a) => e.aparelhos.includes(a.endpoint));
    const res = await Promise.all(alvo.map((a) => mandar(a, e.msg)));
    const ok = res.filter(Boolean).length;
    if (e.tipo === "lembrete") {   // marca só os aparelhos que receberam (os outros tentam na próxima hora)
      const recebeu = alvo.filter((_, i) => res[i]).map((a) => a.endpoint);
      if (recebeu.length) await sb.from("push_aparelhos").update({ ultimo_lembrete: dia }).in("endpoint", recebeu);
    }
    if (ok) {
      await sb.from("push_envios").insert({ user_id: uid, dia, tipo: e.tipo, assunto: e.assunto.slice(0, 200), aparelhos: ok });
      if (e.tipo === "lembrete" && e.marcar.length) await sb.from("notificacoes").update({ push_em: agora.toISOString() }).in("id", e.marcar).eq("user_id", uid);   // modo resumo: foram junto no lembrete
    } else if (e.tipo === "urgente") await sb.from("notificacoes").update({ push_em: null }).in("id", e.marcar).eq("user_id", uid);   // não chegou em nenhum: tenta de novo depois
    feitos.push({ tipo: e.tipo, ok });
  }
  return { motivo: plano.motivo, envios: feitos };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "use POST" }, 405);
  const rota = new URL(req.url).pathname.split("/").pop();
  try {
    const b = await req.json().catch(() => ({}));
    if (rota === "enviar") {
      const { data, error } = await sb.from("push_aparelhos").select("user_id").limit(5000);
      if (error) return json({ erro: error.message }, 500);
      const contas = [...new Set((data || []).map((x: { user_id: string }) => x.user_id))];
      let enviados = 0, falhas = 0;
      for (const uid of contas) {
        try { const r = await processar(uid); enviados += r.envios.reduce((s, e) => s + e.ok, 0); } catch (_) { falhas++; }
      }
      return json({ contas: contas.length, enviados, falhas, limite: LIMITE_DIA });
    }
    const uid = await quem(req);
    if (!uid) return json({ erro: "Entre no painel de novo para mexer nas notificações." }, 401);
    if (rota === "inscrever") {
      const s = b.sub || {};
      if (!s.endpoint || !s.keys?.p256dh || !s.keys?.auth || String(s.endpoint).length > 600 || !/^https:\/\//.test(s.endpoint)) return json({ erro: "inscrição inválida" }, 400);
      const { error } = await sb.from("push_aparelhos").upsert({ user_id: uid, endpoint: s.endpoint, p256dh: String(s.keys.p256dh).slice(0, 200), auth: String(s.keys.auth).slice(0, 100),
        aparelho: String(b.aparelho || "").replace(/[<>]/g, "").slice(0, 80) || null, painel: String(b.painel || "").slice(0, 200) || null, criado_em: new Date().toISOString() }, { onConflict: "endpoint" });
      if (error) return json({ erro: error.message }, 500);
      return json({ ok: true });
    }
    if (rota === "sair") {
      await sb.from("push_aparelhos").delete().eq("endpoint", String(b.endpoint || "")).eq("user_id", uid);
      return json({ ok: true });
    }
    if (rota === "testar") {
      const { data } = await sb.from("push_aparelhos").select("endpoint,p256dh,auth,painel,criado_em,ultimo_lembrete").eq("endpoint", String(b.endpoint || "")).eq("user_id", uid).maybeSingle();
      if (!data) return json({ erro: "Este aparelho não está ligado nas notificações." }, 404);
      const ok = await mandar(data as Ap, { titulo: "Notificações ligadas", corpo: "É assim que chegam o lembrete do extrato e os avisos urgentes.", tela: "avisos", tag: "teste" });
      if (ok) await sb.from("push_envios").insert({ user_id: uid, dia: relogioBR(new Date()).dia, tipo: "teste", assunto: "Teste", aparelhos: 1 });
      return json({ ok });
    }
    if (rota === "avisar") return json(await processar(uid));
    return json({ erro: "rota desconhecida" }, 404);
  } catch (e) {
    return json({ erro: String((e as Error).message || e) }, 500);
  }
});
