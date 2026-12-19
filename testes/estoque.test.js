// Testes da lógica de estoque por arquivo (node testes/estoque.test.js). Usa o código do app.js sem mudar nada.
const fs = require("fs"), assert = require("assert");
const pad = (n) => String(n).padStart(2, "0");
let HOJE = "2026-12-08", AGORA = "20:00";
const hojeISO = () => HOJE;
const somaDias = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dataBR = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : "");
const num = (n) => String(n), plural = (n, um, v) => `${n} ${n === 1 ? um : v}`;
const RealDate = Date;
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(`${HOJE}T${AGORA}:00`); } static now() { return new RealDate(`${HOJE}T${AGORA}:00`).getTime(); } };
var S = { produtos: {}, brutos: [], perfil: { max_produto: 1 } };
var CONTAS = []; const contas = () => CONTAS, temContas = () => CONTAS.length > 0, nomeConta = (id) => (id ? "@extra" : "@principal");
const APP = fs.readFileSync(__dirname + "/../app.js", "utf8"), corte = (a, b) => { const i = APP.indexOf(a); return APP.slice(i, APP.indexOf(b, i)); };
const CODIGO = [corte("  const normNome = (x) =>", "\n"), corte("  const stEf = (v) => {", "\n  };") + "\n  };", corte("  const ESTOQUE_VELHO_H", "  // Comissão (% sobre as vendas)")].join("\n");
const L = eval(CODIGO + "\n;({ porDiaProduto, situacaoEstoque, estoqueVideos })");
const porDiaProduto = L.porDiaProduto;
const arq = (nome, pasta, dia) => ({ arquivo_id: nome.toLowerCase(), arquivo: nome, pasta, data_agendada: dia || null, produto_arquivo: nome.replace(/\.mp4$/, "").replace(/\s+\d+$/, "").replace(/\s+teste$/i, "") });
const syncOk = (h = 0.5) => ({ ultima_ok: new RealDate(Date.now() - h * 36e5).toISOString(), ultima_tentativa: new RealDate(Date.now() - h * 36e5).toISOString(), ultimo_erro: null });
const ap = (apelido, chave, nome) => ({ apelido, produto_chave: chave, nome });
let n = 0; const t = (nome, f) => { f(); n++; console.log("ok -", nome); };

t("sem tabela / sem sync / erro: nada de zero nem alerta", () => {
  S.estSemTabela = true; S.est = null; assert.deepStrictEqual(estoqueVideos(), []); assert.strictEqual(situacaoEstoque().motivo, "sem-tabela");
  S.estSemTabela = false; S.est = { arquivos: [arq("A 1.mp4", "agendar")], sync: null, apelidos: [] }; assert.deepStrictEqual(estoqueVideos(), []); assert.strictEqual(situacaoEstoque().motivo, "nunca");
  S.est = null; S.estErro = "rede"; assert.strictEqual(situacaoEstoque().motivo, "erro"); S.estErro = null;
});
t("prontos, agendados, estoque e dias com 1 por dia", () => {
  S.vidsRec = []; S.est = { sync: syncOk(), apelidos: [ap("vedo 80w", "V", "Vedo 80W")], arquivos: [arq("Vedo 80W teste 18.mp4", "agendar"), arq("Vedo 80W teste 19.mp4", "agendar"), arq("Vedo 80W teste 16.mp4", "agendados", "2026-12-08"), arq("Vedo 80W teste 20.mp4", "agendados", "2026-12-10")] };
  const [g] = estoqueVideos();
  assert.strictEqual(g.nome, "Vedo 80W"); assert.strictEqual(g.prontos, 2); assert.strictEqual(g.agendados, 2); assert.strictEqual(g.disponivel, 4);
  // hoje: agendado; amanhã: pronto; dia 10: agendado; dia 11: pronto; dia 12: nada -> 4 dias
  assert.strictEqual(g.dias, 4); assert.strictEqual(g.ate, "2026-12-11"); assert.strictEqual(g.alerta, false);
});
t("2 por dia: mesmo estoque cobre menos", () => {
  S.perfil.max_produto = 2; const [g] = estoqueVideos();
  // hoje 1 agendado + 1 pronto; amanhã 1 pronto falta 1 -> para em 1 dia
  assert.strictEqual(g.dias, 1); assert.strictEqual(g.texto, "só cobre hoje"); S.perfil.max_produto = 1;
});
t("max_produto 0 (sem limite) conta 1 por dia", () => { S.perfil.max_produto = 0; assert.strictEqual(porDiaProduto(), 1); S.perfil.max_produto = 1; });
t("agendado de hoje que já foi ao ar sai do estoque, mas cobre hoje", () => {
  S.vidsRec = [{ data: "2026-12-08", hora: "08:00:00", produto: "Vedo 80W (COB Portátil)", status: "agendado" }];
  S.est.apelidos.push(ap("vedo 80w cob portatil", "V", "Vedo 80W"));
  const [g] = estoqueVideos(); assert.strictEqual(g.agendados, 1); assert.strictEqual(g.disponivel, 3); assert.strictEqual(g.dias, 4);
});
t("só histórico de 14 dias, sem plano e sem estoque: aparece sem alerta", () => {
  S.est = { sync: syncOk(), apelidos: [ap("caneta bettdow", "C", "Caneta Bettdow")], arquivos: [] };
  S.vidsRec = [{ data: "2026-12-05", hora: "08:00:00", produto: "Caneta Bettdow", status: "postado" }];
  const [g] = estoqueVideos(); assert.strictEqual(g.disponivel, 0); assert.strictEqual(g.dias, 0); assert.strictEqual(g.texto, "acabou: nada para hoje"); assert.strictEqual(g.situacao, "historico"); assert.strictEqual(g.alerta, false); assert.strictEqual(g.postados, 1);
});
t("plano que já passou (rascunho de ontem) não conta como planejado", () => {
  S.vidsRec = [{ data: "2026-12-07", hora: "15:00:00", produto: "Caneta Bettdow", status: "rascunho" }];
  const [g] = estoqueVideos(); assert.strictEqual(g.planejado, false); assert.strictEqual(g.alerta, false);
});
t("publicação planejada hoje sem vídeo: alerta", () => {
  S.vidsRec = [{ data: "2026-12-08", hora: "21:00:00", produto: "Caneta Bettdow", status: "rascunho" }];
  const [g] = estoqueVideos(); assert.strictEqual(g.situacao, "planejado"); assert.strictEqual(g.alerta, true);
});
t("rascunho de hoje com horário que já passou não é planejado", () => {
  S.est.arquivos = []; S.vidsRec = [{ data: "2026-12-08", hora: "14:30:00", produto: "Caneta Bettdow", status: "rascunho" }];
  const [g] = estoqueVideos(); assert.strictEqual(g.planejado, false); assert.strictEqual(g.alerta, false);
});
t("planejado amanhã com estoque para 5 dias: sem alerta", () => {
  S.est.arquivos = [1, 2, 3, 4, 5].map((i) => arq(`Caneta Bettdow ${i}.mp4`, "agendar"));
  S.vidsRec = [{ data: "2026-12-09", hora: "09:00:00", produto: "Caneta Bettdow", status: "rascunho" }];
  const [g] = estoqueVideos(); assert.strictEqual(g.planejado, true); assert.strictEqual(g.dias, 5); assert.strictEqual(g.alerta, false);
});
t("com estoque baixo mas sem plano: sem alerta", () => {
  S.est.arquivos = [arq("Caneta Bettdow 1.mp4", "agendar")]; S.vidsRec = [];
  const [g] = estoqueVideos(); assert.strictEqual(g.situacao, "estoque"); assert.strictEqual(g.dias, 1); assert.strictEqual(g.alerta, false);
});
t("postado pelo celular (fora do painel) não muda a previsão", () => {
  S.est = { sync: syncOk(), apelidos: [ap("fone x55 plus tws", "F", "Fone X55")], arquivos: [1, 2, 3, 4].map((i) => arq(`Fone X55 Plus TWS teste ${i}.mp4`, "agendar")) };
  S.vidsRec = []; const [g] = estoqueVideos(); assert.strictEqual(g.dias, 4); assert.strictEqual(g.postados, 0); assert.strictEqual(g.alerta, false);
});
t("nome desconhecido não é agrupado nem alerta", () => {
  S.est = { sync: syncOk(), apelidos: [ap("vedo 80w", "V", "Vedo 80W")], arquivos: [arq("Vedo 80W 1.mp4", "agendar"), arq("Vedo 120W 1.mp4", "agendar"), arq("Garrafa Termica teste 1.mp4", "agendar")] };
  S.vidsRec = [{ data: "2026-12-07", hora: "08:00:00", produto: "Vedo Iluminadores Luz De Vídeo 120w", status: "postado" }];
  const l = estoqueVideos(), v = l.find((g) => g.chave === "V");
  assert.strictEqual(v.prontos, 1); assert.strictEqual(v.postados, 0, "120W não pode cair no 80W");
  assert.strictEqual(l.filter((g) => !g.vinculado).length, 2); assert.ok(l.filter((g) => !g.vinculado).every((g) => !g.alerta));
});
t("nome igual ao do extrato vincula sozinho pelo produto_id", () => {
  S.brutos = [{ produto_id: "123", produto: "Camiseta Básica Tech Daily Insider" }];
  S.est = { sync: syncOk(), apelidos: [], arquivos: [arq("Camiseta Básica Tech Daily Insider 1.mp4", "agendar")] }; S.vidsRec = [];
  const [g] = estoqueVideos(); assert.strictEqual(g.chave, "123"); assert.strictEqual(g.vinculado, true); S.brutos = [];
});
t("estoque desatualizado: 3 h avisa, 24 h sem alerta", () => {
  S.est = { sync: syncOk(5), apelidos: [ap("caneta bettdow", "C", "Caneta")], arquivos: [] }; S.vidsRec = [{ data: "2026-12-08", hora: "21:00:00", produto: "Caneta Bettdow", status: "rascunho" }];
  let x = situacaoEstoque(); assert.ok(x.velho && x.avisa); assert.strictEqual(estoqueVideos()[0].alerta, true);
  S.est.sync = syncOk(30); x = situacaoEstoque(); assert.ok(x.velho && !x.avisa); assert.strictEqual(estoqueVideos()[0].alerta, false);
});
t("falha depois da última boa: mostra a última boa e marca falhou", () => {
  S.est.sync = { ...syncOk(1), ultima_tentativa: new RealDate().toISOString(), ultimo_erro: "pasta não encontrada" };
  const x = situacaoEstoque(); assert.ok(x.ok && x.falhou);
});
t("buraco na agenda: para no primeiro dia sem vídeo", () => {
  S.est = { sync: syncOk(), apelidos: [ap("a", "A", "A")], arquivos: [arq("A 1.mp4", "agendados", "2026-12-08"), arq("A 2.mp4", "agendados", "2026-12-11")] }; S.vidsRec = [];
  const [g] = estoqueVideos(); assert.strictEqual(g.dias, 1); assert.strictEqual(g.agendados, 2);
});
t("mesmo nome com dois códigos do TikTok: uma linha só, no código vinculado", () => {
  const nome = "Softbox Globo Lantern Bowens Lanterna Balão Chines 65cm";
  S.brutos = [{ produto_id: "111", produto: "\uFFFC" + nome }, { produto_id: "222", produto: nome }, { produto_id: "333", produto: "Softbox Globo Balão Chines Greika 65cm" }];
  S.est = { sync: syncOk(), apelidos: [ap("balao chines softbox 65cm", "222", nome)], arquivos: [1, 2, 3, 4, 5].map((i) => arq(`Balao Chines Softbox 65cm teste ${i}.mp4`, "agendar")).concat(arq("Balao Chines Softbox 65cm teste 6.mp4", "agendados", "2026-12-09")) };
  S.vidsRec = [{ data: "2026-12-09", hora: "12:00:00", produto: nome, status: "agendado" }, { data: "2026-12-07", hora: "12:00:00", produto: nome, status: "postado" }];
  const l = estoqueVideos(); assert.strictEqual(l.length, 1); const [g] = l;
  assert.strictEqual(g.chave, "222"); assert.strictEqual(g.nome, nome); assert.strictEqual(g.prontos, 5); assert.strictEqual(g.agendados, 1); assert.strictEqual(g.postados, 1); assert.strictEqual(g.alerta, false);
  S.vidsRec.push({ data: "2026-12-07", hora: "15:00:00", produto: "Softbox Globo Balão Chines Greika 65cm", status: "postado" });
  assert.strictEqual(estoqueVideos().length, 2, "produto parecido com outro nome continua separado");
});
t("mesmo nome sem vínculo: junta e tira o caractere invisível do nome", () => {
  S.est.apelidos = []; S.vidsRec = [{ data: "2026-12-09", hora: "12:00:00", produto: "Softbox Globo Lantern Bowens Lanterna Balão Chines 65cm", status: "agendado" }]; S.est.arquivos = [];
  const l = estoqueVideos(); assert.strictEqual(l.length, 1); assert.ok(!l[0].nome.includes("\uFFFC"));
});
t("dois códigos vinculados com nomes diferentes seguem separados", () => {
  S.brutos = [{ produto_id: "1", produto: "Luz Tubular" }, { produto_id: "2", produto: "Luz Tubular" }];
  S.est = { sync: syncOk(), apelidos: [ap("luz 12", "1", "Luz 12"), ap("luz 50", "2", "Luz 50")], arquivos: [arq("Luz 12 1.mp4", "agendar"), arq("Luz 50 1.mp4", "agendar")] }; S.vidsRec = [];
  assert.strictEqual(estoqueVideos().length, 2); S.brutos = [];
});
{
  const c2 = (x) => ({ ...x, conta: "c2" }), sy = (conta, h = 0.5) => ({ ...syncOk(h), conta });
  const monta = () => { CONTAS = [{ id: "c2", nome: "@extra" }]; S.brutos = [];
    S.est = { syncs: [sy(""), sy("c2")], apelidos: [ap("vedo 80w", "V", "Vedo 80W"), ap("fone", "F", "Fone")],
      arquivos: [1, 2, 3, 4, 5].map((i) => arq(`Vedo 80W ${i}.mp4`, "agendar")).concat(c2(arq("Vedo 80W 1.mp4", "agendar")), c2(arq("Fone 1.mp4", "agendar"))) };
    S.vidsRec = [{ data: "2026-12-09", hora: "09:00:00", produto: "Vedo 80W", status: "agendado", conta: "" }, { data: "2026-12-09", hora: "09:00:00", produto: "Vedo 80W", status: "agendado", conta: "c2" }]; };
  t("cada perfil vê só os arquivos dele", () => {
    monta(); S.conta = ""; let l = estoqueVideos(); assert.strictEqual(l.length, 1); assert.strictEqual(l[0].prontos, 5); assert.strictEqual(l[0].alerta, false);
    S.conta = "c2"; l = estoqueVideos(); assert.deepStrictEqual(l.map((g) => [g.chave, g.prontos]).sort(), [["F", 1], ["V", 1]]); assert.strictEqual(l.find((g) => g.chave === "V").alerta, true);
  });
  t("Todos: soma os vídeos e mostra o perfil que acaba primeiro", () => {
    monta(); S.conta = "*"; const v = estoqueVideos().find((g) => g.chave === "V");
    assert.strictEqual(v.prontos, 6); assert.strictEqual(v.dias, 1); assert.strictEqual(v.texto, "@extra: só cobre hoje"); assert.strictEqual(v.alerta, true); assert.strictEqual(v.pior.prontos, 1);
  });
  t("banco antigo (sem conta): principal igual, perfil extra espera a leitura", () => {
    monta(); S.est.syncs = [syncOk()]; S.est.arquivos = S.est.arquivos.filter((a) => !a.conta); S.conta = ""; assert.strictEqual(estoqueVideos()[0].prontos, 5);
    S.conta = "c2"; assert.deepStrictEqual(estoqueVideos(), []); assert.strictEqual(situacaoEstoque().motivo, "nunca"); S.conta = "*"; assert.strictEqual(estoqueVideos()[0].prontos, 5);
  });
  t("falha num perfil não derruba o outro", () => {
    monta(); S.est.syncs[1] = { ...sy("c2", 2), ultima_tentativa: new RealDate(Date.now()).toISOString(), ultimo_erro: "pasta não encontrada" };
    S.conta = ""; assert.strictEqual(situacaoEstoque().falhou, false); S.conta = "c2"; assert.strictEqual(situacaoEstoque().falhou, true); S.conta = "*"; assert.strictEqual(situacaoEstoque().ruim.conta, "c2"); assert.strictEqual(estoqueVideos().find((g) => g.chave === "V").prontos, 6);
    CONTAS = []; S.conta = "";
  });
  const D = eval(corte("  function virouDia() {", "  function conferirDia()") + "\n;({ virouDia })");
  t("virada do dia: hoje acompanha, dia escolhido na mão fica", () => {
    S.diaRef = S.diaVideos = "2026-12-08"; assert.strictEqual(D.virouDia(), false); HOJE = "2026-12-09"; assert.strictEqual(D.virouDia(), true); assert.strictEqual(S.diaVideos, "2026-12-09");
    S.diaVideos = "2026-12-05"; HOJE = "2026-12-10"; D.virouDia(); assert.strictEqual(S.diaVideos, "2026-12-05"); assert.strictEqual(S.diaRef, "2026-12-10"); HOJE = "2026-12-08";
  });
}
{
  const A = eval(corte("  const diasEntre = (a, b)", "  // Amostra: vídeos postados desde que chegou") + "\n;({ emTeste, prazoNaVolta, textoPrazoParado })");
  t("amostra esgotada: prazo para e volta com os mesmos dias", () => {
    const a = { decisao: "testando", prazo_postar: "2026-12-28", esgotada_em: "2026-12-18" };
    assert.strictEqual(A.emTeste(a), false); assert.ok(A.textoPrazoParado(a).includes("faltam 10 dias"));
    assert.strictEqual(A.prazoNaVolta(a, "2027-01-05"), "2027-01-15"); assert.strictEqual(A.prazoNaVolta(a, "2026-12-18"), "2026-12-28");
    assert.strictEqual(A.prazoNaVolta({ ...a, prazo_postar: null }, "2027-01-05"), null); assert.ok(A.textoPrazoParado({ ...a, prazo_postar: "2026-12-16" }).includes("2 dias atrasada"));
  });
}
console.log(`\n${n} testes passaram`);
