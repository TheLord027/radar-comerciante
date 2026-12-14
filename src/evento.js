// ======================= modo "gravar ao arrastar" =======================
// Quando a carga é conhecida, um som novo dispara uma gravação de 1,5 s; depois a gravação inteira
// é comparada só com os sons que podem sair daquela carga.
const EV_ANTES = 0.3, EV_DEPOIS = 1.2, EV_N = Math.round(4 * SR);
function corrTodos(clip, permitidos) {
  const spec = espectro(clip);
  const col = new Float32Array(spec.F);
  for (let b = 0; b < B; b++) {
    for (let f = 0; f < spec.F; f++) col[f] = spec.d[f * B + b];
    const md = mediana(col);
    for (let f = 0; f < spec.F; f++) { const i = f * B + b; spec.d[i] = Math.max(spec.d[i] - md, 0); }
  }
  const melhor = new Map();
  for (const t of modelos) {
    if (permitidos && !permitidos.has(t.sid)) continue;
    const [s] = Comparador.prototype.nota(t, spec, 100000);
    if (!melhor.has(t.sid) || s > melhor.get(t.sid)) melhor.set(t.sid, s);
  }
  return [...melhor].map(([sid, nota]) => ({sid, nota})).sort((a, b) => b.nota - a.nota);
}
// decide o som a partir das notas (fp = fingerprint, co = espectro). n = quantas gravações somadas
function decidir(fp, co, permitidos, n = 1) {
  const a = fp[0], b = fp[1] || {nota: 0, votos: 0};
  const c1 = co[0], c2 = co[1] || {nota: 0};
  if (a && a.votos >= 4 && a.nota >= Math.max(0.06, S.rigorFp * 0.6) && a.nota >= b.nota * 1.5) return {sid: a.sid, nota: Math.min(1, a.nota / n), metodo: n > 1 ? "pegar + soltar (fingerprint)" : "gravação (fingerprint)"};
  if (c1 && c1.nota >= 0.6 && c1.nota - c2.nota >= 0.05) return {sid: c1.sid, nota: c1.nota, metodo: n > 1 ? "pegar + soltar (espectro)" : "gravação (espectro)"};
  if (permitidos && permitidos.size === 1 && (a || c1)) return {sid: [...permitidos][0], nota: (a || c1).nota / n, metodo: "gravação (único possível)"};
  return null;
}
// soma as notas de várias gravações da mesma carga (o som de pegar + o de soltar)
function somar(lsFp, lsCo) {
  const fp = new Map(), co = new Map();
  for (const l of lsFp) for (const x of l) { const m = fp.get(x.sid) || {sid: x.sid, nota: 0, votos: 0}; m.nota += x.nota; m.votos += x.votos; fp.set(x.sid, m); }
  for (const l of lsCo) for (const x of l) { const m = co.get(x.sid) || {sid: x.sid, nota: 0}; m.nota += x.nota / lsCo.length; co.set(x.sid, m); }
  return [[...fp.values()].sort((a, b) => b.nota - a.nota), [...co.values()].sort((a, b) => b.nota - a.nota)];
}
// a carga do último evento continua valendo por 2,5 s, para o som de soltar (só uma vez)
let ultEvento = null;
function cargaDoEvento(agora) {
  return ultEvento && agora - ultEvento.t < 2.5 && ultEvento.n === 1 ? ultEvento : null;
}
function analisarEvento(clip, permitidos, ev = null) {
  const fp = impressoes.comparar(clip, permitidos), co = corrTodos(clip, permitidos);
  let r = decidir(fp, co, permitidos);
  const agora = performance.now() / 1000;
  const mesma = ev && ultEvento && ultEvento.n === 1 && agora - ultEvento.t < 4 && ultEvento.c === ev.cx && ultEvento.ctx === ev.ctx;
  if (mesma) {
    // segundo som da mesma carga: junta com o primeiro
    const [sf, sc] = somar([ultEvento.fp, fp], [ultEvento.co, co]);
    const r2 = decidir(sf, sc, permitidos, 2);
    if (r2 && (!r || r2.sid !== r.sid || !ultEvento.r)) r = r2;
    ultEvento.n = 2; ultEvento.t = agora;
  } else if (ev) ultEvento = {c: ev.cx, ctx: ev.ctx, fp, co, r, n: 1, t: agora};
  return {r, fp: fp.slice(0, 3), co: co.slice(0, 3)};
}
// gravações guardadas para baixar
const GRAVACOES = [];
function wav(clip) {
  const n = clip.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, SR, true); v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, clip[i])) * 32767, true);
  return new Blob([buf], {type: "audio/wav"});
}
function guardarGravacao(clip, res, ev = null) {
  const d = new Date(), hh = d.toTimeString().slice(0, 8).replace(/:/g, "");
  const ctx = ev ? ev.ctx : S;
  const tipo = ctx.tipo != null ? TIPOS[ctx.tipo].replace(/\s/g, "") : "SemCarga";
  const tam = ctx.tam ? "_" + ctx.tam.join("x") : "";
  const palpite = res.r ? "som" + res.r.sid : "naoReconheci";
  const nome = `${hh}_${tipo}_${ctx.preco || 0}${tam}_${palpite}.wav`;
  GRAVACOES.unshift({nome, url: URL.createObjectURL(wav(clip)), res, clip, ctx, cx: ev ? ev.cx : null, real: null});
  while (GRAVACOES.length > 15) URL.revokeObjectURL(GRAVACOES.pop().url);
  desenharGravacoes();
}
// sons que podiam sair da carga da gravação (para a pessoa dizer qual era)
function opcoesSom(ctx) {
  const por = new Map();
  for (const [i, p] of lista(possiveis(ctx), i => !(S.sem1x1 && e1x1(i)))) {
    const o = por.get(i.soundId) || {sid: i.soundId, p: 0, nomes: []};
    o.p += p; o.nomes.push(nomeItem(i)); por.set(i.soundId, o);
  }
  return [...por.values()].sort((a, b) => b.p - a.p);
}
function desenharGravacoes() {
  const el = $("grav"); if (!el) return;
  el.innerHTML = GRAVACOES.length ? GRAVACOES.map((g, k) => {
    const top = g.res.r ? calcular(g.res.r.sid, g.res.r.nota, g.ctx).lista[0] : null;
    const ops = opcoesSom(g.ctx);
    const sel = g.real != null ? g.real : (g.res.r ? g.res.r.sid : "");
    const ensinar = g.real != null ? `<span class="ok-tag">aprendido</span>` :
      `<select data-k="${k}" class="gsel"><option value="">Qual item veio?</option>${ops.map(o => `<option value="${o.sid}" ${o.sid === sel ? "selected" : ""}>${o.nomes.slice(0, 3).join(", ")}${o.nomes.length > 3 ? "…" : ""}</option>`).join("")}</select> <button class="btn gens" data-k="${k}">Ensinar</button>`;
    return `<div><a class="btn" href="${g.url}" download="${g.nome}">Baixar</a> ${g.nome.slice(0, 6).replace(/(\d\d)(\d\d)(\d\d)/, "$1:$2:$3")} · ${g.res.r ? `<b>${top ? nomeItem(top[0]) : "som " + g.res.r.sid}</b>` : "<b>não reconheci</b>"} <span class="muted">(fp: ${g.res.fp.map(x => x.sid + " " + Math.round(x.nota * 100)).join(", ") || "-"})</span><div class="gens-l">${ensinar}</div></div>`;
  }).join("") : "<div>Nenhuma ainda.</div>";
  for (const b of el.querySelectorAll(".gens")) b.onclick = () => {
    const k = +b.dataset.k, g = GRAVACOES[k], v = el.querySelector(`.gsel[data-k="${k}"]`).value;
    if (!g || v === "") return;
    ensinarGravacao(g, +v);
  };
  const n = $("aprn"); if (n) n.textContent = APRENDIDOS.length ? `${APRENDIDOS.length} ${APRENDIDOS.length > 1 ? "sons aprendidos" : "som aprendido"} do seu jogo.` : "Nenhum som aprendido ainda.";
}

// ---------- sons aprendidos: gravações reais do jogo que a pessoa confirmou (ficam salvas neste navegador) ----------
const APRENDIDOS = [];
function bancoAprendidos() {
  return new Promise((ok, erro) => {
    const r = indexedDB.open("radar-merchant", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("aprendidos", {keyPath: "id", autoIncrement: true});
    r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error);
  });
}
async function carregarAprendidos() {
  try {
    const db = await bancoAprendidos();
    const todos = await new Promise((ok, erro) => { const q = db.transaction("aprendidos").objectStore("aprendidos").getAll(); q.onsuccess = () => ok(q.result); q.onerror = () => erro(q.error); });
    for (const a of todos) usarAprendido(a.sid, Float32Array.from(new Int16Array(a.pcm), v => v / 32767));
  } catch (e) { console.warn("sons aprendidos não carregaram", e); }
  desenharGravacoes();
}
function usarAprendido(sid, clip) {
  const a = cortarSilencio(clip);
  if (a.length < N_FFT * 2) return;
  impressoes.adicionar(sid, "aprendido " + sid, a);
  modelos.push(new Modelo(sid, "real", a, "aprendido " + sid));
  APRENDIDOS.push(sid);
}
async function ensinarGravacao(g, sid) {
  g.real = sid;
  g.nome = g.nome.replace(/\.wav$/, `_real-som${sid}.wav`);
  usarAprendido(sid, g.clip);
  // a carga no mapa passa a mostrar o item certo
  if (g.cx) { g.cx.itens = calcular(sid, 1, g.ctx).lista.slice(0, 4); g.cx.som = sid; Visao.marcar(g.cx); }
  desenharGravacoes();
  try {
    const db = await bancoAprendidos(), pcm = new Int16Array(g.clip.length);
    for (let i = 0; i < pcm.length; i++) pcm[i] = Math.max(-1, Math.min(1, g.clip[i])) * 32767;
    db.transaction("aprendidos", "readwrite").objectStore("aprendidos").add({sid, pcm: pcm.buffer, quando: Date.now()});
  } catch (e) { console.warn("não salvei o som aprendido", e); }
}
async function apagarAprendidos() {
  if (!APRENDIDOS.length) return;
  try { const db = await bancoAprendidos(); db.transaction("aprendidos", "readwrite").objectStore("aprendidos").clear(); } catch (e) {}
  location.reload();
}
function baixarTodas() {
  GRAVACOES.forEach((g, k) => setTimeout(() => { const a = document.createElement("a"); a.href = g.url; a.download = g.nome; document.body.appendChild(a); a.click(); a.remove(); }, k * 300));
}

// ---------- escuta contínua ----------
// carga e itens possíveis num momento (t em segundos de performance.now): a carga com o mouse em cima naquela hora
function contextoEm(t) {
  const c = Visao.caixaEm(t * 1000);
  let ctx = {tipo: S.tipo, preco: S.preco, tam: S.tam};
  if (c) {
    const id = c.tipo ? TIPO_ID[c.tipo] : null;
    ctx = {tipo: id != null ? id : null, preco: id != null ? c.preco : null, tam: [c.cols, c.rows]};
    if (ctx.tipo == null && S.tipo != null && !S.tam) ctx = {tipo: S.tipo, preco: S.preco, tam: ctx.tam};
  }
  return {cx: c, ctx, perm: permitidosDe(ctx)};
}
const QUASE = [], PASSOS = {n: 0, t0: performance.now()};
// último som claro que não bateu com nenhum item (carga com o mouse em cima): a janela mostra "Som não reconhecido"
const NAOREC = {hora: 0};
class Escuta {
  constructor() { this.ult = new Map(); this.ultT = -9; this.ultNota = 0; this.ultInfo = null; }
  // devolve um evento ({res, info, clip}) assim que o som bate (sem esperar o som acabar), ou null
  passo(agora, janela, pegarCtx) {
    // silêncio: nem compara
    let mx = 0; for (let i = 0; i < janela.length; i += 4) { const v = Math.abs(janela[i]); if (v > mx) mx = v; }
    if (mx < 3e-4) return null;
    const perto = agora - this.ultT < 0.35;
    const info = perto && this.ultInfo ? this.ultInfo : pegarCtx(agora - 0.2);
    const perm = info.perm && info.perm.size ? info.perm : null;
    // regra normal, ou: som baixo/gravação comprimida (nota baixa) mas com muitos votos e bem na frente do segundo
    const avaliar = (fp, minV) => {
      const a = fp[0], b = fp[1] || {nota: 0, votos: 0};
      const forte = !!a && a.nota >= S.rigorFp && a.votos >= minV && a.nota >= b.nota * 1.6;
      const baixo = !!a && a.votos >= 24 && a.nota >= S.rigorFp * 0.5 && a.nota >= b.nota * 1.9 && a.votos >= b.votos * 4;
      // chuva/barulho no jogo: o som do item chega com menos picos (nota baixa), mas ainda muito na frente do 2º.
      // Vale se muitos votos, bem mais que o 2º, e repetir em duas comparações seguidas
      const fraco = !!a && a.votos >= (minV === 8 ? 10 : 12) && a.nota >= S.rigorFp * 0.4 && a.votos >= Math.max(1, b.votos) * 5 && a.nota >= b.nota * 1.4;
      // som bem forte (nota alta, muitos votos), mas um 2º som "largo" chega perto (ex.: som 10 nota 49 x som 17 nota 34):
      // vale se repetir em duas comparações seguidas
      const claro = !!a && a.nota >= S.rigorFp * 2.5 && a.votos >= 30 && a.nota >= b.nota * 1.2;
      return {fp, a, b, forte, baixo, fraco, claro};
    };
    const t0 = performance.now(), votos = impressoes.votar(janela);
    let v = avaliar(impressoes.melhores(votos, perm), perm ? 8 : 12);
    // a carga lida pode estar errada (mouse em outra carga, tipo/preço lido errado): aí os sons dela não batem.
    // Compara com todos os sons, com a regra mais rígida, para não perder um som claro por causa disso.
    if (perm && !v.forte && !v.baixo) { const v2 = avaliar(impressoes.melhores(votos, null), 12); if (v2.forte || v2.baixo) v = v2; }
    PASSOS.ms = (PASSOS.ms || 0) * 0.9 + (performance.now() - t0) * 0.1;
    if (!v.forte && !v.baixo && v.claro) {
      const ant = this.claroAnt;
      this.claroAnt = {sid: v.a.sid, t: agora};
      if (ant && ant.sid === v.a.sid && agora - ant.t < 0.4) v.baixo = true;
    } else if (!v.claro) this.claroAnt = null;
    if (!v.forte && !v.baixo && v.fraco) {
      const ant = this.fracoAnt;
      this.fracoAnt = {sid: v.a.sid, t: agora};
      if (ant && ant.sid === v.a.sid && agora - ant.t < 0.4) v.baixo = true;
    } else if (!v.fraco) this.fracoAnt = null;
    const {fp, a, b, forte, baixo} = v;
    // quase bateu: guarda para o Diagnóstico (assim dá para ver por que um som não foi reconhecido no seu PC)
    if (!forte && !baixo && a && a.votos >= 5) {
      QUASE.push(`${new Date().toLocaleTimeString("pt-BR")} som ${a.sid} nota ${Math.round(a.nota * 100)} votos ${a.votos} · 2º som ${b.sid || "-"} nota ${Math.round(b.nota * 100)} votos ${b.votos} · carga ${info.cx ? info.cx.cols + "x" + info.cx.rows + " " + (info.cx.tipo || "?") + " " + (info.cx.preco || "?") : "-"} · volume ${mx.toFixed(3)}`);
      if (QUASE.length > 80) QUASE.shift();
      if (info.cx && a.votos >= 10) { NAOREC.hora = Date.now(); NAOREC.nota = a.nota; NAOREC.votos = a.votos; }
    }
    PASSOS.n++;
    if (!forte && !baixo) return null;
    // resto do mesmo som, ou o som de soltar (vem uns 2-3 s depois do de pegar, e o mouse já está em outro lugar)
    // (só ignora se for a MESMA carga; outra carga com o mesmo som conta normalmente)
    const u = this.ult.get(a.sid);
    if (u && (agora - u.t < 0.9 || (agora - u.t < 4.5 && u.cx === info.cx))) { if (agora - u.t >= 0.9 && !u.solto) { u.solto = true; u.soltoT = agora; } return null; }
    // o som de soltar continua tocando e o mouse já foi para a carga do lado: ainda é o mesmo som
    if (u && u.solto && agora - u.soltoT < 0.9 && !(Visao.ultimaPega > u.soltoT * 1000)) return null;
    // logo depois de um resultado, outro som só vale se for bem mais forte (aí corrige a mesma carga)
    if (perto && a.nota < this.ultNota * 1.3) return null;
    // ARRASTO: o mesmo som de novo logo depois, mas em OUTRA carga, sem um arrasto novo no meio = o som de soltar da mesma carga. Quem foi pega
    // é a carga onde ela foi solta (no pegar o mouse ainda podia estar marcado na carga do lado): o item vai para esta,
    // e a outra volta a ser como era
    const moveDe = u && !u.solto && !u.par && u.cx && info.cx && u.cx !== info.cx && agora - u.t < 3.2 && !(Visao.ultimaPega > u.t * 1000 + 400) ? u.cx : null;
    this.ult.set(a.sid, {t: agora, cx: info.cx, par: !!moveDe}); this.ultT = agora; this.ultNota = a.nota; this.ultInfo = info;
    const regra = forte ? "forte" : v.fraco && !(a.votos >= 24 && a.nota >= S.rigorFp * 0.5) ? "fraco" : "baixo";
    return {res: {r: {sid: a.sid, nota: a.nota, votos: a.votos, regra, metodo: "fingerprint"}, fp: fp.slice(0, 3), co: []}, info, clip: janela.slice(), correcao: perto, moveDe};
  }
}

// ---------- pasta de erros: o site salva sozinho os erros e diagnósticos numa pasta do PC ----------
let PASTA = null;
const LOG_ERROS = [];
async function pastaGuardada() {
  try {
    const db = await new Promise((ok, erro) => { const r = indexedDB.open("radar-pasta", 1); r.onupgradeneeded = () => r.result.createObjectStore("p"); r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error); });
    return {db, get: () => new Promise(ok => { const q = db.transaction("p").objectStore("p").get("erros"); q.onsuccess = () => ok(q.result || null); q.onerror = () => ok(null); }),
            set: h => db.transaction("p", "readwrite").objectStore("p").put(h, "erros")};
  } catch (e) { return null; }
}
async function escolherPasta() {
  if (!window.showDirectoryPicker) { alertaPasta("Este navegador não deixa escolher pasta. Use Chrome ou Edge."); return; }
  try {
    const g = await pastaGuardada(), velho = g && await g.get();
    if (velho && await velho.requestPermission({mode: "readwrite"}) === "granted") PASTA = velho;
    else { PASTA = await window.showDirectoryPicker({id: "radar-erros", mode: "readwrite", startIn: "desktop"}); if (g) g.set(PASTA); }
    mostrarPasta();
    if (LOG_ERROS.length) salvarLog();
  } catch (e) { if (e.name !== "AbortError") alertaPasta("Não consegui usar a pasta: " + e.message); }
}
async function iniciarPasta() {
  const g = await pastaGuardada(), h = g && await g.get();
  if (h) { try { if (await h.queryPermission({mode: "readwrite"}) === "granted") PASTA = h; } catch (e) {} }
  mostrarPasta(h);
}
function mostrarPasta(h) {
  const el = $("pastast"), bt = $("pastabtn"); if (!el) return;
  if (PASTA) { el.textContent = `Salvando erros em: ${PASTA.name}`; bt.textContent = "Trocar pasta"; }
  else if (h) { el.textContent = `Clique para reativar a pasta "${h.name}" (o navegador pede de novo a cada vez que abre o site).`; bt.textContent = "Reativar pasta de erros"; }
  else { el.textContent = "Nenhuma pasta escolhida: os erros vão para Downloads quando você clicar em Diagnóstico."; bt.textContent = "Escolher pasta de erros"; }
}
function alertaPasta(t) { const el = $("pastast"); if (el) el.textContent = t; }
// salva um arquivo na pasta de erros (ou baixa, se não tiver pasta). auto=true: não baixa (só salva se tiver pasta)
async function salvarArquivo(nome, blob, auto = false) {
  if (PASTA) {
    try { const f = await PASTA.getFileHandle(nome, {create: true}), w = await f.createWritable(); await w.write(blob); await w.close(); return true; }
    catch (e) { console.warn("pasta de erros", e); }
  }
  if (auto) return false;
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = nome; document.body.appendChild(a); a.click(); a.remove();
  return true;
}
function registrarErro(t) {
  LOG_ERROS.push(new Date().toLocaleString("pt-BR") + "  " + t);
  if (LOG_ERROS.length > 300) LOG_ERROS.shift();
  salvarLog();
}
let logTimer = null;
function salvarLog() {
  clearTimeout(logTimer);
  logTimer = setTimeout(() => salvarArquivo("erros_" + new Date().toISOString().slice(0, 10) + ".txt", new Blob([LOG_ERROS.join("\r\n") + "\r\n"], {type: "text/plain"}), true), 500);
}
window.addEventListener("error", e => registrarErro(`ERRO: ${e.message} (${(e.filename || "").split("/").pop()}:${e.lineno})`));
window.addEventListener("unhandledrejection", e => registrarErro(`ERRO: ${e.reason && (e.reason.message || e.reason)}`));
