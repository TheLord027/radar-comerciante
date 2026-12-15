// ======================= visão: mapa do Comerciante a partir da imagem da janela =======================
// Usa a imagem da janela compartilhada (a mesma do som). Acha o grid (grade.js), lê o balão da carga
// com OCR (Tesseract, no navegador) e desenha uma cópia do grid aqui e na janela flutuante.
const OCR_JS = (window.RADAR_OCR && RADAR_OCR.js) || "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
const CURTO = {"Mystery Cargo":"Carga","Uncommon Mystery Cargo":"Carga","Rare Mystery Cargo":"Carga","Military Items":"Mil.","Uncommon Military Items":"Mil.",
  "Computer Parts":"PC","Medical Supplies":"Med","Rare Medical Supplies":"Med","Collectibles":"Colec.","Uncommon Collectibles":"Colec.","Rare Collectibles":"Colec.",
  "Electronics":"Eletr.","Instruments":"Instr.","Flammables":"Infl.","Building Materials":"Constr.","Energy Items":"Energ.","Tools":"Ferr.","Household Items":"Dom.","Paper":"Papel"};
const TIPO_ID = {}; for (const t of DADOS.types) TIPO_ID[t.name] = t.id;
const PRECOS = new Set(DADOS.pools.map(p => p.price));
const APELIDOS = Object.assign({}, ...DADOS.types.map(t => ({[t.name]: t.name})), DADOS.apelidos);
const normTxt = t => t.toLowerCase().normalize("NFKD").replace(/[^a-z]/g, "");
function parecido(a, b) {
  // 0..1 (1 - distância de edição / tamanho)
  const m = a.length, n = b.length; if (!m || !n) return 0;
  let prev = Array.from({length: n + 1}, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[n] / Math.max(m, n);
}
function acharTipo(texto) {
  // tipo de carga (nome em inglês do site) a partir do texto lido (português ou inglês, com erros de leitura)
  const t = normTxt(texto); if (t.length < 5) return null;
  let melhor = null, nota = 0, tam = 0;
  for (const [ap, nome] of Object.entries(APELIDOS)) {
    const n = normTxt(ap), r = parecido(t, n);
    if (r > nota + 0.02 || (Math.abs(r - nota) <= 0.02 && n.length > tam)) { melhor = nome; nota = r; tam = n.length; }
  }
  return nota >= (t.length >= 15 ? 0.72 : 0.78) ? melhor : null;
}
const caixaExiste = (tipo, preco) => DADOS.pools.some(p => TIPOS[p.typeId] === tipo && p.price === preco);

function usarCaixa(tipoNome, preco, tam = null) {
  // escolhe a carga nas listas (como se a pessoa tivesse escolhido). tam = [colunas, linhas] da carga no grid
  const id = tipoNome != null ? TIPO_ID[tipoNome] : null;
  if (tipoNome != null && id == null) return;
  const t = tam ? tam.join("x") : "", ta = S.tam ? S.tam.join("x") : "";
  if (S.tipo === id && S.preco === preco && t === ta) return;
  S.tipo = id; S.preco = preco; S.tam = tam;
  desenharCaixas(); atualizarPermitidos(); mostrar();
}
// preço da carga quando só existe um possível (tipo + tamanho + mapa/modo): não precisa ler o balão
function precoUnico(tipoNome, cols, rows) {
  const id = TIPO_ID[tipoNome], pr = new Set();
  for (const p of DADOS.pools) {
    if (p.profile !== perfil() || p.typeId !== id) continue;
    if (p.items.some(x => { const i = ITENS[x.id]; return i && cabeNoTamanho(i, cols, rows); })) pr.add(p.price);
  }
  return pr.size === 1 ? [...pr][0] : null;
}

const Visao = (() => {
  const mapa = new Grade.Mapa();
  let video = null, timer = null, cv = null, cx2 = null;
  let worker = null, ocrCarregando = false, ocrOcupado = false, ocrFalhou = false;
  let balao = null;          // {x0,y0,x1,y1,t} último balão lido (coordenadas da tela)
  let mouse = null;          // posição estimada do mouse pelo balão
  let hover = null;          // {c, t} carga com o mouse em cima
  let pendente = null;       // balão lido cuja carga ainda não está no mapa
  let pip = null;            // janela flutuante
  let ultArrasto = 0, arrAnt = false;
  const PEGAS = [];          // começo de cada arrasto: {c: carga pega, t}
  let pedido = null;         // {c, quando, tent} ler o balão desta carga
  let hoverRealce = 0;       // quando a carga em cima foi achada pelo realce (clareada)
  let status = "";

  function setStatus(t) { status = t; const el = $("mapast"); if (el) el.textContent = t; desenhar(); }

  async function criarWorker() {
    const op = {};
    if (window.RADAR_OCR) { if (RADAR_OCR.worker) op.workerPath = RADAR_OCR.worker; if (RADAR_OCR.core) op.corePath = RADAR_OCR.core; if (RADAR_OCR.lang) op.langPath = RADAR_OCR.lang; }
    return Tesseract.createWorker("por", 1, op);
  }
  // dois leitores: um só para o balão (rápido, área pequena) e outro para os nomes das cargas (grid inteiro)
  let worker2 = null, ocr2Ocupado = false;
  async function carregarOcr() {
    if (worker || ocrCarregando || ocrFalhou) return;
    ocrCarregando = true;
    try {
      if (!window.Tesseract) await new Promise((ok, erro) => { const s = document.createElement("script"); s.src = OCR_JS; s.onload = ok; s.onerror = erro; document.head.appendChild(s); });
      worker = await criarWorker();
      worker2 = await criarWorker();
    } catch (e) {
      ocrFalhou = true; console.warn("OCR não carregou", e);
      setStatus("Não consegui carregar a leitura de texto (precisa de internet). O mapa funciona, mas escolha a carga nas listas.");
    } finally { ocrCarregando = false; }
  }

  function iniciar(stream) {
    const vt = stream.getVideoTracks()[0];
    if (!vt) { setStatus("Sem imagem da janela: o mapa não funciona, mas o som sim."); return; }
    video = document.createElement("video");
    video.muted = true; video.playsInline = true; video.srcObject = new MediaStream([vt]);
    video.play().catch(() => {});
    cv = document.createElement("canvas"); cx2 = cv.getContext("2d", {willReadFrequently: true});
    carregarOcr();
    setStatus("Procurando o Comerciante na tela...");
    timer = intervalo(ciclo, 150);
  }
  function parar() { pararIntervalo(timer); timer = null; if (video) video.srcObject = null; video = null; ant = null; }

  const ALT_MAX = 1080;
  let ocupadoCiclo = false;
  function ciclo() {
    if (ocupadoCiclo || !video || video.readyState < 2 || !video.videoWidth) return;
    ocupadoCiclo = true;
    try {
      // a grade e o realce rodam numa cópia menor (até 1080 px de altura: em tela cheia a célula fica com 64 px, o tamanho mais testado): em 1440p/4K o quadro
      // inteiro levava ~150 ms e travava a página (o som ficava sem ser analisado). O OCR e as fotos usam o vídeo inteiro.
      const k = Math.min(1, ALT_MAX / video.videoHeight);
      const w = Math.round(video.videoWidth * k), h = Math.round(video.videoHeight * k);
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      cx2.drawImage(video, 0, 0, w, h);
      processar(cv);
    } finally { ocupadoCiclo = false; }
  }

  function cinza(id) {
    const d = id.data, n = id.width * id.height, g = new Uint8Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (d[j] * 299 + d[j + 1] * 587 + d[j + 2] * 114) / 1000;
    return {w: id.width, h: id.height, d: g};
  }

  let ant = null, ultLabels = 0, regMudou = null, ultTroca = 0, tempoQuadro = 0, ultRz = null;
  // diário para o botão Diagnóstico
  const DIARIO = [];
  function anotar(t) { DIARIO.push(new Date().toTimeString().slice(0, 8) + "." + String(Date.now() % 1000).padStart(3, "0") + " " + t); if (DIARIO.length > 200) DIARIO.shift(); }
  // um quadro da janela do jogo (canvas)
  function processar(src) {
    const id = src.getContext("2d", {willReadFrequently: true}).getImageData(0, 0, src.width, src.height);
    const img = cinza(id), agora = performance.now();
    const bal = balao && agora - balao.t < 1500 ? balao : null;
    let r = null;
    Grade.pEsperado = 64 * img.h / 1080;
    const sem = (mouse && agora - mouse.t < 2500) ? [mouse.x, mouse.y] : mapa.semente();
    if (sem) r = Grade.mapearGrade(img, Math.round(sem[0]), Math.round(sem[1]), bal);
    if (!r || r.caixas.filter(Grade.tamOk).length < 3) r = Grade.procurarGrade(img, bal);
    // casa vermelha = o jogo mostrando "não cabe aqui" enquanto você arrasta: não é carga nova
    if (r) r.caixas = r.caixas.filter(c => !vermelha(id, c, 0.4));
    mapa.atualizar(r ? mesclarCor(id, r.caixas, r.p) : [], r ? r.p : 64);
    // a tela de venda abre por cima do armazém, que também tem grade (o radar pode achar que é o comerciante): olha sempre
    verVenda(src, id, agora);
    verArmazem(src, id, img, agora);
    if (!mapa.visivel) { ant = null; if (status !== "Procurando o Comerciante na tela...") setStatus("Procurando o Comerciante na tela..."); return; }
    resolverHover();
    // carga com o mouse em cima: o jogo clareia o fundo dela. Achar isso é instantâneo (não precisa de OCR)
    const vis = mapa.caixas.map(c => [c, mapa.naTela(c)]).filter(([, b]) => b.y >= 0 && b.y + b.h <= img.h);
    // cargas reveladas pela dica do jogo (fundo laranja): guarda a foto e o nível novo delas
    // (precisa ficar laranja por ~0,6 s: o vermelho de "não cabe aqui" ao arrastar e o botão Comprar não contam)
    for (const [c, b] of vis) {
      const lar = laranja(id, b);
      c.lar = lar ? (c.lar || 0) + 1 : 0; c.nlar = lar ? 0 : (c.nlar || 0) + 1;
      if (!c.revelada && c.lar >= 4) { c.revelada = true; c.base = null; c.foto = foto(src, b); mapa.versao++; anotar(`revelada ${c.cols}x${c.rows} @${c.x},${c.y}`); }
      else if (c.revelada && c.nlar >= 8) { c.revelada = false; c.foto = null; c.base = null; mapa.versao++; anotar(`deixou de ser revelada @${c.x},${c.y}`); }
    }
    // cada carga é comparada com ela mesma (o nível normal dela), assim as laranjas não parecem "com o mouse em cima"
    // carga vermelha = o jogo mostrando "não cabe aqui" durante o arrasto: não conta como mouse em cima
    const rz = Grade.realce(img, vis.map(([c, b]) => vermelha(id, b) || (c.lar && !c.revelada) || (c.base == null && vis.some(([o]) => o.base != null)) ? {x: b.x, y: b.y, w: 0, h: 0} : b), vis.map(([c]) => c.base));
    // nível normal de cada carga: um valor baixo (30%) das últimas leituras. Leituras muito escuras (balão, arrasto
    // por cima) não contam, senão a carga fica parecendo "clara" para sempre
    const arrastandoAgora = vis.some(([, b]) => vermelha(id, b, 0.2));
    const nvs = vis.map(([, b]) => Grade.nivelCaixa(img, b)), ok = nvs.filter(v => v != null).sort((a, b) => a - b);
    const med = ok.length ? ok[ok.length >> 1] : 0;
    vis.forEach(([c], k) => {
      const lv = nvs[k]; if (lv == null || lv < med - 5 || lv > med + 25) return;
      (c.hist ||= []).push(lv); if (c.hist.length > 40) c.hist.shift();
      const h = [...c.hist].sort((a, b) => a - b), p30 = h[Math.floor(h.length * 0.3)];
      // mouse em cima desde o começo: o nível dela não pode virar o 'normal'. Mas carga colorida (revelada pela
      // dica: roxa, azul, dourada, vermelha, laranja) é mais clara de verdade: essa usa o nível dela mesma
      // cor da carga (revelada pela dica): lida a cada 0,5 s e só vale se repetir 3 vezes seguidas (o vermelho de
      // "não cabe" ao arrastar dura pouco). Durante o arrasto não lê
      if (!arrastandoAgora && (c.corT || 0) < agora - 500) {
        const cr = corDe(id, vis[k][1]) || (c.revelada ? "laranja" : ""); c.corT = agora;
        c.corC = cr === c.corV ? (c.corC || 0) + 1 : 1; c.corV = cr;
        if (c.corC >= 3 && c.corN !== cr) { c.corN = cr; mapa.versao++; }
      }
      c.base = c.corN ? p30 : Math.min(p30, med + 4);
    });
    // carga colorida que saiu dali (você arrastou ela para outro lugar): a casa de cima não tem mais a cor por
    // 3 s seguidos -> tira do mapa (a grade acha de novo o que está no lugar agora)
    if (!arrastandoAgora && agora - ultArrasto > 1500) {
      const p = mapa.p || 64, tirar = [];
      for (const [c, b] of vis) {
        const cor0 = c.cor || c.corN; if (!cor0) { c.semCor = 0; continue; }
        const cr = corDe(id, {x: b.x, y: b.y, w: b.w, h: Math.min(b.h, p), cols: c.cols, rows: 1});
        if (cr === cor0 || (cor0 === "laranja" && c.revelada)) { c.semCor = 0; continue; }
        if (cr) { c.semCor = 0; continue; }   // outra cor: deixa a leitura de cor normal decidir
        c.semCor ||= agora;
        if (agora - c.semCor > 3000) tirar.push(c);
      }
      if (tirar.length) {
        mapa.caixas = mapa.caixas.filter(c => !tirar.includes(c));
        if (hover && tirar.includes(hover.c)) hover = null;
        tirar.forEach(c => anotar(`carga ${c.cor || c.corN} ${c.cols}x${c.rows} @${c.x},${c.y} não está mais ali (arrastada): tirada do mapa`));
        mapa.versao++;
      }
    }
    ultRz = rz;
    // arrastando (o jogo pinta de vermelho onde a carga não cabe): a carga em cima não muda até soltar
    const arrastando = vis.some(([, b]) => vermelha(id, b, 0.2));
    // começo do arrasto: o vermelho aparece primeiro em cima da própria carga que foi pega (é dela o som de pegar,
    // que chega logo depois). Às vezes o realce ainda está na carga do lado (o balão escurece a carga), então guarda esta
    // (o vermelho some e volta enquanto a carga passa por lugares onde cabe: isso ainda é o mesmo arrasto)
    if (arrastando && !arrAnt && agora - ultArrasto > 700) {
      let mx = 0, pega = null;
      for (const [c, b] of vis) { const f = fracVermelha(id, b); if (f > mx) { mx = f; pega = c; } }
      if (pega) {
        PEGAS.push({c: pega, t: agora}); if (PEGAS.length > 20) PEGAS.shift();
        if (!hover || hover.c !== pega) trocarHover(pega, agora);
        anotar(`arrasto começou: carga ${pega.cols}x${pega.rows} @${pega.x},${pega.y}`);
      }
    }
    arrAnt = arrastando;
    if (arrastando) { ultArrasto = agora; if (hover) hover.t = agora; }
    if (rz && rz.i >= 0 && agora - ultArrasto > 400) trocarHover(vis[rz.i][0], agora);
    const area = areaGrid(img.w, img.h);
    // o balão aparece de repente: acha onde a imagem mudou e lê só ali
    const mud = mudanca(img, area);
    if (mud) regMudou = {...mud, t: agora};
    // balão da carga em cima (pedido ao trocar de carga): lê só em volta dela
    if (worker2 && !ocr2Ocupado && pedido && agora >= pedido.quando) {
      const c = pedido.c, b = mapa.naTela(c), p = mapa.p || 64;
      if (caixaAtual() !== c || c.conf || pedido.tent >= 4) pedido = null;
      else {
        pedido.tent++; pedido.quando = agora + 350; regMudou = null;
        lerRegiao(worker2, src, {x0: b.x - 0.4 * p, y0: b.y - 0.2 * p, x1: b.x + b.w + 4.6 * p, y1: b.y + b.h + 1.8 * p}, false);
      }
    }
    const hvc = caixaAtual();
    if (hvc && hoverRealce && hvc.conf) regMudou = null;   // já sabe tudo desta carga
    if (worker2 && !ocr2Ocupado && regMudou && agora - regMudou.t < 1500) {
      const p = mapa.p || 64, m = regMudou; regMudou = null;
      lerRegiao(worker2, src, {x0: m.x0 - 0.8 * p, y0: m.y0 - 0.6 * p, x1: m.x1 + 0.6 * p, y1: m.y1 + 0.6 * p}, false);
    }
    // nomes das cargas: grid inteiro, de vez em quando (só se ainda faltar nome)
    const faltam = mapa.caixas.some(c => (!c.tipo || !/^(Uncommon|Rare)/.test(c.tipo)) && c.tent < 6);
    // não lê o grid inteiro logo depois de trocar de carga: deixa o computador livre para ler o balão
    if (worker && !ocrOcupado && !pedido && agora - ultTroca > 2500 && (faltam || agora - ultLabels > 8000) && agora - ultLabels > 1500) {
      ultLabels = agora;
      lerRegiao(worker, src, area, true);
    }
    tempoQuadro = tempoQuadro * 0.8 + (performance.now() - agora) * 0.2;
    desenhar();
  }

  // fundo laranja escuro da carga revelada? Olha só a faixa perto da borda (no meio fica a foto do item).
  // Laranja = R > G > B com G/R entre 0,45 e 0,85 e não muito claro. O vermelho de arrastar tem G/R baixo; o botão Comprar é claro demais.
  function laranja(id, b) {
    const d = id.data, W = id.width, H = id.height, m = Math.max(6, Math.round(Math.min(b.w, b.h) * 0.08)), f = Math.max(3, Math.round(Math.min(b.w, b.h) * 0.06));
    let ok = 0, n = 0;
    const ver = (x, y) => {
      x = Math.round(x); y = Math.round(y); if (y < 0 || y >= H || x < 0 || x >= W) return;
      const o = (y * W + x) * 4, r = d[o], g = d[o + 1], bb = d[o + 2]; n++;
      if (r >= 35 && r <= 170 && g < r && bb < g && g / r >= 0.45 && g / r <= 0.85 && bb / r <= 0.45) ok++;
    };
    for (let t = 0.1; t <= 0.9; t += 0.1) {
      ver(b.x + b.w * t, b.y + m + f); ver(b.x + b.w * t, b.y + b.h - m);
      ver(b.x + m, b.y + b.h * t); ver(b.x + b.w - m, b.y + b.h * t);
    }
    return n >= 20 && ok / n >= 0.6;
  }
  // cor de fundo de uma carga: "roxo", "azul", "dourado", "vermelho" ou null (cinza normal)
  function corDe(id, b) {
    // mediana de cada cor (o nome escrito em branco no alto da carga e o ícone não puxam a média)
    const d = id.data, W = id.width, H = id.height, rs = [], gs = [], bs = [];
    for (let ty = 0.2; ty <= 0.9; ty += 0.1) for (let tx = 0.1; tx <= 0.9; tx += 0.1) {
      const x = Math.round(b.x + b.w * tx), y = Math.round(b.y + b.h * ty); if (y < 0 || y >= H || x < 0 || x >= W) continue;
      const o = (y * W + x) * 4; rs.push(d[o]); gs.push(d[o + 1]); bs.push(d[o + 2]);
    }
    if (rs.length < 8) return null;
    const med = a => a.sort((x, y) => x - y)[a.length >> 1];
    const classe = (R, G, B) => {
      if (B > G + 8 && R > G + 3 && B >= R - 4) return "roxo";
      if (B > R + 10 && B > G + 4) return "azul";
      if (R > G + 18 && R > B + 18 && G < R * 0.55) return "vermelho";
      if (R > B + 14 && G > B + 6) return "dourado";
      return null;
    };
    const c1 = classe(med(rs), med(gs), med(bs));
    // faixa perto da borda (fora da foto do item revelado, que pode cobrir quase toda a casa)
    const r2 = [], g2 = [], b2 = [], pon = (tx, ty) => {
      const x = Math.round(b.x + b.w * tx), y = Math.round(b.y + b.h * ty); if (y < 0 || y >= H || x < 0 || x >= W) return;
      const o = (y * W + x) * 4; r2.push(d[o]); g2.push(d[o + 1]); b2.push(d[o + 2]);
    };
    const ix = Math.min(0.12, 6 / Math.max(1, b.w)), iy = Math.min(0.12, 6 / Math.max(1, b.h));
    for (let t = 0.1; t <= 0.9; t += 0.1) { pon(t, 1 - iy); pon(ix, t); pon(1 - ix, t); }
    // a borda manda (a foto azulada de um item numa carga roxa enganava a mediana do meio)
    const c2 = r2.length >= 12 ? classe(med(r2), med(g2), med(b2)) : null;
    return c2 || c1;
  }
  // nome da carga escrito no alto à esquerda da casa (letras claras): marca a casa onde a carga começa
  function temRotulo(id, x, y, p) {
    const d = id.data, W = id.width, H = id.height;
    const claroEm = (xx, yy) => { xx = Math.round(xx); yy = Math.round(yy); if (xx < 0 || xx >= W || yy < 0 || yy >= H) return false;
      const o = (yy * W + xx) * 4, mn = Math.min(d[o], d[o + 1], d[o + 2]), mx = Math.max(d[o], d[o + 1], d[o + 2]); return mn >= 120 && mx - mn <= 40; };
    let n = 0, claro = 0, trocas = 0, inicio = 0, antes = 0;
    for (let ty = 0.06; ty <= 0.22; ty += 0.03) {
      const yy = y + p * ty; let ant = false;
      for (let tx = 0.02; tx <= 0.5; tx += 0.01) { const c = claroEm(x + p * tx, yy); n++; if (c) claro++; if (c !== ant) trocas++; ant = c; if (c && tx <= 0.09) inicio++; }
      // letras que continuam da casa da esquerda (nome comprido de carga larga) não são começo de nome
      for (let tx = -0.03; tx <= -0.004; tx += 0.004) if (claroEm(x + p * tx, yy)) antes++;
    }
    // foto do item: já é clara logo abaixo da linha de cima da casa (o nome começa uns pixels mais abaixo;
    // a carga revelada tem uma linha clara bem na borda, por isso não olha a borda)
    let topo = 0, nt = 0; for (const ty of [0.035, 0.045]) for (let tx = 0.02; tx <= 0.5; tx += 0.02) { nt++; if (claroEm(x + p * tx, y + p * ty)) topo++; }
    if (topo / nt > 0.15) return false;
    return n > 20 && inicio >= 1 && antes === 0 && claro / n >= 0.05 && trocas >= 6;
  }
  function inteiraFirme(c, c0, agora) {
    if (!c0 || c.cols * c.rows < 2) return c;
    const k = `i${c.x},${c.y},${c.cols}x${c.rows}`, v = corVista.get(k);
    const firme = v && agora - v.t < 1500 && (v.n = v.n + 1) >= 3;
    corVista.set(k, {n: v && agora - v.t < 1500 ? v.n : 1, t: agora});
    return firme ? {...c, inteira: c0} : c;
  }
  function porRotulo(id, pecas, extra, c0, p, out, agora) {
    const cel = new Map(), chave = (x, y) => Math.round(x / (p / 2)) + "," + Math.round(y / (p / 2));
    pecas.forEach((c, i) => { for (let a = 0; a < c.cols; a++) for (let b = 0; b < c.rows; b++) { const x = c.x + a * p, y = c.y + b * p; cel.set(chave(x, y), {x, y, peca: i}); } });
    extra.forEach(c => { const k = chave(c.x, c.y); if (!cel.has(k)) cel.set(k, {x: c.x, y: c.y, peca: -1}); });
    const lista = [...cel.values()];
    lista.forEach(c => { c.rot = temRotulo(id, c.x, c.y, p); });
    // casa extra com nome é outra carga (não entra)
    for (const c of lista) if (c.peca < 0 && c.rot) cel.delete(chave(c.x, c.y));
    const ancoras = [...cel.values()].filter(c => c.rot).sort((a, b) => a.y - b.y || a.x - b.x);
    if (!ancoras.length) return false;
    // só usa o nome se ele explicar o grupo: toda peça tem que ter uma âncora no canto de cima à esquerda dela ou acima/à esquerda
    const usado = new Set(), cargas = [];
    for (const a of ancoras) {
      if (usado.has(chave(a.x, a.y))) continue;
      let melhor = null;
      for (const [cc, rr] of [[3, 2], [2, 3], [2, 2], [1, 2], [2, 1], [1, 1]]) {
        let ok = true; const ks = [];
        for (let i = 0; i < cc && ok; i++) for (let j = 0; j < rr && ok; j++) {
          const k = chave(a.x + i * p, a.y + j * p), c = cel.get(k);
          if (!c || usado.has(k) || ((i || j) && c.rot)) ok = false; else ks.push(k);
        }
        // uma peça achada pela grade não pode ficar cortada ao meio
        if (ok) for (const k of ks) { const c = cel.get(k); if (c.peca < 0) continue; const pc = pecas[c.peca];
          if (pc.x < a.x - 4 || pc.y < a.y - 4 || pc.x + pc.w > a.x + cc * p + 4 || pc.y + pc.h > a.y + rr * p + 4) { ok = false; break; } }
        if (ok) { melhor = {cc, rr, ks}; break; }
      }
      if (!melhor) continue;
      melhor.ks.forEach(k => usado.add(k));
      cargas.push({x: a.x, y: a.y, cols: melhor.cc, rows: melhor.rr, pecas: [...new Set(melhor.ks.map(k => cel.get(k).peca).filter(i => i >= 0))]});
    }
    // peças que nenhuma carga com nome cobriu ficam como estão
    const cobertas = new Set(cargas.flatMap(c => c.pecas));
    pecas.forEach((c, i) => { if (!cobertas.has(i)) out.push(c); });
    for (const c of cargas) {
      const ps = c.pecas.map(i => pecas[i]);
      if (ps.length === 1 && ps[0].cols === c.cols && ps[0].rows === c.rows) { out.push(inteiraFirme(ps[0], c0, agora)); continue; }
      if (!ps.length) continue;
      const m = {x: Math.round(c.x), y: Math.round(c.y), w: Math.round(c.cols * p), h: Math.round(c.rows * p), cols: c.cols, rows: c.rows, mesclada: true, cor: c0};
      const k = `${m.x},${m.y},${m.cols}x${m.rows}`, v = corVista.get(k);
      const firme = v && agora - v.t < 1500 && (v.n = v.n + 1) >= 3;
      corVista.set(k, {n: v && agora - v.t < 1500 ? v.n : 1, t: agora});
      if (firme) { out.push(m); anotar(`carga ${c0} ${m.cols}x${m.rows} juntada pelo nome (${ps.length} pedaços)`); }
      else ps.forEach(o => out.push(o));
    }
    return true;
  }
  // cargas coloridas (reveladas pela dica: roxa, azul, dourada, vermelha) mostram as linhas das casas por dentro
  // e eram lidas como vários pedaços. Junta os pedaços vizinhos da mesma cor numa carga só (se der um tamanho válido
  // e a cor continuar assim por alguns quadros: o vermelho de "não cabe" ao arrastar some logo)
  const corVista = new Map();
  function mesclarCor(id, cs, p) {
    const cor = cs.map(c => corDe(id, c));
    const pai = cs.map((_, i) => i), raiz = i => pai[i] === i ? i : (pai[i] = raiz(pai[i]));
    const enc = (a, b) => a.x <= b.x + b.w + 4 && b.x <= a.x + a.w + 4 && a.y <= b.y + b.h + 4 && b.y <= a.y + a.h + 4 &&
      (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 8 || Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 8);
    // pedaço sem cor (a foto do item cobre a casa e a grade achou ele separado) entre dois pedaços da mesma cor,
    // um de cada lado: é parte da mesma carga colorida
    cs.forEach((c, i) => {
      if (cor[i] || c.cols * c.rows > 2) return;
      const viz = cs.map((d, j) => j !== i && cor[j] && enc(c, d) ? j : -1).filter(j => j >= 0);
      for (const j of viz) for (const k of viz) {
        if (cor[j] !== cor[k]) continue;
        const a2 = cs[j], b2 = cs[k];
        const lados = Math.abs(a2.x + a2.w - c.x) <= 6 && Math.abs(b2.x - (c.x + c.w)) <= 6;
        const cimaBaixo = Math.abs(a2.y + a2.h - c.y) <= 6 && Math.abs(b2.y - (c.y + c.h)) <= 6;
        if (lados || cimaBaixo) { cor[i] = cor[j]; return; }
      }
    });
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) if (cor[i] && cor[i] === cor[j] && enc(cs[i], cs[j])) pai[raiz(i)] = raiz(j);
    // dois pedaços da mesma cor com uma casa no meio que a grade não achou (a foto do item cobre e apaga as linhas):
    // são a mesma carga. O resto (as casas da foto) entra pela busca de casas logo abaixo
    const cobertaJa = (x, y) => cs.some(c => x > c.x - 4 && x < c.x + c.w + 4 && y > c.y - 4 && y < c.y + c.h + 4);
    for (let i = 0; i < cs.length; i++) for (let j = 0; j < cs.length; j++) {
      if (i === j || !cor[i] || cor[i] !== cor[j] || raiz(i) === raiz(j)) continue;
      const a2 = cs[i], b2 = cs[j];
      const h = Math.abs(b2.x - (a2.x + a2.w) - p) <= 6 && Math.min(a2.y + a2.h, b2.y + b2.h) - Math.max(a2.y, b2.y) > 8;
      const v = Math.abs(b2.y - (a2.y + a2.h) - p) <= 6 && Math.min(a2.x + a2.w, b2.x + b2.w) - Math.max(a2.x, b2.x) > 8;
      if (!h && !v) continue;
      const gx = h ? a2.x + a2.w + p / 2 : Math.max(a2.x, b2.x) + p / 2, gy = h ? Math.max(a2.y, b2.y) + p / 2 : a2.y + a2.h + p / 2;
      if (cobertaJa(gx, gy)) continue;
      if (corDe(id, {x: Math.round(gx - p / 2), y: Math.round(gy - p / 2), w: Math.round(p), h: Math.round(p), cols: 1, rows: 1}) != null) continue;
      pai[raiz(i)] = raiz(j);
    }
    const grupos = new Map(); cs.forEach((_, i) => { const r = raiz(i); if (!grupos.has(r)) grupos.set(r, []); grupos.get(r).push(i); });
    const out = [], agora = performance.now();
    // casas da carga colorida que a grade não achou (cor escura encostada em casa vazia preta: sem linha clara)
    const coberta = (x, y) => cs.some(c => x > c.x - 4 && x < c.x + c.w + 4 && y > c.y - 4 && y < c.y + c.h + 4);
    for (const g of grupos.values()) {
      const c0 = cor[g[0]], extra = []; let fotos = 0;
      if (c0) {
        const fila = []; g.forEach(i => { const c = cs[i]; for (let a = 0; a < c.cols; a++) for (let b = 0; b < c.rows; b++) fila.push([c.x + a * p, c.y + b * p]); });
        const vistos = new Set(fila.map(([x, y]) => Math.round(x / 8) + "," + Math.round(y / 8)));
        while (fila.length && extra.length < 6) {
          const [x, y] = fila.shift();
          for (const [dx, dy] of [[p, 0], [-p, 0], [0, p], [0, -p]]) {
            const nx = x + dx, ny = y + dy, k = Math.round(nx / 8) + "," + Math.round(ny / 8);
            if (vistos.has(k)) continue; vistos.add(k);
            if (coberta(nx + p / 2, ny + p / 2)) continue;
            const cel = {x: Math.round(nx), y: Math.round(ny), w: Math.round(p), h: Math.round(p), cols: 1, rows: 1};
            const cc = corDe(id, cel);
            if (cc === c0) { extra.push(cel); fila.push([nx, ny]); continue; }
            // casa sem cor (a foto do item cobre) entre duas casas da mesma cor: faz parte da carga
            if (cc == null && fotos < 2) {
              const cx2 = nx + dx + p / 2, cy2 = ny + dy + p / 2;
              const doGrupo = g.some(i => { const c = cs[i]; return cx2 > c.x && cx2 < c.x + c.w && cy2 > c.y && cy2 < c.y + c.h; });
              const alem = {x: Math.round(nx + dx), y: Math.round(ny + dy), w: Math.round(p), h: Math.round(p), cols: 1, rows: 1};
              if (doGrupo || (!coberta(cx2, cy2) && corDe(id, alem) === c0)) { fotos++; extra.push({...cel, foto: true}); fila.push([nx, ny]); }
            }
          }
        }
      }
      if (g.length + extra.length < 2) {
        // carga colorida achada inteira pela grade: se ficar firme (3 leituras), troca os pedaços guardados antes
        const c = cs[g[0]]; let so1 = temRotulo(id, c.x, c.y, p);
        for (let a = 0; a < c.cols && so1; a++) for (let b = 0; b < c.rows && so1; b++) if ((a || b) && temRotulo(id, c.x + a * p, c.y + b * p, p)) so1 = false;
        out.push(so1 ? inteiraFirme(c, c0, agora) : c); continue;
      }
      // cada carga tem o NOME escrito só na casa de cima à esquerda. Com isso dá para separar cargas coloridas
      // encostadas (duas roxas 2x2 lado a lado viravam 1x2 + 3x2) e não puxar uma carga cinza vizinha para dentro
      if (porRotulo(id, g.map(i => cs[i]), extra, c0, p, out, agora)) continue;
      // junta gulosamente em retângulos cheios (a carga colorida pode encostar noutra da mesma cor, ex.: Papel roxo
      // em cima de Materiais roxo); as casas cobertas pela foto do item contam como da carga
      const rest = [...g.map(i => ({...cs[i], peca: true})), ...extra].sort((a2, b2) => b2.cols * b2.rows - a2.cols * a2.rows);
      const caixa = l => { const x0 = Math.min(...l.map(c => c.x)), y0 = Math.min(...l.map(c => c.y)), x1 = Math.max(...l.map(c => c.x + c.w)), y1 = Math.max(...l.map(c => c.y + c.h));
        return {x: x0, y: y0, w: x1 - x0, h: y1 - y0, cols: Math.round((x1 - x0) / p), rows: Math.round((y1 - y0) / p), area: l.reduce((s2, c) => s2 + c.cols * c.rows, 0)}; };
      const tudo = caixa(rest);
      const inteiro = tudo.area === tudo.cols * tudo.rows;
      while (rest.length) {
        const cur = inteiro && Grade.tamOk(tudo) ? rest.splice(0) : [rest.shift()];
        for (let mudou = true; mudou;) {
          mudou = false;
          for (let i = 0; i < rest.length; i++) {
            const bx = caixa(cur), r = rest[i];
            if (!(r.x <= bx.x + bx.w + 4 && bx.x <= r.x + r.w + 4 && r.y <= bx.y + bx.h + 4 && bx.y <= r.y + r.h + 4)) continue;
            const u = caixa([...cur, r]);
            if (u.area === u.cols * u.rows && u.cols <= 3 && u.rows <= 3) { cur.push(r); rest.splice(i, 1); mudou = true; break; }
          }
        }
        const bx = caixa(cur), pecas = cur.filter(c => c.peca);
        const m = {x: bx.x, y: bx.y, w: bx.w, h: bx.h, cols: bx.cols, rows: bx.rows, mesclada: true, cor: c0, semRot: !temRotulo(id, bx.x, bx.y, p)};
        if (cur.length < 2 || !Grade.tamOk(m) || !pecas.length) { pecas.forEach(c => { const o = {...c}; delete o.peca; out.push(o); }); continue; }
        const k = `${m.x},${m.y},${m.cols}x${m.rows}`, v = corVista.get(k);
        const firme = v && agora - v.t < 1500 && (v.n = v.n + 1) >= 3;
        corVista.set(k, {n: v && agora - v.t < 1500 ? v.n : 1, t: agora});
        if (firme) { out.push(m); anotar(`carga ${m.cor} ${m.cols}x${m.rows} juntada (${pecas.length} pedaços + ${cur.length - pecas.length} casas)`); }
        else pecas.forEach(c => { const o = {...c}; delete o.peca; out.push(o); });
      }
    }
    if (corVista.size > 50) for (const [k, v] of corVista) if (agora - v.t > 5000) corVista.delete(k);
    return out;
  }
  function vermelha(id, b, min = 0.5) { return fracVermelha(id, b) >= min; }
  function fracVermelha(id, b) {
    const d = id.data, W = id.width, H = id.height;
    let ok = 0, n = 0;
    for (let ty = 0.3; ty <= 0.9; ty += 0.15) for (let tx = 0.15; tx <= 0.85; tx += 0.14) {
      const x = Math.round(b.x + b.w * tx), y = Math.round(b.y + b.h * ty); if (y < 0 || y >= H || x < 0 || x >= W) continue;
      const o = (y * W + x) * 4; n++; if (d[o] >= 45 && d[o] > 2 * d[o + 1] && d[o] > 2 * d[o + 2]) ok++;
    }
    return n >= 10 ? ok / n : 0;
  }
  // fonte em resolução cheia para recortes (OCR, foto): o vídeo, se o quadro processado foi reduzido
  function cheia(src) {
    if (video && src === cv && video.videoWidth > cv.width) return {img: video, k: video.videoWidth / cv.width};
    return {img: src, k: 1};
  }
  function foto(src, b) {
    try {
      const s = Math.min(1, 140 / b.w), c = document.createElement("canvas");
      c.width = Math.round(b.w * s); c.height = Math.round(b.h * s);
      const F = cheia(src);
      c.getContext("2d").drawImage(F.img, b.x * F.k, b.y * F.k, b.w * F.k, b.h * F.k, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.75);
    } catch (e) { return null; }
  }

  function areaGrid(W, H) {
    const vis = mapa.caixas.map(c => mapa.naTela(c)).filter(b => b.y + b.h > 0 && b.y < H);
    if (!vis.length) return null;
    const p = mapa.p || 64;
    return {x0: Math.max(0, Math.min(...vis.map(b => b.x)) - 10), y0: Math.max(0, Math.min(...vis.map(b => b.y)) - 10),
            x1: Math.min(W, Math.max(...vis.map(b => b.x + b.w)) + 4 * p), y1: Math.min(H, Math.max(...vis.map(b => b.y + b.h)) + 2 * p)};
  }

  // retângulo onde a imagem mudou desde o quadro anterior (o balão que apareceu), ou null
  function mudanca(img, area) {
    if (!area) return null;
    const P = 4, x0 = Math.floor(area.x0 / P), y0 = Math.floor(area.y0 / P), x1 = Math.floor(area.x1 / P), y1 = Math.floor(area.y1 / P);
    const w = x1 - x0, h = y1 - y0, atual = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) atual[y * w + x] = img.d[(y0 + y) * P * img.w + (x0 + x) * P];
    const velho = ant && ant.w === w && ant.h === h && ant.x0 === x0 && ant.y0 === y0 ? ant : null;
    ant = {d: atual, w, h, x0, y0};
    if (!velho) return null;
    let n = 0, mx0 = 1e9, my0 = 1e9, mx1 = -1, my1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (Math.abs(atual[i] - velho.d[i]) > 30) { n++; if (x < mx0) mx0 = x; if (x > mx1) mx1 = x; if (y < my0) my0 = y; if (y > my1) my1 = y; }
    }
    if (n < 30) return null;
    const p = mapa.p || 64, bw = (mx1 - mx0) * P, bh = (my1 - my0) * P;
    if (bw > 12 * p || bh > 7 * p) return null;   // mudou demais (rolagem, troca de tela)
    return {x0: (x0 + mx0) * P, y0: (y0 + my0) * P, x1: (x0 + mx1 + 1) * P, y1: (y0 + my1 + 1) * P};
  }

  async function lerRegiao(wk, src, reg, comNomes) {
    const p = mapa.p || 64;
    const x0 = Math.max(0, Math.round(reg.x0)), y0 = Math.max(0, Math.round(reg.y0));
    const x1 = Math.min(src.width, Math.round(reg.x1)), y1 = Math.min(src.height, Math.round(reg.y1));
    if (x1 - x0 < 20 || y1 - y0 < 12) return;
    const F = cheia(src), kk = F.k;
    const esc = Math.max(1, Math.min(2, 96 / (p * kk))) * kk;   // pixels do recorte por pixel do quadro processado
    const c = document.createElement("canvas");
    c.width = Math.round((x1 - x0) * esc); c.height = Math.round((y1 - y0) * esc);
    const oc = c.getContext("2d"); oc.imageSmoothingQuality = "high";
    oc.drawImage(F.img, x0 * kk, y0 * kk, (x1 - x0) * kk, (y1 - y0) * kk, 0, 0, c.width, c.height);
    if (comNomes) ocrOcupado = true; else ocr2Ocupado = true;
    try {
      const t0 = performance.now();
      const res = await wk.recognize(c, {}, {blocks: true, text: false});
      anotar(`OCR ${comNomes ? "grid" : "balão"} ${c.width}x${c.height}: ${Math.round(performance.now() - t0)} ms`);
      const pal = [];
      for (const b of res.data.blocks || []) for (const pg of b.paragraphs) for (const l of pg.lines) for (const wd of l.words) {
        const t = wd.text.trim(); if (!t) continue;
        pal.push({t, x0: x0 + wd.bbox.x0 / esc, y0: y0 + wd.bbox.y0 / esc, x1: x0 + wd.bbox.x1 / esc, y1: y0 + wd.bbox.y1 / esc});
      }
      interpretar(pal, p, comNomes);
    } catch (e) { console.warn(e); }
    finally { if (comNomes) ocrOcupado = false; else ocr2Ocupado = false; }
  }

  function interpretar(pal, p, comNomes = true) {
    window.__ultPal = pal;
    const agora = performance.now();
    // 1) balão: âncora na palavra "Adicionar"/"Carrinho"
    const ancora = pal.find(w => /adicion|carrin|carrinh/i.test(w.t));
    let rBal = null;
    if (ancora) {
      const lh = ancora.y1 - ancora.y0 || p * 0.25;
      const esq = ancora.x0 - 2.2 * lh, dir = Math.max(...pal.filter(w => Math.abs((w.y0 + w.y1) / 2 - (ancora.y0 + ancora.y1) / 2) < lh * 0.6 && w.x0 >= ancora.x0 - 5 && w.x0 < ancora.x1 + lh * 4).map(w => w.x1), ancora.x1);
      const naFaixa = w => (w.x0 + w.x1) / 2 >= esq - 4 && (w.x0 + w.x1) / 2 <= dir + 4;
      const acima = pal.filter(w => naFaixa(w) && w.y1 <= ancora.y0 + 2 && w.y1 >= ancora.y0 - 4.5 * lh);
      const precoW = acima.filter(w => /\d/.test(w.t)).sort((a, b) => b.y1 - a.y1);
      let preco = null, py = null;
      for (const w of precoW) {
        const linha = acima.filter(v => Math.abs((v.y0 + v.y1) / 2 - (w.y0 + w.y1) / 2) < lh * 0.6 && /\d/.test(v.t));
        const dig = linha.map(v => v.t).join("").replace(/[oO]/g, "0").replace(/\D/g, "");
        for (let k = 0; k < dig.length && preco == null; k++) { const v = +dig.slice(k); if (PRECOS.has(v)) preco = v; }
        if (preco != null) { py = w.y0; break; }
      }
      let tipo = null, ty = null;
      if (py != null) {
        const linhaTipo = acima.filter(w => w.y1 <= py + 2 && w.y0 >= py - 3 * lh && !/\d/.test(w.t)).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
        // pode ter 1 ou 2 linhas de nome
        for (let k = 0; k < linhaTipo.length && !tipo; k++) {
          const tx = linhaTipo.slice(k).map(w => w.t).join(" ");
          const t = acharTipo(tx);
          if (t && caixaExiste(t, preco)) { tipo = t; ty = linhaTipo[k].y0; }
        }
      }
      const topo = ty != null ? ty : (py != null ? py - 1.6 * lh : ancora.y0 - 3 * lh);
      mouse = {x: esq - 0.12 * p, y: topo - 0.2 * p, t: agora};
      rBal = {x0: mouse.x - 0.05 * p, y0: mouse.y - 0.05 * p, x1: dir + 0.4 * p, y1: ancora.y1 + 0.35 * p, t: agora};
      balao = rBal;
      pendente = {x: mouse.x, y: mouse.y, tipo, preco, t: agora};
      const ok = resolverHover();
      if (!ok && tipo && preco != null && !(hoverRealce && agora - hoverRealce < 1500)) usarCaixa(tipo, preco);
    }
    // 2) nome escrito no alto de cada carga
    if (comNomes) for (const c of mapa.caixas) {
      if ((c.tipo && /^(Uncommon|Rare)/.test(c.tipo)) || c.tent >= 6) continue;
      const b = mapa.naTela(c);
      const lim = b.y + Math.min(b.h, p * 0.95);
      const dentro = pal.filter(w => {
        const mx = (w.x0 + w.x1) / 2, my = (w.y0 + w.y1) / 2;
        if (rBal && mx >= rBal.x0 && mx <= rBal.x1 && my >= rBal.y0 && my <= rBal.y1) return false;
        return mx >= b.x && mx < b.x + b.w && my >= b.y && my < lim;
      }).sort((a, b2) => Math.round(a.y0 / 8) - Math.round(b2.y0 / 8) || a.x0 - b2.x0);
      if (!dentro.length) continue;
      c.tent++;
      const t = acharTipo(dentro.map(w => w.t).join(" "));
      // só troca se for a primeira leitura ou uma versão mais específica ("Uncommon Mystery Cargo" no lugar de "Mystery Cargo")
      if (t && !c.conf && (!c.tipo || (t !== c.tipo && t.endsWith(c.tipo)))) { c.tipo = t; c.preco = null; mapa.versao++; if (c === caixaAtual()) aplicar(c); }
    }
    desenhar();
  }

  // liga o balão lido à carga embaixo do mouse (a carga pode ainda não estar no mapa)
  function resolverHover() {
    if (!pendente || performance.now() - pendente.t > 12000) return false;
    const p = mapa.p || 64, agora = performance.now();
    const c = mapa.caixaNaTela(pendente.x, pendente.y) || mapa.caixaNaTela(pendente.x - 0.15 * p, pendente.y - 0.1 * p);
    if (!c) return false;
    if (pendente.tipo) c.tipo = pendente.tipo;
    if (pendente.preco != null && c.tipo) c.preco = pendente.preco;
    if (pendente.tipo && pendente.preco != null) c.conf = true;   // confirmado pelo balão
    pendente = null;
    mapa.versao++;
    // se o realce já mostra outra carga, este balão é antigo: só guarda os dados na carga dele
    const recente = hoverRealce && agora - hoverRealce < 1500;
    if (!recente || (hover && hover.c === c)) { hover = {c, t: agora}; registrar(c, agora); aplicar(c); }
    return true;
  }
  function trocarHover(c, agora) {
    hoverRealce = agora; registrar(c, agora);
    if (hover && hover.c === c) { hover.t = agora; return; }
    hover = {c, t: agora}; ultTroca = agora;
    anotar(`troca -> carga ${c.cols}x${c.rows} @${c.x},${c.y} tipo=${c.tipo || "?"} preco=${c.preco || "?"} conf=${!!c.conf}`);
    if (c.tipo && c.preco == null) { const pu = precoUnico(c.tipo, c.cols, c.rows); if (pu != null) c.preco = pu; }
    aplicar(c);
    if (!c.conf) pedido = {c, quando: agora + 200, tent: 0};   // o balão aparece logo depois
    mapa.versao++;
  }
  // a carga em cima vira a carga escolhida (tipo, preço e tamanho)
  function aplicar(c) {
    if (c.tipo && c.preco == null) { const pu = precoUnico(c.tipo, c.cols, c.rows); if (pu != null) c.preco = pu; }
    usarCaixa(c.tipo || null, c.tipo ? c.preco : null, [c.cols, c.rows]);
  }
  // histórico de qual carga estava com o mouse em cima (para o som, que chega um pouco depois)
  const HIST = [];
  function caixaEm(t) {
    // perto do começo de um arrasto, a carga é a que ficou vermelha (a que foi pega)
    for (let k = PEGAS.length - 1; k >= 0; k--) if (t >= PEGAS[k].t - 600 && t <= PEGAS[k].t + 800 && mapa.caixas.includes(PEGAS[k].c)) return PEGAS[k].c;
    for (let k = HIST.length - 1; k >= 0; k--) if (HIST[k].t <= t) return t - HIST[k].fim < 12000 ? HIST[k].c : null;
    return HIST.length && HIST[0].t - t < 400 ? HIST[0].c : null;
  }
  function registrar(c, t) {
    const u = HIST[HIST.length - 1];
    if (u && u.c === c) { u.fim = t; return; }
    HIST.push({c, t, fim: t}); if (HIST.length > 60) HIST.shift();
  }
  function caixaAtual() { return hover && performance.now() - hover.t < 12000 ? hover.c : null; }
  function marcar(c) { mapa.ultima = c; mapa.versao++; desenhar(); }
  function limpar() { mapa.limpar(); hover = null; HIST.length = 0; desenhar(true); }
  function limparVisita() { VISITA.length = 0; mapa.versao++; desenhar(true); }

  // ---------- resumo da visita e melhor carga ----------
  // cada carga identificada entra aqui (fica até o Limpar, mesmo se a carga sair do mapa)
  const VISITA = [];
  function anotarVisita(c, info) {
    let e = VISITA.find(v => v.c === c);
    const novo = {c, hora: Date.now(), ...info};
    if (e) Object.assign(e, novo); else { e = {id: Date.now() + "-" + Math.floor(Math.random() * 1e6), ...novo}; VISITA.push(e); }
    salvarLucro(e);
    mapa.versao++;
  }

  function visitaDe(c) { const e = VISITA.find(v => v.c === c); return e ? {...e} : null; }
  // volta a carga para como estava antes do último som (o som era de outra carga, arrastada)
  function desfazer(c) {
    const a = c && c.antes; if (!a) return;
    c.itens = a.itens; c.som = a.som; c.nota = a.nota; c.antes = null;
    const k = VISITA.findIndex(v => v.c === c);
    if (k >= 0) {
      const e = VISITA[k];
      if (a.visita) Object.assign(e, a.visita);
      else { VISITA.splice(k, 1); const j = LUCRO.findIndex(r => r.id === e.id); if (j >= 0 && LUCRO[j].item == null) { LUCRO.splice(j, 1); gravarLucro(); } }
    }
    if (mapa.ultima === c) mapa.ultima = null;
    anotar(`arrasto: item tirado da carga ${c.cols}x${c.rows} @${c.x},${c.y}`);
    mapa.versao++;
  }

  // ---------- confirmar o item que saiu + histórico de lucro ----------
  // cada carga identificada vira um registro guardado no navegador (fica mesmo fechando o site).
  // Quando você confirma o item que saiu, o registro ganha o valor real e se o site acertou.
  const CH_LUCRO = "radar-lucro";
  let LUCRO = [];
  try { LUCRO = JSON.parse(localStorage.getItem(CH_LUCRO) || "[]"); } catch (e) { LUCRO = []; }
  function gravarLucro() {
    const lim = Date.now() - 60 * 864e5; LUCRO = LUCRO.filter(r => r.t >= lim).slice(-3000);
    try { localStorage.setItem(CH_LUCRO, JSON.stringify(LUCRO)); } catch (e) {}
  }
  function salvarLucro(v) {
    if (!v.top) return;   // sem item identificado não entra no lucro
    let r = LUCRO.find(x => x.id === v.id);
    if (!r) { r = {id: v.id, t: v.hora}; LUCRO.push(r); }
    Object.assign(r, {preco: v.preco || 0, ev: v.ev, som: v.som, prev: v.top[0].id});
    if (v.real !== undefined) Object.assign(r, {item: v.real, certo: v.certo, valor: v.valorReal});
    gravarLucro();
  }
  function confirmar(id, itemId) {
    const v = VISITA.find(x => x.id === id); if (!v) return;
    if (itemId === "abrir") { v.abrir = !v.abrir; }
    else {
      const it = itemId === "outro" ? null : ITENS[itemId];
      v.real = it ? it.id : "outro"; v.valorReal = it ? it.referencePrice || 0 : null;
      v.certo = !!(it && v.top && it.id === v.top[0].id); v.abrir = false;
      salvarLucro(v);
      if (!v.certo && typeof registrarErro === "function")
        registrarErro(`ITEM ERRADO: som ${v.som} · o site disse ${v.top ? nomeItem(v.top[0]) : "?"} · saiu ${it ? nomeItem(it) : "outro item (não estava na lista)"}`);
    }
    mapa.versao++; desenhar(true);
  }
  function apagarHistorico() { LUCRO = []; gravarLucro(); desenhar(true); }
  function somaLucro(rs) {
    const s = {n: rs.length, gasto: 0, ev: 0, conf: 0, certos: 0, real: 0, gastoReal: 0};
    for (const r of rs) {
      s.gasto += r.preco || 0; s.ev += r.ev || 0;
      if (r.certo !== undefined) { s.conf++; if (r.certo) s.certos++; if (r.valor != null) { s.real += r.valor; s.gastoReal += r.preco || 0; } }
    }
    return s;
  }
  const sinal = v => `<b style="color:${v >= 0 ? "#5fd16a" : "#e5534b"}">${v >= 0 ? "+" : "−"}${kfmt(Math.abs(v))}</b>`;
  function historicoHtml() {
    if (!LUCRO.length) return `<div class="empty">Cada carga identificada fica salva aqui com a data. Aqui aparece quanto você gastou e ganhou no dia e na semana.</div>`;
    const ini = new Date(); ini.setHours(0, 0, 0, 0);
    const hoje = somaLucro(LUCRO.filter(r => r.t >= ini.getTime())), sem = somaLucro(LUCRO.filter(r => r.t >= ini.getTime() - 6 * 864e5)), tudo = somaLucro(LUCRO);
    const bloco = (tit, s) => `<div><span>${tit}</span><b>${sinal(s.ev - s.gasto)}</b><span>${s.n} carga${s.n === 1 ? "" : "s"} · gasto ${kfmt(s.gasto)}</span>${s.conf ? `<span>real (confirmadas): ${sinal(s.real - s.gastoReal)}</span>` : ""}</div>`;
    let h = `<div class="hist-k">${bloco("Hoje", hoje)}${bloco("Últimos 7 dias", sem)}<div><span>Acertos do site</span><b>${tudo.conf ? Math.round(tudo.certos / tudo.conf * 100) + "%" : "–"}</b><span>${tudo.certos} de ${tudo.conf} confirmadas</span></div></div>`;
    h += `<table class="vis"><tr><th>Dia</th><th class="n">Cargas</th><th class="n">Gasto</th><th class="n">Lucro esperado</th><th class="n">Lucro real</th></tr>`;
    for (let k = 0; k < 7; k++) {
      const a = ini.getTime() - k * 864e5, s = somaLucro(LUCRO.filter(r => r.t >= a && r.t < a + 864e5));
      if (!s.n) continue;
      const dia = k === 0 ? "Hoje" : k === 1 ? "Ontem" : new Date(a).toLocaleDateString("pt-BR", {weekday: "short", day: "2-digit", month: "2-digit"});
      h += `<tr><td>${dia}</td><td class="n">${s.n}</td><td class="n">${kfmt(s.gasto)}</td><td class="n">${sinal(s.ev - s.gasto)}</td><td class="n">${s.conf ? sinal(s.real - s.gastoReal) + ` <span class="muted">(${s.conf})</span>` : "–"}</td></tr>`;
    }
    return h + `</table><div class="muted" style="margin-top:6px;font-size:12px">Lucro esperado = valor esperado das cargas menos o preço. Lucro real = só as cargas em que você confirmou o item que saiu.</div>`;
  }
  // retorno = valor esperado ÷ preço. Sem preço lido, usa só o valor esperado
  const retorno = v => v.preco ? v.ev / v.preco : null;
  function ordenada() {
    return [...VISITA].sort((a, b) => {
      const ra = retorno(a), rb = retorno(b);
      if (ra != null && rb != null) return rb - ra;
      if (ra != null) return -1; if (rb != null) return 1;
      return b.ev - a.ev;
    });
  }
  function melhor() {
    const l = ordenada().filter(v => v.top && mapa.caixas.includes(v.c));
    return l.length >= 2 ? l[0].c : null;
  }
  const kfmt = v => v >= 1e6 ? (v / 1e6).toFixed(1).replace(".", ",") + "M" : v >= 1000 ? Math.round(v / 1000) + "K" : Math.round(v);
  function confHtml(v) {
    if (!v.top) return "";
    if (v.real === undefined) return `<button class="conf" data-conf="${v.id}" data-item="abrir" title="Clique depois de abrir a carga e escolha o item que saiu">${v.abrir ? "▲" : "Confirmar"}</button>`;
    const it = v.real !== "outro" && ITENS[v.real];
    return `<span class="${v.certo ? "ok" : "err"}" title="${it ? nomeItem(it) : "outro item"}">${v.certo ? "✓ acertou" : "✗ errou"}</span> <button class="conf" data-conf="${v.id}" data-item="abrir" title="Mudar">✎</button>`;
  }
  function visitaHtml(curto) {
    if (!VISITA.length) return curto ? "" : `<div class="empty">As cargas identificadas aparecem aqui, da que mais vale a pena para a que menos vale.</div>`;
    const l = ordenada(), mc = melhor();
    let h = `<table class="vis"><tr><th>Item</th>${curto ? "" : "<th>Carga</th>"}<th class="n">Valor</th><th class="n">Preço</th><th class="n">Retorno</th><th class="n">Verm.</th><th class="n">Saiu?</th></tr>`;
    for (const v of l) {
      const r = retorno(v), i = v.top && v.top[0];
      const nome = i ? `${i.iconUrl ? `<img src="${i.iconUrl}" alt="">` : ""}${nomeItem(i)}${curto ? "" : ` <span class="muted">${pct(v.top[1])}</span>`}` : `<span class="muted">não identificado (som ${v.som})</span>`;
      const carga = `${v.tipo ? nomeTipo(v.tipo) : "Carga"}${v.tam ? " " + v.tam.join("x") : ""}`;
      h += `<tr class="${v.c === mc ? "melhor" : ""}"><td>${v.c === mc ? "★ " : ""}${nome}</td>${curto ? "" : `<td>${carga}</td>`}<td class="n">${kfmt(v.ev)}</td><td class="n">${v.preco ? kfmt(v.preco) : "?"}</td>` +
        `<td class="n ${r == null || !v.top ? "" : r >= 1 ? "pos" : "neg"}">${r == null || !v.top ? "–" : Math.round(r * 100) + "%"}</td><td class="n" style="color:var(--r6)">${pct(v.red)}</td><td class="n">${confHtml(v)}</td></tr>`;
      if (v.abrir && v.top) h += `<tr class="esc"><td colspan="${curto ? 6 : 7}"><div class="muted" style="font-size:11px;margin-bottom:3px">Qual item saiu desta carga?</div><div class="escs">` +
        (v.cand || [v.top[0].id]).map(id => ITENS[id]).filter(Boolean).map(i => `<button data-conf="${v.id}" data-item="${i.id}">${i.iconUrl ? `<img src="${i.iconUrl}" alt="">` : ""}${nomeItem(i)}</button>`).join("") +
        `<button data-conf="${v.id}" data-item="outro">Outro item</button><button data-conf="${v.id}" data-item="abrir">Cancelar</button></div></td></tr>`;
    }
    h += `</table>`;
    const comPreco = l.filter(v => v.preco && v.top), ev = comPreco.reduce((s, v) => s + v.ev, 0), pr = comPreco.reduce((s, v) => s + v.preco, 0);
    const lucro = ev - pr;
    h += `<div class="vis-tot"><span>${l.length} carga${l.length > 1 ? "s" : ""}</span>${pr ? `<span>valor total <b>${kfmt(ev)}</b></span><span>preço total <b>${kfmt(pr)}</b></span><span>lucro esperado <b class="${lucro >= 0 ? "pos" : "neg"}" style="color:${lucro >= 0 ? "#5fd16a" : "#e5534b"}">${lucro >= 0 ? "+" : "−"}${kfmt(Math.abs(lucro))}</b></span>` : ""}</div>`;
    return h;
  }

  // ---------- desenho ----------
  function htmlMapa(largura) {
    // o mapa fica na tela mesmo com o Comerciante fechado; só o botão Limpar apaga
    if (!mapa.caixas.length) return `<div class="mapa-vazio">${status || "Abra o Comerciante no jogo."}</div>`;
    const cs = mapa.caixas;
    const x0 = Math.min(...cs.map(c => c.x)), y0 = Math.min(...cs.map(c => c.y));
    const W = Math.max(...cs.map(c => c.x + c.w)) - x0, H = Math.max(...cs.map(c => c.y + c.h)) - y0;
    const s = Math.min(largura / W, 1.2);
    const hv = caixaAtual(), mc = null;   // "★ MELHOR" tirado do mapa (pedido do usuário)
    let h = `<div class="mapa" style="width:${Math.round(W * s)}px;height:${Math.round(H * s)}px">`;
    for (const c of cs) {
      const cls = ["cx"];
      if (c.tipo && /^Uncommon/.test(c.tipo)) cls.push("inc");
      if (c.tipo && /^Rare/.test(c.tipo)) cls.push("rara");
      if (c.itens) cls.push("tem");
      if (c === hv) cls.push("hover");
      if (c === mapa.ultima) cls.push("ult");
      if (c === mc) cls.push("melhor");
      const cor = c.corN || c.cor; if (cor) cls.push("cor-" + cor);
      h += `<div class="${cls.join(" ")}" style="left:${Math.round((c.x - x0) * s)}px;top:${Math.round((c.y - y0) * s)}px;width:${Math.round(c.w * s)}px;height:${Math.round(c.h * s)}px">`;
      if (c === mc) h += `<div class="tag-m">★ MELHOR</div>`;
      // etiqueta escrita da cor (ROXA, DOURADA...) tirada: fica só a cor da borda
      const vv = c.itens && c.itens.length ? VISITA.find(x => x.c === c) : null, rt = vv ? retorno(vv) : null;
      if (rt != null) h += `<div class="ret">${Math.round(rt * 100)}%</div>`;
      if (c.itens && !c.itens.length) {
        h += `<div class="nm2">${c.tipo ? CURTO[c.tipo] || "" : ""}</div><div class="semitem">som ${c.som}<br>?</div>`;
      } else if (c.itens && c.itens.length) {
        const n = c.itens.length, ar = c.w / c.h;
        let cols = 1; while (cols < n && (cols / Math.ceil(n / cols)) < ar) cols++;
        h += `<div class="its" style="grid-template-columns:repeat(${cols},1fr)">` + c.itens.map(([i, p]) =>
          `<div style="--rc:${RAR_COR[i.rarity] || "#999"}">${i.iconUrl ? `<img src="${i.iconUrl}" alt="" onerror="this.outerHTML='<span>${nomeItem(i).slice(0, 12).replace(/'/g, "")}</span>'">` : `<span>${nomeItem(i).slice(0, 12)}</span>`}<b>${Math.round(p * 100)}%</b><i></i></div>`).join("") + `</div>`;
      } else if (c.foto) {
        h += `<img class="foto" src="${c.foto}" alt="">`;   // revelada pela dica: mostra o que o jogo mostra
      } else {
        h += `<div class="nm2">${c.tipo ? CURTO[c.tipo] || "" : ""}</div>`;
        if (c.preco) h += `<div class="pr">${c.preco >= 1000 ? (c.preco / 1000) + "K" : c.preco}</div>`;
        // carga misteriosa incomum (? roxo) e rara (? metade roxo, metade vermelho): só no radar, nunca no jogo.
        // 4 e 6 casas: no meio. 2 casas: no canto. 1 casa: nada
        const misterio = c.tipo === "Uncommon Mystery Cargo" ? "inc" : c.tipo === "Rare Mystery Cargo" ? "rara" : null;
        if (misterio && c.cols * c.rows >= 2) { const g = c.cols * c.rows >= 4; h += `<div class="interr ${misterio} ${g ? "meio" : "canto"}" style="font-size:${Math.round(Math.min(c.w, c.h) * s * (g ? 0.5 : 0.45))}px">?</div>`; }
      }
      h += `</div>`;
    }
    return h + `</div>`;
  }
  function resumoHtml() {
    const u = S.ultimo; if (!u) return "";
    const r = resumo(u.lista), top = u.lista[0];
    return `<div style="margin-top:8px;font-size:13px">${top ? `<b>${nomeItem(top[0])}</b> ${pct(top[1])}` : "sem item"} · vermelho <b style="color:var(--r6)">${pct(r.red)}</b>${u.preco ? ` · retorno <b>${Math.round(r.ev / u.preco * 100)}%</b>` : ""}</div>`;
  }
  // painel de etapas: 1 Vendedor, 2 Arrastar, 3 Som, 4 Item
  function etapaAtual() {
    const u = S.ultimo;
    if (u && Date.now() - u.hora < 6000) return 4;
    if (!video || !mapa.caixas.length || !mapa.visivel) return 1;
    return caixaAtual() ? 3 : 2;
  }
  // força do som do último resultado: forte / média / fraca, nota e quantos pontos bateram
  function forcaHtml(nota, votos, nivel) {
    const cor = {forte: "#3fbf7f", média: "#e8b53a", fraca: "#e5534b"}[nivel];
    return `<div class="etp-forca"><span>Força do som</span><div class="fb"><i style="width:${Math.max(4, Math.min(100, Math.round(nota / 0.45 * 100)))}%;background:${cor}"></i></div><span class="ft" style="color:${cor}">${nivel} · ${Math.round(nota * 100)}% · bateu ${votos}x</span></div>`;
  }
  function nivelForca(u) { return u.regra !== "forte" ? "fraca" : u.nota >= 0.25 ? "forte" : "média"; }
  // "Som não reconhecido": som claro na carga com o mouse, sem resultado depois dele (espera 1,2 s para não piscar)
  function naoReconhecido() {
    const t = typeof NAOREC !== "undefined" ? NAOREC.hora : 0, agora = Date.now();
    return t && agora - t > 1200 && agora - t < 5000 && !(S.ultimo && S.ultimo.hora >= t - 300);
  }
  function painelHtml() {
    const nr = naoReconhecido();
    const e = nr ? 3 : etapaAtual(), u = S.ultimo;
    const nomes = ["Vendedor", "Arrastar", "Som", "Item"];
    let tit, sub = "", lin = "";
    if (nr) { tit = '<span class="nrec">Som não reconhecido</span>'; lin = forcaHtml(NAOREC.nota || 0, NAOREC.votos || 0, "fraca"); }
    else if (e === 1) { tit = video ? "Procurando o Comerciante..." : "Clique em Ouvir o jogo"; sub = video ? "Abra o Comerciante no jogo" : "e escolha a janela do jogo"; }
    else if (e === 2) { tit = "Passe o mouse numa carga"; sub = "Depois é só arrastar"; }
    else if (e === 3) { const c = caixaAtual(); tit = "Arraste a carga"; sub = "Ouvindo o som" + (c && c.tipo ? ` · ${nomeTipo(c.tipo)}${c.preco ? " " + (c.preco >= 1000 ? c.preco / 1000 + "K" : c.preco) : ""}` : ""); }
    else {
      const r = resumo(u.lista), semTam = !u.tamCx && u.porTam;
      const maxR = semTam ? Math.max(...u.porTam.map(x => x[1])) : r.red;
      const vr = u.lista.length || semTam ? `<b class="${maxR >= 0.05 ? "rv" : "ok"}">${semTam ? "até " : ""}${pct(maxR)}</b>` : "<b>–</b>";
      const rt = u.preco && u.lista.length ? `<b class="ok">${Math.round(r.ev / u.preco * 100)}%</b>` : "<b>?</b>";
      tit = `<span class="som">Som ${u.som}</span><span class="vr">vermelho ${vr} · retorno ${rt}</span>`;
      lin = forcaHtml(u.nota, u.votos || 0, nivelForca(u));
    }
    const passos = nomes.map((n, k) => {
      if (nr && k === 2) return `<span class="no"><i>✕</i>${n}</span>`;
      return `<span class="${k + 1 < e ? "ok" : k + 1 === e && !nr ? "on" : ""}"><i>${k + 1 < e ? "✓" : k + 1}</i>${n}</span>`;
    }).join("");
    return `<div class="etp e${e}${nr ? " nr" : ""}"><div class="etp-passos">${passos}</div>
      <div class="etp-tit${e === 4 || nr ? " lin" : ""}">${e === 3 && !nr ? '<span class="onda"><b></b><b></b><b></b><b></b></span>' : ""}${tit}</div>${sub ? `<div class="etp-sub">${sub}</div>` : ""}${e === 3 && !nr ? '<div class="etp-barra"><b></b></div>' : ""}${lin}</div>
      <div class="etp-leg"><span>GRID ${mapa.caixas.length ? "SALVO" : "—"}</span><span><i style="background:#5fd16a"></i>incomum <i style="background:#5aa9ff"></i>rara</span></div>`;
  }
  // aviso de vermelho à direita: só nos sons que têm item vermelho, por uns segundos depois do resultado
  let ladoFechado = 0;
  function ladoVisivel() {
    const u = S.ultimo;
    return !!(u && u.porTam && u.porTam.some(x => x[1] > 0) && Date.now() - u.hora < 10000 && ladoFechado !== u.hora);
  }
  function ladoHtml() {
    if (!ladoVisivel()) return "";
    const u = S.ultimo, mx = Math.max(...u.porTam.map(x => x[1]));
    const melhores = u.porTam.filter(x => x[1] >= mx - 1e-6).map(x => x[0]);
    const chips = u.porTam.map(([t, p]) => `<span class="lchip${p >= 0.5 ? " r" : p >= 0.05 ? " m" : ""}${t === u.tamCx ? " aqui" : ""}">${t} <em>–</em> ${pct(p)}</span>`).join("");
    return `<div class="lado"><button class="lx" id="plado" title="Fechar">✕</button><div class="lverm">VERMELHO, se a carga for ${melhores.join(" ou ")}</div><div class="lchips">${chips}</div></div>`;
  }

  // ======================= venda de itens =======================
  // Na tela "Escolha o método de venda" do jogo: lê o preço do contato e o do mercado. O preço do contato é
  // exatamente o contactPrice do item (x quantidade), então ele diz qual é o item. Só itens roxos e dourados.
  // Regra do usuário: roxo vende no mercado se der 7.900 ou mais a mais que o contato; dourado, 14.000 ou mais.
  const VENDA_LIM = {4: 7900, 5: 14000};
  let VENDAS = [];
  try { VENDAS = JSON.parse(localStorage.getItem("radar-venda") || "[]"); } catch (e) { VENDAS = []; }
  const PRECO_CONTATO = new Map();
  for (const id in ITENS) { const i = ITENS[id]; if ((i.rarity === 4 || i.rarity === 5) && i.contactPrice) { const l = PRECO_CONTATO.get(i.contactPrice) || []; l.push(i); PRECO_CONTATO.set(i.contactPrice, l); } }
  let ultVendaT = 0, vendaOcup = false, vendaUlt = null;
  const VDIAG = {botao: 0, lidas: 0, texto: "", ultBotao: 0, ocr: 0};
  function salvarVendas() {
    const lim = Date.now() - 30 * 864e5;
    VENDAS = VENDAS.filter(v => v.t > lim).slice(-300);
    try { localStorage.setItem("radar-venda", JSON.stringify(VENDAS)); } catch (e) {}
  }
  function melhorVenda(v) {
    const i = ITENS[v.id];
    if (v.m == null) return {i, ganho: null, onde: "SEM PREÇO"};
    const ganho = v.m - v.c;
    return {i, ganho, onde: ganho >= (VENDA_LIM[i.rarity] || 1e12) ? "MERCADO" : "CONTATO"};
  }
  // botão laranja "Lista no mercado" com os dois botões cinza do contato à esquerda
  function acharBotaoVenda(id) {
    const d = id.data, W = id.width, H = id.height, minRun = Math.max(60, W * 0.07);
    const lar = o => d[o] >= 150 && d[o] - d[o + 1] >= 70 && d[o + 1] >= 45 && d[o + 1] - d[o + 2] >= 15 && d[o + 2] <= 90;
    const linhas = [];
    for (let y = Math.round(H * 0.2); y < H; y += 2) {
      // trecho laranja contínuo, aceitando buracos pequenos (as letras brancas do botão)
      const buraco = Math.max(10, H * 0.016);
      let ini = -1, ult = -1, best = 0, bx = 0;
      for (let x = 0; x < W; x += 2) {
        if (!lar((y * W + x) * 4)) continue;
        if (ini < 0 || x - ult > buraco) ini = x;
        ult = x; if (ult - ini + 2 > best) { best = ult - ini + 2; bx = ult; }
      }
      if (best >= minRun) linhas.push({y, x0: bx - best + 2, x1: bx});
    }
    if (linhas.length < 3) return null;
    // o grupo de linhas seguidas mais alto
    let g = [linhas[0]], melhor = null;
    const fecha = () => { if (g.length >= 3 && (!melhor || g.length > melhor.length)) melhor = g; };
    for (let k = 1; k < linhas.length; k++) { if (linhas[k].y - g[g.length - 1].y <= 4 && Math.abs(linhas[k].x0 - g[0].x0) < 12) g.push(linhas[k]); else { fecha(); g = [linhas[k]]; } }
    fecha(); if (!melhor) return null;
    const x0 = Math.min(...melhor.map(l => l.x0)), x1 = Math.max(...melhor.map(l => l.x1)), y0 = melhor[0].y, y1 = melhor[melhor.length - 1].y, bw = x1 - x0;
    if (y1 - y0 < bw * 0.03 || y1 - y0 > bw * 0.22) return null;
    // à esquerda: botões cinza claros (Vender Agora / Venda em atacado)
    const ym = Math.round((y0 + y1) / 2); let cinza = 0, n = 0;
    for (let x = Math.round(x0 - bw * 0.95); x < x0 - bw * 0.05; x += 3) {
      if (x < 0) continue; const o = (ym * W + x) * 4; n++;
      if (d[o] >= 105 && d[o] <= 220 && Math.abs(d[o] - d[o + 1]) < 16 && Math.abs(d[o + 1] - d[o + 2]) < 14) cinza++;
    }
    if (!n || cinza / n < 0.35) return null;
    return {x0, x1, y0, y1, bw};
  }
  function verVenda(src, id, agora) {
    if (vendaOcup || agora - ultVendaT < 600) return;
    ultVendaT = agora;
    const b = acharBotaoVenda(id); if (!b) return;
    VDIAG.botao++; VDIAG.ultBotao = Date.now();
    lerVenda(src, b);
  }
  async function lerVenda(src, b) {
    if (!worker2 || ocr2Ocupado) { VDIAG.semOcr = (VDIAG.semOcr || 0) + 1; return; }
    vendaOcup = true;
    try {
      const rx0 = Math.max(0, b.x0 - b.bw * 1.07), rx1 = Math.min(src.width, b.x1), ry0 = Math.max(0, b.y0 - b.bw * 0.105), ry1 = b.y0 - b.bw * 0.005;
      const F = cheia(src), kk = F.k, esc = Math.max(1, Math.min(3, 900 / ((rx1 - rx0) * kk))) * kk;
      const c = document.createElement("canvas"); c.width = Math.round((rx1 - rx0) * esc); c.height = Math.round((ry1 - ry0) * esc);
      const oc = c.getContext("2d"); oc.imageSmoothingQuality = "high";
      oc.drawImage(F.img, rx0 * kk, ry0 * kk, (rx1 - rx0) * kk, (ry1 - ry0) * kk, 0, 0, c.width, c.height);
      const res = await worker2.recognize(c, {}, {blocks: true, text: false});
      const pal = [];
      for (const bl of res.data.blocks || []) for (const pg of bl.paragraphs) for (const l of pg.lines) for (const w of l.words) pal.push({t: w.text.trim(), x: rx0 + (w.bbox.x0 + w.bbox.x1) / 2 / esc});
      VDIAG.ocr++; VDIAG.texto = pal.map(w => w.t).join(" ");
      const r = interpretarVenda(pal, b.x0 - b.bw * 0.03);
      if (r) { VDIAG.lidas++; anotarVenda(r); }
      else if (!/[Gg]anhar|[Kk]oen agora|negocia/.test(VDIAG.texto)) { if (!(await lerListagem(src, b))) await lerContato(src, b); }
      else desenharVenda();
    } catch (e) { console.warn("venda", e); }
    finally { vendaOcup = false; }
  }
  // palavras (texto + centro x) -> {id, c, m, q}: números à esquerda do meio = contato, à direita = mercado
  function interpretarVenda(pal, meio) {
    const num = t => { const s = t.replace(/[oO]/g, "0").replace(/[^\d.,]/g, ""); if (!/^\d{1,3}([.,]\d{3})+$|^\d{3,7}$/.test(s)) return null; return +s.replace(/[.,]/g, ""); };
    const esq = pal.filter(w => w.x < meio).map(w => num(w.t)).filter(v => v), dir = pal.filter(w => w.x > meio).map(w => num(w.t)).filter(v => v);
    if (!esq.length || !dir.length) return null;
    const c = Math.max(...esq), m = Math.max(...dir);
    const achar = c => { for (let q = 1; q <= 50; q++) { if (c % q) continue; const l = PRECO_CONTATO.get(c / q); if (l && l.length) return {id: l[0].id, c: c / q, m: Math.round(m / q), q}; } return null; };
    let r = achar(c); if (r) return r;
    // a leitura às vezes junta um dígito a mais (o ícone da moeda): tenta tirar um dígito, se só um item bater
    const s = String(c), cand = new Map();
    for (let k = 0; k < s.length; k++) { const v = +(s.slice(0, k) + s.slice(k + 1)); const l = PRECO_CONTATO.get(v); if (l && l.length && v > 0) cand.set(v, l[0].id); }
    if (cand.size === 1) { const [v, id] = [...cand][0]; return {id, c: v, m, q: 1}; }
    return null;
  }

  // ---------- tela "Vender" (listar no mercado): lê o nome do item, a quantidade e quanto você recebe ----------
  // nomes do jogo (como aparecem no mercado, alguns cortados) -> nome do item nos nossos dados
  const APELIDOS = {"Tambor de Óleo": "Galão de Óleo", "Lata de Combustível": "Galão de Combustível Portátil", "Lâmpada de Querosene": "Lampião a Querosene", "Tanque de Propano": "Botijão de Propano", "Pederneira de Magnésio": "Pederneira de Magnésio", "Combustível de Alta": "Combustível de Alta Energia", "Tanque de Combustível": "Tanque de Combustível", "Pacote de Pólvora": "Pacote de Pólvora de Artilharia de Grosso Calibre", "Borracha Dura": "Borracha Rígida Resistente a Impacto", "Placa Liga de Titânio": "Placa de Liga de Titânio", "Algodão de isolamento": "Algodão Abafador de Som", "Fio de paládio": "Fio de Paládio", "Placa de Aço Arqueada": "Chapa de Aço Ondulada Arqueada", "Chip Processador": "Processador", "RAM": "Memória RAM", "PSU": "Fonte de Alimentação (PSU)", "Mon. Estúdio": "Monitor de Estúdio", "Unidade UPS": "Nobreak (UPS)", "Processador Vector": "Processador Vetorial", "Pack de Bateria Ni": "Bateria de Ni-Cd", "Módulo de Eletrodo": "Módulo de Eletrodo Positivo a Bateria", "Analisador de Capacitância": "Analisador de Capacitância", "Kit de Ferramentas": "Jogo de Ferramentas", "Secador": "Soprador", "Cortador de Vergalhão": "Cortador Hidráulico de Vergalhão", "Expansor hidráulico": "Expansor Hidráulico", "Saco de fertilizante": "Saco de Fertilizante", "Luz de preenchimento": "Luz de Preenchimento Portátil", "Fogão de acampamento": "Fogareiro de Camping", "Cartão de Acesso da": "Cartão de Acesso Toland", "Conjunto de Chá": "Jogo de Chá de Luxo", "Examinador Portátil": "Testador Portátil", "Injetor de Bloqueador": "Injetor Bloqueador", "Massa de Tecido": "Massa de Tecido Mutado", "Conjunto Medidor": "Kit Medidor de Glicose", "Desfibrilador externo": "Desfibrilador Externo Automático", "Coração Metálico": "Coração de Metal", "Lâmpada de Terapia": "Lâmpada de Terapia Infravermelha", "Amostra de Coração": "Amostra de Coração Mutante", "Kit de Teste de Feromônio": "Kit de Teste de Feromônio", "Óculos com Armação": "Óculos de Aro Dourado", "Estátua de Leopardo": "Estátua de Guepardo de Ouro", "Álbum de Selo": "Álbum de Selos", "Cubo de Rubik Dourado": "Cubo de Ouro", "Toca Discos": "Toca-Discos", "Máquina de escrever": "Máquina de Escrever Antiga", "Bracelete de Jade": "Pulseira de Jade", "Modelo de Satélite": "Maquete do Satélite Sergey 1", "Minério de Diamante": "Diamante Bruto", "Quadrinho do Space": "Gibi Space Boy", "Pacote de Papel de Arroz": "Maço de Papel de Arroz", "Marca-página de Flor": "Marcador de Flor Seca", "Documento Secreto": "Pasta", "Fragmentos de Diagrama": "Fragmentos da Planta de Gungnir", "Esboço da Evolução": "Esboço da Evolução Mutante", "Testador de Estanqueidade": "Testador de Estanqueidade", "Estabilizador": "Gimbal (Estabilizador)", "Calculadora Portátil": "Calculadora de Mão", "Medidor de Salinidade": "Medidor de Salinidade Portátil", "Máquina de Cifras": "Máquina de Criptografia K7-L", "Binóculos de Longo": "Binóculo Telêmetro", "Rádio portátil": "Transceptor Portátil", "Bala de Canhão": "Projétil de Canhão", "Kit de Ferramentas Militar": "Kit de Ferramentas Militar", "Dispositivo de Comunicação": "Comunicador Individual T-147", "Nivelador": "Nível", "Módulo do ponteiro": "Módulo de Apontador Laser", "Gravador Portátil": "Gravador Portátil GU-470", "Assistente Pessoal": "Assistente Digital Pessoal (PDA)", "Telefone Dourado": "Celular de Ouro", "Console de Jogos": "Console de Videogame", "Câmera de vídeo": "Filmadora", "Laptop": "Notebook", "Cabo de dados": "Cabo de Dados", "Rolo de filme": "Rolo de Filme", "Bomba de insulina": "Bomba de Insulina", "Moeda Comemorativa": "Moeda Comemorativa"};
  const semAc = t => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  const bigr = t => { const b = new Map(); for (let k = 0; k < t.length - 1; k++) { const g = t.slice(k, k + 2); b.set(g, (b.get(g) || 0) + 1); } return b; };
  function dice(a, b) { const A = bigr(a), B = bigr(b); let n = 0, ta = 0, tb = 0; for (const v of A.values()) ta += v; for (const v of B.values()) tb += v; for (const [g, v] of A) n += Math.min(v, B.get(g) || 0); return ta + tb ? 2 * n / (ta + tb) : 0; }
  let NOMES_VENDA = null;
  function nomesVenda() {
    if (NOMES_VENDA) return NOMES_VENDA;
    const porPt = {}; for (const id in ITENS) porPt[semAc(nomeItem(ITENS[id]))] = ITENS[id];
    NOMES_VENDA = [];
    for (const id in ITENS) { const i = ITENS[id]; if (i.rarity !== 4 && i.rarity !== 5) continue; NOMES_VENDA.push({n: semAc(nomeItem(i)), i}); NOMES_VENDA.push({n: semAc(i.name), i}); }
    for (const [pt, en] of Object.entries(APELIDOS)) {
      const i = porPt[semAc(en)];
      if (i && (i.rarity === 4 || i.rarity === 5)) NOMES_VENDA.push({n: semAc(pt), i, pref: true});
    }
    return NOMES_VENDA;
  }
  function itemPorNome(t) {
    const q = semAc(t); if (q.length < 3) return null;
    let best = null, bs = 0, seg = 0;
    for (const c of nomesVenda()) {
      let sc = dice(q, c.n);
      if (c.pref && q.startsWith(c.n) && c.n.length >= 5) sc = Math.max(sc, 0.9 + c.n.length / 1000);
      if (q === c.n) sc = 2;
      if (sc > bs) { if (!best || best.i !== c.i) seg = bs; bs = sc; best = c; } else if (sc > seg && best && c.i !== best.i) seg = sc;
    }
    if (best && best.pref && q.startsWith(best.n)) return best.i;
    return best && bs >= 0.62 && bs - seg >= 0.06 ? best.i : null;
  }
  function recortar(src, x0, y0, x1, y1, alvo) {
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(src.width, x1); y1 = Math.min(src.height, y1);
    if (x1 - x0 < 10 || y1 - y0 < 8) return null;
    const F = cheia(src), kk = F.k, esc = Math.max(1, Math.min(3, alvo / ((x1 - x0) * kk))) * kk;
    const c = document.createElement("canvas"); c.width = Math.round((x1 - x0) * esc); c.height = Math.round((y1 - y0) * esc);
    const oc = c.getContext("2d"); oc.imageSmoothingQuality = "high"; oc.drawImage(F.img, x0 * kk, y0 * kk, (x1 - x0) * kk, (y1 - y0) * kk, 0, 0, c.width, c.height);
    return {c, x0, y0, esc};
  }
  async function ocrPal(r) {
    const res = await worker2.recognize(r.c, {}, {blocks: true, text: false}), pal = [];
    for (const bl of res.data.blocks || []) for (const pg of bl.paragraphs) for (const l of pg.lines) {
      const ly = r.y0 + (l.bbox.y0 + l.bbox.y1) / 2 / r.esc, lh = (l.bbox.y1 - l.bbox.y0) / r.esc;
      for (const w of l.words) pal.push({t: w.text.trim(), x: r.x0 + (w.bbox.x0 + w.bbox.x1) / 2 / r.esc, y: ly, h: lh});
    }
    return pal;
  }
  // regiões a partir do botão Listar (b): nome do item (painel da esquerda, em cima) e a parte de baixo do painel Vender
  function regioesListagem(b) {
    window.__apel = () => { const porPt = {}; for (const id in ITENS) porPt[semAc(nomeItem(ITENS[id]))] = ITENS[id]; return Object.entries(APELIDOS).map(([pt, en]) => porPt[semAc(en)] ? null : pt + '=' + en).filter(Boolean); };
    return {nome: [b.x0 - b.bw * 4.15, b.y0 - b.bw * 3.95, b.x0 - b.bw * 1.1, b.y0 - b.bw * 3.4], valores: [b.x0 - b.bw * 1.08, b.y0 - b.bw * 1.6, b.x1 + b.bw * 0.03, b.y0 - b.bw * 0.08]};
  }
  let ultListagem = 0;
  async function lerListagem(src, b) {
    if (Date.now() - ultListagem < 2000) return true;
    ultListagem = Date.now();
    const R = regioesListagem(b), rn = recortar(src, ...R.nome, 700), rv = recortar(src, ...R.valores, 700);
    if (!rn || !rv) return false;
    const pn = await ocrPal(rn), pv = await ocrPal(rv);
    VDIAG.texto += " || " + pn.map(w => w.t).join(" ") + " | " + pv.map(w => w.t).join(" ");
    const r = interpretarListagem(pn, pv);
    if (r) { VDIAG.lidas++; anotarVenda(r); return true; }
    desenharVenda(); return false;
  }
  // vender rápido para o contato (tela do vendedor: "Preço total de venda: X" ao lado de Limpar / Confirmar)
  let ultContato = 0;
  async function lerContato(src, b) {
    if (Date.now() - ultContato < 2000) return false;
    ultContato = Date.now();
    const rc = recortar(src, b.x0 - b.bw * 3.3, b.y0 - b.bw * 0.12, b.x0 - b.bw * 0.45, b.y1 + b.bw * 0.12, 700); if (!rc) return false;
    const pal = await ocrPal(rc);
    VDIAG.texto += " || contato: " + pal.map(w => w.t).join(" ");
    if (!/total de venda|preco total/.test(semAc(pal.map(w => w.t).join(" ")))) return false;
    const ns = pal.map(w => numV(w.t)).filter(v => v && v >= 1000);
    if (!ns.length) return false;
    const r = interpretarVenda([{t: String(Math.max(...ns)), x: 0}, {t: "0", x: 1}], 0.5);
    if (!r) return false;
    // sem preço do mercado nesta tela: usa o último preço do mercado já visto deste item
    // (ou o da tabela dos vídeos do mercado, o que for mais novo)
    const ult = precoMercado(r.id);
    VDIAG.lidas++;
    anotarVenda({id: r.id, c: r.c, m: ult ? ult.m : null, q: r.q, rapido: true, lista: ult ? ult.lq : 0, mt: ult ? ult.t : null});
    return true;
  }
  const numV = t => { const s = t.replace(/[oO]/g, "0").replace(/[^\d.,-]/g, "").replace(/^-/, ""); if (!/^\d{1,3}([.,]\d{3})+$|^\d{1,7}$/.test(s)) return null; return +s.replace(/[.,]/g, ""); };
  // palavras do nome e dos valores -> {id, c, m (líquido por unidade), q, bruto}
  function linhasDe(pal) {
    const ls = [];
    for (const w of [...pal].sort((a, b) => a.y - b.y)) { const l = ls.find(l => Math.abs(l.y - w.y) < Math.max(5, Math.min(l.h, w.h) * 0.5)); if (l) l.w.push(w); else ls.push({y: w.y, h: w.h, w: [w]}); }
    for (const l of ls) l.w.sort((a, b) => a.x - b.x);
    return ls;
  }
  function interpretarListagem(pn, pv) {
    if (!pn.length || !pv.length) return null;
    // nome: começo de uma das primeiras linhas (o resto da linha pode ser lixo da imagem)
    let item = null;
    for (const l of linhasDe(pn).slice(0, 3)) {
      for (let k = Math.min(8, l.w.length); k >= 1 && !item; k--) item = itemPorNome(l.w.slice(0, k).map(w => w.t).join(" "));
      if (item) break;
    }
    if (!item) return null;
    // valores: o número mais à direita na altura do rótulo
    const ls = linhasDe(pv);
    const achar = re => {
      const l = ls.find(l => re.test(semAc(l.w.map(w => w.t).join(" ")))); if (!l) return null;
      const x0 = l.w[0].x, ns = pv.filter(w => w.x > x0 && Math.abs(w.y - l.y) < Math.max(8, l.h * 0.9)).map(w => numV(w.t)).filter(v => v != null);
      return ns.length ? Math.max(...ns) : null;
    };
    const preco = achar(/preco de venda/), anunciada = achar(/quantidade anunciada/), manuseio = achar(/manuseio/);
    let recebe = achar(/recebe|apos a trans/), ger = achar(/gerenciamento/) || 0;
    // o ícone da moeda às vezes vira um dígito a mais: o que você recebe fica entre 80% e 100% do anunciado
    const ok = v => v && anunciada && v <= anunciada && v >= anunciada * 0.8;
    if (anunciada && !ok(recebe)) {
      const s2 = String(recebe || ""); let fix = null;
      for (let k = 0; k < s2.length && !fix; k++) { const v = +(s2.slice(0, k) + s2.slice(k + 1)); if (ok(v)) fix = v; }
      recebe = fix || (manuseio && manuseio < anunciada * 0.2 ? anunciada - manuseio : null);
    }
    if (anunciada && ger > anunciada * 0.1) ger = 0;
    let q = achar(/quantidade a venda|quantidade a v/);
    if (preco && anunciada && anunciada % preco === 0 && anunciada / preco <= 999) q = anunciada / preco;
    if (!q || q > 999) q = 1;
    if (!recebe || recebe < ger) return null;
    const liquido = Math.round((recebe - ger) / q);
    return {id: item.id, c: item.contactPrice, m: liquido, q, bruto: preco || null, lista: true};
  }
  function anotarVenda(r) {
    const agora = Date.now(), u = VENDAS[VENDAS.length - 1];
    vendaUlt = {...r, t: agora};
    if (u && u.id === r.id && u.c === r.c && u.m === r.m && agora - u.t < 60000) { u.t = agora; }
    else { VENDAS.push({id: r.id, c: r.c, m: r.m, q: r.q, t: agora, lq: r.lista ? 1 : 0}); anotar(`venda: ${nomeItem(ITENS[r.id])} contato ${r.c} mercado ${r.m} x${r.q}`); }
    salvarVendas(); desenharVenda();
  }
  function limparVendas() { VENDAS = []; vendaUlt = null; salvarVendas(); desenharVenda(); }
  // último preço visto de cada item, mais recente primeiro
  function ultimasVendas(filtro) {
    const vistos = new Set(), out = [];
    for (let k = VENDAS.length - 1; k >= 0; k--) { const v = VENDAS[k], i = ITENS[v.id]; if (!i || vistos.has(v.id)) continue; if (filtro && i.rarity !== filtro) continue; vistos.add(v.id); out.push(v); }
    return out;
  }
  const kfmtV = v => Math.round(v).toLocaleString("pt-BR");
  const horaV = t => new Date(t).toLocaleTimeString("pt-BR", {hour: "2-digit", minute: "2-digit"});
  function linhaVenda(v, compacto) {
    const {i, ganho, onde} = melhorVenda(v), cor = RAR_COR[i.rarity];
    if (compacto) return `<div class="vrow vcomp" style="--c:${cor}"><div class="vnm">${nomeItem(i)}${v.q > 1 ? ` x${v.q}` : ""}<small>contato ${kfmtV(v.c)} · mercado${v.lq ? " líq." : ""} ${v.m == null ? "?" : kfmtV(v.m)} · ${horaV(v.t)}</small></div><div class="vres ${onde === "MERCADO" ? "mk" : "ct"}">${onde}<br><span>${ganho == null ? "mercado?" : ganho > 0 ? "+" + kfmtV(ganho) : "mesmo valor"}</span></div></div>`;
    const img = i.iconUrl ? `<img src="${i.iconUrl}" alt="" onerror="this.style.visibility='hidden'">` : "";
    return `<div class="vrow" style="--c:${cor}"><div class="vic">${img}</div><div class="vnm">${nomeItem(i)}${v.q > 1 ? ` <span class="muted">x${v.q}</span>` : ""}<small>${i.rarity === 5 ? "dourado" : "roxo"} · visto ${horaV(v.t)}</small></div>
      <div class="vpr">contato<b>${kfmtV(v.c)}</b></div><div class="vpr${onde === "MERCADO" ? " bom" : ""}">${v.lq ? "mercado líq." : "mercado"}<b>${v.m == null ? "–" : kfmtV(v.m)}</b></div>
      <div class="vres ${onde === "MERCADO" ? "mk" : "ct"}">${onde}<br><span>${ganho == null ? "mercado?" : ganho > 0 ? "+" + kfmtV(ganho) : "mesmo valor"}</span></div></div>`;
  }
  let filtroV = 0, pipV = null;
  function vendaHtml(janela) {
    const l = ultimasVendas(janela ? filtroV : 0);
    let h = "";
    if (janela && vendaUlt && Date.now() - vendaUlt.t < 120000) {
      const {i, ganho, onde} = melhorVenda(vendaUlt);
      h += `<div class="vagora ${onde === "MERCADO" ? "mk" : "ct"}"><span>AGORA</span><b>${nomeItem(i)}</b><em>${onde === "SEM PREÇO" ? "Sem preço do mercado" : "Venda no " + onde}</em><small>${ganho == null ? "abra a tela de vender no mercado uma vez para eu saber o preço" : ganho > 0 ? `mercado dá +${kfmtV(ganho)}` : "mesmo valor: dinheiro na hora"}</small></div>`;
    }
    if (!l.length) return h + `<div class="empty">Abra no jogo a tela de vender (Escolha o método de venda) de um item roxo ou dourado, com o "Ouvir o jogo" ligado. O site lê os dois preços sozinho.</div>`;
    return h + (janela ? l.map(v => linhaVenda(v, false)) : l.slice(0, 8).map(v => linhaVenda(v, true))).join("");
  }
  function desenharVenda() {
    const el = $("venda1"); if (el) el.innerHTML = vendaHtml(false);
    const falhou = VDIAG.ultBotao && Date.now() - VDIAG.ultBotao < 15000 && !(vendaUlt && Date.now() - vendaUlt.t < 15000);
    const st = $("vendast"); if (st) st.textContent = falhou ? (VDIAG.semOcr && !worker2 ? "Tela de venda achada, mas a leitura de texto ainda não carregou." : "Tela de venda achada, mas não consegui ler o preço. Clique em Diagnóstico e me mande os arquivos.") : VENDAS.length ? `${ultimasVendas(0).length} itens · último visto ${horaV(VENDAS[VENDAS.length - 1].t)}` : "Nenhum item lido ainda.";
    if (pipV && !pipV.closed) {
      const d = pipV.document.getElementById("vlista"); if (d) d.innerHTML = vendaHtml(true);
      pipV.document.querySelectorAll("[data-filtro]").forEach(b => b.classList.toggle("on", +b.dataset.filtro === filtroV));
    }
  }
  async function abrirVenda() {
    try {
      if (pipV && !pipV.closed) { pipV.focus(); return; }
      if ("documentPictureInPicture" in window) pipV = await documentPictureInPicture.requestWindow({width: 520, height: 560});
      else { pipV = window.open("", "radar-venda", "width=520,height=580"); if (!pipV) return; pipV.document.write("<!doctype html><html><head><meta charset=utf-8></head><body></body></html>"); pipV.document.close(); }
      const doc = pipV.document;
      doc.title = "Venda de itens";
      for (const st of document.querySelectorAll("style")) doc.head.appendChild(st.cloneNode(true));
      doc.documentElement.classList.add("pip");
      doc.body.innerHTML = `<div class="row ptopo"><b>VENDA DE ITENS</b><span class="vtabs"><button class="btn" data-filtro="0">Todos</button> <button class="btn" data-filtro="4">Roxo</button> <button class="btn" data-filtro="5">Dourado</button> <button class="btn" id="vlimpar">Limpar</button></span></div><div class="muted" style="font-size:11px;margin-bottom:6px">Roxo: mercado se der +7.900 ou mais. Dourado: mercado se der +14.000 ou mais. Senão, contato (dinheiro na hora).</div><div id="vlista"></div>`;
      doc.addEventListener("click", e => { if (!e.target.closest) return; const f = e.target.closest("[data-filtro]"); if (f) { filtroV = +f.dataset.filtro; desenharVenda(); } if (e.target.closest("#vlimpar")) limparVendas(); });
      pipV.addEventListener("pagehide", () => { pipV = null; });
      desenharVenda();
    } catch (e) { setStatus("Não consegui abrir a janela de venda: " + (e.message || e)); }
  }
  // ======================= armazém (stash) =======================
  // Lê a grade do armazém (lado direito da tela), acha os itens pelo nome no canto de cima à esquerda e pela
  // cor do fundo (roxo/dourado). Só a imagem; nada no jogo. Mostra na NOSSA janela ✓ mercado / ✕ contato.
  // linha fina na divisa entre duas casas: fração do trecho do meio com contraste
  function linhaArm(g, x0, y0, x1, y1) {
    const d = g.d, W = g.w, H = g.h; let n = 0, s = 0;
    if (Math.abs(x1 - x0) < 1) {
      const x = Math.round(x0); if (x < 5 || x >= W - 5) return 0;
      for (let y = Math.round(y0 + (y1 - y0) * 0.15); y < y0 + (y1 - y0) * 0.85; y++) {
        if (y < 0 || y >= H) continue; const o = y * W; n++;
        const mid = Math.max(d[o + x - 1], d[o + x], d[o + x + 1]), mn = Math.min(d[o + x - 1], d[o + x], d[o + x + 1]), viz = Math.max(d[o + x - 4], d[o + x + 4]), vmn = Math.min(d[o + x - 4], d[o + x + 4]);
        if (mid - viz >= 10 || vmn - mn >= 10) s++;
      }
    } else {
      const y = Math.round(y0); if (y < 5 || y >= H - 5) return 0;
      for (let x = Math.round(x0 + (x1 - x0) * 0.15); x < x0 + (x1 - x0) * 0.85; x++) {
        if (x < 0 || x >= W) continue; n++;
        const a = d[(y - 1) * W + x], b = d[y * W + x], c = d[(y + 1) * W + x], mid = Math.max(a, b, c), mn = Math.min(a, b, c), viz = Math.max(d[(y - 4) * W + x], d[(y + 4) * W + x]), vmn = Math.min(d[(y - 4) * W + x], d[(y + 4) * W + x]);
        if (mid - viz >= 10 || vmn - mn >= 10) s++;
      }
    }
    return n ? s / n : 0;
  }
  function corPx(d, o) {
    const R = d[o], G = d[o + 1], B = d[o + 2];
    if (B > R + 5 && R > G + 5 && B < 120) return 1;   // roxo
    if (R > G + 8 && G > B + 8 && R < 140) return 2;   // dourado / marrom
    return 0;
  }
  function acharArmazem(id, g) {
    const W = g.w, H = g.h;
    let gr = null;
    for (const [sx, sy] of [[0.75, 0.55], [0.68, 0.55], [0.82, 0.45], [0.75, 0.3]]) {
      const t = Grade.gradePerto(g, Math.round(W * sx), Math.round(H * sy));
      if (!t || Math.abs(t.py - t.p) >= 2 || t.nota < 10) continue;
      // interface do jogo maior (casa ~85 px em 1080): a grade achada pode ser meia casa; testa o dobro nas duas fases
      if (t.p < H * 0.045 && t.p * 2 >= H * 0.06 && t.p * 2 <= H * 0.11) {
        const P = t.p * 2, nota = (fx, fy) => { let n = 0; for (let k = -3; k < 4; k++) for (let m = -3; m < 4; m++) { const x = fx + k * P, y = fy + m * P; if (x >= W * 0.4 && y >= H * 0.03 && x + P < W && y + P < H) n += linhaArm(g, x, y, x, y + P) + linhaArm(g, x, y, x + P, y) + (temRotulo(id, x, y, P) ? 1.5 : 0); } return n; };
        let melhor = null;
        for (const fx of [t.fx, t.fx + t.p]) for (const fy of [t.fy, t.fy + t.py]) { const n = nota(fx, fy); if (!melhor || n > melhor.n) melhor = {n, fx, fy}; }
        gr = {...t, p: P, py: P, fx: melhor.fx, fy: melhor.fy, grande: true}; gr.sx = W * sx; gr.sy = H * sy; break;
      }
      if (t.p >= H * 0.045 && t.p <= H * 0.08) { gr = t; gr.grande = t.p > H * 0.07; gr.sx = W * sx; gr.sy = H * sy; break; }
    }
    if (!gr) return null;
    const FASE_K = (typeof window !== 'undefined' && window.FASE_K) || 1.1;
    // acerta a fase da grade (a grade achada pode vir deslocada um pedaço de casa quando a captura é reduzida,
    // ex.: jogo 2560x1440 lido em 1080): testa deslocamentos e fica com o que tem mais linhas e nomes no lugar
    {
      const P = (gr.p + gr.py) / 2, sx = gr.sx || W * 0.75, sy = gr.sy || H * 0.55;
      const bx = gr.fx + Math.floor((sx - gr.fx) / P) * P, by = gr.fy + Math.floor((sy - gr.fy) / P) * P;
      const nota = (ox, oy, eixo) => { let n = 0; for (let k = -3; k < 4; k++) for (let m = -3; m < 4; m++) { const x = bx + ox + k * P, y = by + oy + m * P; if (x >= W * 0.4 && y >= H * 0.03 && x + P < W && y + P < H) n += (eixo !== 'y' ? linhaArm(g, x, y, x, y + P) : 0) + (eixo !== 'x' ? linhaArm(g, x, y, x + P, y) : 0) + (temRotulo(id, x, y, P) ? 1.5 : 0); } return n; };
      const passo = 1;
      let oy = 0, best = nota(0, 0, 'y'); const nota0 = best;
      for (let d = -Math.floor(P / 2) + passo; d < P / 2; d += passo) { const n = nota(0, d, 'y'); if (n > best && n > nota0 * FASE_K) { best = n; oy = d; } }
      let ox = 0, bestx = nota(0, oy, 'x'); const notax0 = bestx;
      for (let d = -Math.floor(P / 2) + passo; d < P / 2; d += passo) { const n = nota(d, oy, 'x'); if (n > bestx && n > notax0 * FASE_K) { bestx = n; ox = d; } }
      // só mexe quando o deslocamento é de verdade (1-2 px é ruído da linha)
      if (Math.abs(ox) >= 3) gr.fx += ox; if (Math.abs(oy) >= 3) gr.fy += oy;
    }
    const p = (gr.p + gr.py) / 2;
    const xs = [], ys = [];
    for (let x = gr.fx - Math.floor((gr.fx - W * (gr.grande ? 0.4 : 0.45)) / p) * p; x + p <= W - 2; x += p) xs.push(x);
    for (let y = gr.fy - Math.floor((gr.fy - H * 0.06) / p) * p; y + p <= H - 2; y += p) ys.push(y);
    if (xs.length < 4 || ys.length < 4) return null;
    // colunas e linhas do armazém: as duas bordas com linha na maioria das casas
    const lv = xs.map(x => ys.map(y => linhaArm(g, x, y, x, y + p)));
    const lvFim = ys.map(y => linhaArm(g, xs[xs.length - 1] + p, y, xs[xs.length - 1] + p, y + p));
    const frac = l => l.filter(v => v >= 0.5).length / l.length;
    // coluna: as duas bordas com linha, ou linhas de cima das casas + uma das bordas (itens 2x largos não têm
    // linha vertical no meio)
    const lh = xs.map(x => frac(ys.map(y => linhaArm(g, x, y, x + p, y))));
    const colOk = xs.map((x, k) => { const a = frac(lv[k]) >= 0.35, b = frac(k + 1 < xs.length ? lv[k + 1] : lvFim) >= 0.35; return (a && b) || (lh[k] >= 0.4 && (a || b)); });
    let k0 = xs.findIndex(x => x <= gr.sx && x + p > gr.sx); if (k0 < 0 || !colOk[k0]) { k0 = colOk.lastIndexOf(true); if (k0 < 0) return null; }
    let c0 = k0, c1 = k0; while (c0 > 0 && colOk[c0 - 1]) c0--; while (c1 < xs.length - 1 && colOk[c1 + 1]) c1++;
    const cx = xs.slice(c0, c1 + 1);
    if (cx.length < 4) return null;
    // linha do armazém: tem as linhas verticais da grade na maioria das divisas (itens grandes não têm linha
    // horizontal por dentro, mas sempre têm borda dos lados)
    const rowOk = ys.map((y, j) => frac(lv.slice(c0, c1 + 1).map(l => l[j]).concat([c1 + 1 < xs.length ? lv[c1 + 1][j] : lvFim[j]])) >= 0.35);
    let j0 = ys.findIndex(y => y <= gr.sy && y + p > gr.sy); if (j0 < 0 || !rowOk[j0]) { j0 = rowOk.indexOf(true); if (j0 < 0) return null; }
    let r0 = j0, r1 = j0; while (r0 > 0 && rowOk[r0 - 1]) r0--; while (r1 < ys.length - 1 && rowOk[r1 + 1]) r1++;
    let cy = ys.slice(r0, r1 + 1);
    if (cy.length < 3) return null;
    // outra parte do armazém ("Expandir Armazenamento" no meio): a grade continua depois da faixa do título,
    // com outra fase. Entra depois de uma linha vazia (gap), para os itens ficarem em linhas inteiras
    const linhaH = y => { let t = 0; for (const x of cx) t += linhaArm(g, x, y, x + p, y); return t / cx.length; };
    const linhaOk = y => frac(cx.map(x => linhaArm(g, x, y, x, y + p)).concat([linhaArm(g, cx[cx.length - 1] + p, y, cx[cx.length - 1] + p, y + p)])) >= 0.35;
    const outraParte = (y1, dir) => {
      let bd = 0, bn = 0;
      for (let d = Math.round(0.25 * p); d <= 0.9 * p; d++) {
        const y = y1 + dir * d; let n = 0, k = 0;
        for (; k < 3; k++) { const yy = y + dir * k * p; if (yy < H * 0.06 || yy > H - 3) break; n += linhaH(yy); }
        if (k < 2) continue; n /= k;
        if (n > bn) { bn = n; bd = d; }
      }
      if (bn < 0.5) return [];
      const rs = [];
      for (let y = y1 + dir * bd; ; y += dir * p) {
        const top = dir > 0 ? y : y - p;
        if (top < H * 0.06 || top + p > H - 2 || !linhaOk(top)) break;
        rs.push(top);
      }
      return dir > 0 ? rs : rs.reverse();
    };
    const gaps = new Set();
    const baixo = outraParte(cy[cy.length - 1] + p, 1);
    if (baixo.length) { cy.push(cy[cy.length - 1] + p); gaps.add(cy.length - 1); cy = cy.concat(baixo); }
    const cima = outraParte(cy[0], -1);
    if (cima.length) { cy = cima.concat([cy[0] - p], cy); for (const k of [...gaps]) { gaps.delete(k); gaps.add(k + cima.length + 1); } gaps.add(cima.length); }
    const NC = cx.length, NR = cy.length, d = id.data;
    // casas: vazia (preta), com nome
    const cel = [];
    for (let j = 0; j < NR; j++) for (let i = 0; i < NC; i++) {
      const x = cx[i], y = cy[j]; let esc = 0, n = 0;
      for (let ty = 0.15; ty <= 0.85; ty += 0.1) for (let tx = 0.15; tx <= 0.85; tx += 0.1) { const v = g.d[Math.round(y + ty * p) * W + Math.round(x + tx * p)]; n++; if (v < 12) esc++; }
      if (gaps.has(j)) { cel.push({i, j, x, y, vazia: true, rot: false, gap: true}); continue; }
      cel.push({i, j, x, y, vazia: esc / n > 0.93, rot: temRotulo(id, x, y, p)});
    }
    const C = (i, j) => cel[j * NC + i];
    // nome que pode ser continuação do nome da casa da esquerda (texto da esquerda chega até a borda)
    const claroPx = (xx, yy) => { const o = (Math.round(yy) * W + Math.round(xx)) * 4, mn = Math.min(d[o], d[o + 1], d[o + 2]), mx = Math.max(d[o], d[o + 1], d[o + 2]); return mn >= 120 && mx - mn <= 40; };
    for (const c of cel) if (c.rot && c.i > 0) {
      let n = 0; for (let ty = 0.06; ty <= 0.22; ty += 0.02) for (let tx = 0.8; tx <= 0.97; tx += 0.02) if (claroPx(c.x - p + tx * p, c.y + ty * p)) n++;
      c.rotFraco = n >= 3;
    }
    // cor de uma casa (faixa de baixo, por dentro da borda): 1 roxo / 2 dourado / 0
    const corCel = c => { if (c.corC !== undefined) return c.corC; const vt = [0, 0, 0]; for (let t = 0.1; t < 0.9; t += 0.05) vt[corPx(d, (Math.round(c.y + 0.95 * p) * W + Math.round(c.x + t * p)) * 4)]++; return c.corC = vt[1] >= 10 ? 1 : vt[2] >= 10 ? 2 : 0; };
    // casa que é continuação do nome da casa da esquerda (texto claro atravessando a divisa, mesma cor):
    // item de 2 colunas, mesmo que a foto desenhe uma linha no meio (Osciloscópio, Cabo de dados)
    const atravessa = c => { let n = 0; for (let ty = 0.05; ty <= 0.24; ty += 0.01) for (let tx = -0.05; tx <= 0.05; tx += 0.01) if (claroPx(c.x + tx * p, c.y + ty * p)) n++; return n; };
    for (const c of cel) if (c.i > 0) { const e = C(c.i - 1, c.j); c.cont = !c.vazia && !e.vazia && e.rot && corCel(c) && corCel(c) === corCel(e) && atravessa(c) >= 40; }
    // junta casas vizinhas sem linha entre elas (a segunda não pode ter nome)
    const pai = cel.map((_, k) => k), raiz = k => { while (pai[k] !== k) k = pai[k] = pai[pai[k]]; return k; };
    for (let j = 0; j < NR; j++) for (let i = 0; i < NC; i++) {
      const a = C(i, j); if (a.vazia) continue;
      if (i + 1 < NC) { const b = C(i + 1, j), lb = linhaArm(g, cx[i + 1], cy[j], cx[i + 1], cy[j] + p); if (b.cont || (!b.vazia && (!b.rot || (b.rotFraco && (lb < 0.45 || (corCel(a) && corCel(a) === corCel(b))))) && lb < 0.6)) pai[raiz(j * NC + i + 1)] = raiz(j * NC + i); }
      if (j + 1 < NR) { const b = C(i, j + 1); if (!b.vazia && !b.rot && !b.cont && linhaArm(g, cx[i], cy[j + 1], cx[i] + p, cy[j + 1]) < 0.6) pai[raiz((j + 1) * NC + i)] = raiz(j * NC + i); }
    }
    const grupos = new Map();
    cel.forEach((c, k) => { if (c.vazia) return; const r = raiz(k); if (!grupos.has(r)) grupos.set(r, []); grupos.get(r).push(c); });
    // a foto desenhou linha dentro do item (ventoinha da PSU): sobra um pedaço com nome no canto e o resto em L.
    // Se o que falta no L for exatamente outro grupo da mesma área, é um item só
    for (const [r, l] of [...grupos]) {
      if (!grupos.has(r)) continue;
      const i0 = Math.min(...l.map(c => c.i)), i1 = Math.max(...l.map(c => c.i)), j0 = Math.min(...l.map(c => c.j)), j1 = Math.max(...l.map(c => c.j));
      if (l.length === (i1 - i0 + 1) * (j1 - j0 + 1)) continue;
      const falta = []; for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (!l.includes(C(i, j))) falta.push(C(i, j));
      const r2 = falta[0].vazia ? -1 : raiz(falta[0].j * NC + falta[0].i), l2 = grupos.get(r2);
      if (!l2 || l2.length !== falta.length || !falta.every(c => l2.includes(c))) continue;
      l.push(...l2); grupos.delete(r2);
    }
    const itens = [];
    for (const l of grupos.values()) {
      const i0 = Math.min(...l.map(c => c.i)), i1 = Math.max(...l.map(c => c.i)), j0 = Math.min(...l.map(c => c.j)), j1 = Math.max(...l.map(c => c.j));
      const cols = i1 - i0 + 1, rows = j1 - j0 + 1, ret = l.length === cols * rows;
      // cor do fundo: anel logo por dentro da borda do item
      const x = cx[i0], y = cy[j0], w = cols * p, h = rows * p, vt = [0, 0, 0];
      for (let t = 0.03; t < 0.97; t += 0.02) for (const [u, v] of [[t, 0.05 * p / h], [t, 1 - 0.05 * p / h], [0.05 * p / w, t], [1 - 0.05 * p / w, t]]) {
        const o = (Math.round(y + v * h) * W + Math.round(x + u * w)) * 4; vt[corPx(d, o)]++;
      }
      const tot = vt[0] + vt[1] + vt[2], cor = vt[1] >= tot * 0.35 && vt[1] > vt[2] ? 4 : vt[2] >= tot * 0.35 && vt[2] > vt[1] ? 5 : 0;
      itens.push({i: i0, j: j0, cols, rows, x, y, w, h, ret, cor, rot: C(i0, j0).rot, n: l.length});
    }
    // item com nome num formato que não existe (ex.: Chave Universal 1x1 + metade do Álbum embaixo = 1x3):
    // fica só a primeira linha com o nome; o resto vira pedaço sem nome (que se junta ao vizinho certo abaixo)
    const TAMS = new Set(["3x3"]); for (const id in ITENS) { const it = ITENS[id]; if (it.rarity === 4 || it.rarity === 5) { TAMS.add(it.size[0] + "x" + it.size[1]); TAMS.add(it.size[1] + "x" + it.size[0]); } }
    for (const a of [...itens]) {
      if (!a.rot || !a.ret || a.rows < 2 || TAMS.has(a.cols + "x" + a.rows)) continue;
      const resto = {...a, j: a.j + 1, rows: a.rows - 1, y: a.y + p, h: (a.rows - 1) * p, rot: false, n: a.cols * (a.rows - 1)};
      a.rows = 1; a.h = p; a.n = a.cols; itens.push(resto);
    }
    // nome que atravessa a divisa entre duas peças com nome, mesma cor e mesma altura (foto da maleta aberta do
    // KT Feromônio desenha uma linha no meio): é um item só, se o tamanho junto existir
    const juntarNome = () => { for (const a of itens) {
      if (a.morto || !a.rot || !a.ret || !a.cor) continue;
      const b = itens.find(o => !o.morto && o !== a && o.rot && o.ret && o.cor === a.cor && o.i === a.i + a.cols && o.j === a.j && o.rows === a.rows);
      const cb = b && C(b.i, b.j), at = cb ? atravessa(cb) : 0;
      if (!b || !TAMS.has((a.cols + b.cols) + "x" + a.rows) || (at < 40 && !(cb.rotFraco && at >= 25))) continue;
      a.cols += b.cols; a.w = a.cols * p; a.n += b.n; b.morto = true;
    } };
    juntarNome();
    // pedaço sem nome (ex.: a dobra do Álbum de Selos parece uma linha): junta com o vizinho da esquerda ou de cima
    // da mesma cor, se os dois formarem um retângulo
    for (let mudou = true; mudou;) {
      mudou = false;
      for (const a of itens) {
        if (a.rot || a.morto) continue;
        const viz = itens.find(b => !b.morto && b !== a && b.cor === a.cor && b.ret && a.ret &&
          ((b.i + b.cols === a.i && b.j === a.j && b.rows === a.rows) || (b.j + b.rows === a.j && b.i === a.i && b.cols === a.cols)));
        if (viz) {
          if (viz.i + viz.cols === a.i) viz.cols += a.cols; else viz.rows += a.rows;
          viz.n += a.n; viz.w = viz.cols * p; viz.h = viz.rows * p; a.morto = true; mudou = true; continue;
        }
        // pedaço sem nome dentro do retângulo de um item com nome (ex.: linha da foto da Bobina): é do item
        const dono = itens.find(b => !b.morto && b !== a && b.rot && b.cor === a.cor && !b.ret && a.i >= b.i && a.j >= b.j && a.i + a.cols <= b.i + b.cols && a.j + a.rows <= b.j + b.rows);
        if (dono) { dono.n += a.n; dono.ret = dono.n === dono.cols * dono.rows; a.morto = true; mudou = true; }
      }
    }
    juntarNome();   // de novo: as peças podem ter ficado inteiras só depois de juntar os pedaços sem nome
    // 3x3 = Bobina (o único item de 9 casas; não é do comerciante)
    for (const a of itens) if (!a.morto && a.rot && a.cols === 3 && a.rows === 3 && a.ret) a.bobina = true;
    for (let k = itens.length - 1; k >= 0; k--) if (itens[k].morto) itens.splice(k, 1);
    itens.sort((a, b) => a.j - b.j || a.i - b.i);
    return {p, x0: cx[0], y0: cy[0], NC, NR, itens, gaps: [...gaps], vazias: cel.filter(c => c.vazia && !c.gap).map(c => [c.i, c.j])};
  }
  // nome curto do armazém -> nome do item nos nossos dados (só os que não dá para deduzir do começo do nome)
  const APELIDOS_ARM = {"sso": "SSD", "chip process": "Processador", "chip processod": "Processador", "tambor de oleo": "Galão de Óleo", "tambor": "Galão de Óleo", "kt feromonio": "Kit de Teste de Feromônio", "kt feromon": "Kit de Teste de Feromônio", "kit de teste de feromonio": "Kit de Teste de Feromônio", "pacote pa": "Maço de Papel de Arroz", "pacote de papel de arroz": "Maço de Papel de Arroz", "unidade ups": "Nobreak (UPS)", "sergey": "Maquete do Satélite Sergey 1", "proc vector": "Processador Vetorial", "maq escrever": "Máquina de Escrever Antiga", "frag gungnir": "Fragmentos da Planta de Gungnir", "est eletronico": "Estetoscópio Eletrônico", "almotolia": "Garrafa de Óleo", "conjunto de cha": "Jogo de Chá de Luxo", "conjunto de cha sofisticado": "Jogo de Chá de Luxo", "kit de ferram": "Jogo de Ferramentas", "macaco": "Macaco Hidráulico", "quad": "Gibi Space Boy", "borracha dura": "Borracha Rígida Resistente a Impacto", "documento secreto": "Pasta", "nivelador": "Nível", "relogio": "Relógio de Pulso", "testador": "Testador de Estanqueidade", "examin": "Testador Portátil", "examinador portatil": "Testador Portátil", "an capac": "Analisador de Capacitância", "lata combust": "Galão de Combustível Portátil", "bala de canhao": "Projétil de Canhão", "binoculos de longo alcance": "Binóculo Telêmetro", "moeda comemor": "Moeda Comemorativa", "cpu": "Processador", "g phone": "Celular de Ouro", "cpv": "Processador", "mod do pont laser": "Módulo de Apontador Laser", "oculos de armacao": "Óculos de Aro Dourado", "cart de jogo": "Cartucho de Jogo", "ram": "Memória RAM", "estab": "Gimbal (Estabilizador)", "cartao toland": "Cartão de Acesso Toland", "kit ferramentas": "Kit de Ferramentas Militar", "album de selo": "Álbum de Selos", "algodao abafador": "Algodão Abafador de Som", "mon estudio": "Monitor de Estúdio", "inj bloquead": "Injetor Bloqueador", "cart de jogo": "Cartucho de Jogo", "luz de preenchimento portatil": "Luz de Preenchimento Portátil", "radio portatil": "Transceptor Portátil", "telefone dourado": "Celular de Ouro", "laptop": "Notebook", "camera de video": "Filmadora", "console de jogos": "Console de Videogame", "minerio de diamante": "Diamante Bruto", "cubo de rubik dourado": "Cubo de Ouro", "dea": "Desfibrilador Externo Automático", "carreg solar": "Carregador Solar"};
  const PARADAS = new Set(["de", "da", "do", "das", "dos", "e", "a", "o"]);
  // q (texto lido) contra n (nome do item): cada palavra lida tem que ser a palavra do nome, o começo dela
  // (abreviação: "Mon." = Monitor, "Cart." = Cartucho) ou quase igual (erro de leitura)
  // solto: a última palavra lida pode estar muito errada (só a primeira letra certa): vale pouco, mas não zera
  function notaAbrev(q, n, solto) {
    const qt = q.split(" ").filter(Boolean), nt = n.split(" ").filter(Boolean);
    let k = 0, soma = 0, nq = 0, letras = 0, pulou = 0;
    for (const [ix, t] of qt.entries()) {
      let best = 0, bk = -1;
      for (let m = k; m < nt.length; m++) {
        const u = nt[m];
        let cp = 0; while (cp < t.length && cp < u.length && t[cp] === u[cp]) cp++;
        const v = t === u ? 1 : t.length >= 3 && u.startsWith(t) ? 0.92 : t.length >= 4 && u.length >= 4 ? Math.max(dice(t, u) >= 0.7 ? dice(t, u) * 0.92 : 0, cp >= 4 ? Math.min(0.85, 0.5 + 0.05 * cp) : 0) : 0;
        if (v > best) { best = v; bk = m; }
        if (best === 1) break;
      }
      if (!best && solto && ix === qt.length - 1 && ix > 0 && t.length >= 3 && k < nt.length && nt[k][0] === t[0] && !PARADAS.has(t)) { best = 0.6; bk = k; }
      if (!best) { if (PARADAS.has(t)) continue; return 0; }
      for (let m = k; m < bk; m++) if (!PARADAS.has(nt[m])) pulou++;
      soma += best * t.length; nq += t.length; letras += t.length; k = bk + 1;
    }
    if (!nq || letras < 3) return 0;
    // palavras do nome puladas no meio ("Oleo" não é a "Garrafa de Óleo") valem menos
    if (pulou) return soma / nq - pulou * 0.1 - nt.slice(k).filter(u => !PARADAS.has(u)).length * 0.1;
    // nome com muitas palavras importantes não lidas vale um pouco menos
    const resto = nt.slice(k).filter(u => !PARADAS.has(u)).length;
    return soma / nq - resto * 0.1;
  }
  let ARM_NOMES = null;
  function nomesArm() {
    if (ARM_NOMES) return ARM_NOMES;
    const porPt = {}; for (const id in ITENS) porPt[semAc(nomeItem(ITENS[id]))] = ITENS[id];
    ARM_NOMES = {porPt, apel: {}};
    for (const [a, n] of Object.entries(APELIDOS_ARM)) if (porPt[semAc(n)]) ARM_NOMES.apel[a] = porPt[semAc(n)];
    for (const x of DADOS.extras || []) for (const a of x.apelidos || []) ARM_NOMES.apel[a] = ITENS[x.id];
    return ARM_NOMES;
  }
  // texto lido + cor (4 roxo / 5 dourado) + tamanho -> item, ou null. O fim do texto pode ter lixo (foto):
  // testa cada começo do texto e fica com o mais seguro
  function itemArmazem(texto, cor, cols, rows, ret) {
    // "Rubik" só existe no Cubo de Rubik Dourado (= Cubo de Ouro); a foto amarela embaralha o resto do nome
    if (/rubik/.test(semAc(texto)) && cor === 5) texto = "cubo de rubik dourado";
    const pal = semAc(texto).split(" ").filter(Boolean); if (!pal.length) return null;
    // amostras do evento (Turva, Purificada, Ativa): o usuário não quer. A Amostra Biológica entra
    if (/^am/.test(pal[0]) && pal[0].length <= 9 && !/^b/.test(pal[1] || "")) return null;
    // G-Phone = Celular de Ouro (contato 50.949 confere), mas no armazém ocupa 1x2: não filtra pelo tamanho
    if (pal[0] === "g" && /^ph/.test(pal[1] || "")) { const gp = nomesArm().apel["g phone"]; return gp && gp.rarity === cor ? gp : null; }
    // Anel de Diamante: no armazém o fundo é roxo (nos dados é dourado) -> não filtra pela cor
    if (/^an[ei]l?$/.test(pal[0]) && /^d/.test(pal[pal[1] === "de" ? 2 : 1] || "")) return nomesArm().porPt[semAc("Anel de Diamante")] || null;
    // Tanque de Propano (= Botijão de Propano, contato 12.360 confere): no armazém ocupa 1x2, nos dados 2x2
    if (pal[0] === "tanque" && /^p/.test(pal[pal[1] === "de" ? 2 : 1] || "")) { const bp = nomesArm().porPt[semAc("Botijão de Propano")]; return bp && bp.rarity === cor ? bp : null; }
    // Chave Hidráulica (dourada 2x1, deitada ou em pé): o OCR embaralha o nome ("Chose h IGnoUulica")
    if (cor === 5 && /^ch[a-z]{2,3}$/.test(pal[0]) && /^h/.test(pal[1] || "")) { const ch = nomesArm().porPt[semAc("Chave Hidráulica")]; if (ch && ret && ((cols === 2 && rows === 1) || (cols === 1 && rows === 2))) return ch; }
    // Carregador Solar ("Carreg. Solar", OCR "Carne: solar", "Corre g: solar"): contato 39.022 confere
    if (cor === 5 && /^c[aeo]r/.test(pal[0]) && pal.slice(1, 3).includes("solar")) return nomesArm().porPt[semAc("Carregador Solar")] || null;
    // Chave Universal (Chaveiro do Cartão de Acesso Universal) não é a Chave Hidráulica
    if (pal[0] === "chave" && !/^h/.test(pal[1] || "")) return null;
    // Moeda Inverno não é a Moeda Comemorativa (preço ainda desconhecido)
    if (pal[0] === "moeda") { if (!/^c/.test(pal[1] || "")) return null; const mc = nomesArm().apel["moeda comemor"]; return mc && mc.rarity === cor ? mc : null; }
    if (cols > 3 || rows > 3 || !Object.values(ITENS).some(i => i.rarity === cor && ((i.size[0] === cols && i.size[1] === rows) || (i.size[0] === rows && i.size[1] === cols)))) ret = false;   // tamanho que não existe (balão do jogo por cima)
    const N = nomesArm(), cabe = i => ret ? (i.size[0] === cols && i.size[1] === rows) || (i.size[0] === rows && i.size[1] === cols) : (i.size[0] <= cols && i.size[1] <= rows) || (i.size[1] <= cols && i.size[0] <= rows);
    const cands = Object.values(ITENS).filter(i => i.rarity === cor && i.contactPrice && cabe(i));
    const avaliar = (k, solto) => {
      const q = pal.slice(0, k).join(" "), qs = q.replace(/ /g, ""); if (qs.length < 3) return null;
      let best = null, bs = 0, seg = 0;
      for (const i of cands) {
        const n = semAc(nomeItem(i));
        let sc = Math.max(notaAbrev(q, n, solto), dice(qs, n.replace(/ /g, "")));
        for (const [a, j] of Object.entries(N.apel)) if (j === i) sc = Math.max(sc, q === a || qs === a.replace(/ /g, "") ? 1 : 0, notaAbrev(q, a, solto), dice(qs, a.replace(/ /g, "")));
        if (sc > bs) { seg = bs; bs = sc; best = i; } else if (sc > seg) seg = sc;
      }
      // caixa com tamanho estranho (balão do jogo por cima, casas juntadas): só nome quase exato
      return best && bs >= (ret ? 0.72 : 0.8) && bs - seg >= 0.06 ? best : null;
    };
    let melhor = null;
    // o começo mais comprido do texto que ainda bate com segurança (o fim pode ser lixo da foto).
    // Nome que continua ("Relógio de ...") não para no "Relógio" nem no "de"
    for (let k = 1; k <= Math.min(pal.length, 6); k++) {
      if ((k < pal.length && PARADAS.has(pal[k])) || PARADAS.has(pal[k - 1])) continue;
      melhor = avaliar(k, k === pal.length || k === 6) || melhor;
    }
    // nada: tenta parar antes do "de" ("Kit de limpeza de", "Cart. de JAGE"), com 2+ palavras de verdade
    if (!melhor) for (let k = Math.min(pal.length, 6); k >= 2 && !melhor; k--) {
      if (pal.slice(0, k).filter(w => !PARADAS.has(w)).length < 2 || PARADAS.has(pal[k - 1])) continue;
      melhor = avaliar(k, true);
    }
    // por último, só a primeira palavra inteira, se o resto saiu ruim ("Cabo de de" -> Cabo de Dados)
    if (!melhor && pal[0].length >= 3 && pal.length > 1 && (PARADAS.has(pal[1]) || pal[1].length < 3)) melhor = avaliar(1, false);
    return melhor;
  }
  // recorte do nome do item (canto de cima): item de 1 coluna quebra o nome em 2-3 linhas
  function recArm(src, it, p, curto) {
    const larg = Math.min(it.w, p * 2.6), alt = it.cols === 1 && !curto ? 0.64 * p : 0.36 * p;
    const r = recortar(src, it.x + 0.02 * p, it.y + 0.03 * p, it.x + larg - 0.03 * p, it.y + alt, Math.max(200, larg * 3));
    if (!r) return null;
    // letras cinza-claro viram preto no branco (o fundo colorido e a foto atrapalham a leitura)
    const cx = r.c.getContext("2d"), im = cx.getImageData(0, 0, r.c.width, r.c.height), d = im.data;
    for (let o = 0; o < d.length; o += 4) {
      const mn = Math.min(d[o], d[o + 1], d[o + 2]), mx = Math.max(d[o], d[o + 1], d[o + 2]);
      const v = mn >= 105 && mx - mn <= 45 ? 0 : 255; d[o] = d[o + 1] = d[o + 2] = v;
    }
    // tira manchas grandes (a foto do item, se for clara): letra tem no máximo ~0.2 casa de altura
    const W = r.c.width, H = r.c.height, maxH = 0.22 * p * r.esc, vis = new Uint8Array(W * H), pilha = [];
    for (let s0 = 0; s0 < W * H; s0++) {
      if (vis[s0] || d[s0 * 4]) continue;
      const comp = []; let y0 = H, y1 = 0; pilha.push(s0); vis[s0] = 1;
      while (pilha.length) {
        const q = pilha.pop(), x = q % W, y = (q - x) / W; comp.push(q); if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (const v of [x > 0 ? q - 1 : -1, x < W - 1 ? q + 1 : -1, y > 0 ? q - W : -1, y < H - 1 ? q + W : -1]) if (v >= 0 && !vis[v] && !d[v * 4]) { vis[v] = 1; pilha.push(v); }
      }
      if (y1 - y0 > maxH) for (const q of comp) d[q * 4] = d[q * 4 + 1] = d[q * 4 + 2] = 255;
    }
    cx.putImageData(im, 0, 0);
    return r;
  }
  // preço do mercado de um item: a leitura mais nova (tela de venda do site) ou a tabela dos vídeos do mercado
  function precoMercado(id) {
    const tab = DADOS.mercado && DADOS.mercado[id], tt = tab ? new Date(tab[1] + "T12:00:00").getTime() : 0;
    let v = null; for (let k = VENDAS.length - 1; k >= 0; k--) if (VENDAS[k].id === id && VENDAS[k].m != null) { v = VENDAS[k]; break; }
    if (v && v.t >= tt) return {m: v.m, t: v.t, lq: v.lq};
    return tab ? {m: tab[0], t: tt, tab: true} : null;
  }
  function decisao(i) {
    const pm = precoMercado(i.id); if (!pm) return {onde: "?", ganho: null};
    const ganho = pm.m - i.contactPrice;
    return {onde: ganho >= (VENDA_LIM[i.rarity] || 1e12) ? "MERCADO" : "CONTATO", ganho, pm};
  }
  const ARM = {diag: [], fotos: [], res: null, t: 0, visto: 0, cache: new Map(), fila: [], ocup: false, lidos: 0};
  let pipA = null;
  // assinatura do nome (blocos claros/escuros): o mesmo item lido de novo não precisa de outra leitura
  function assinArm(id, it, p) {
    const d = id.data, W = id.width, larg = Math.min(it.w, p * 2.6), alt = it.cols === 1 ? 0.64 * p : 0.36 * p;
    let s = it.cols + "x" + it.rows + "c" + it.cor + ":";
    for (let by = 0; by < 4; by++) for (let bx = 0; bx < 10; bx++) {
      let n = 0, c = 0;
      for (let yy = 0; yy < 3; yy++) for (let xx = 0; xx < 3; xx++) {
        const x = Math.round(it.x + 0.02 * p + (bx + (xx + 0.5) / 3) * (larg - 0.05 * p) / 10), y = Math.round(it.y + 0.03 * p + (by + (yy + 0.5) / 3) * (alt - 0.03 * p) / 4);
        const o = (y * W + x) * 4, mn = Math.min(d[o], d[o + 1], d[o + 2]), mx = Math.max(d[o], d[o + 1], d[o + 2]); n++; if (mn >= 105 && mx - mn <= 45) c++;
      }
      s += c >= 2 ? "1" : "0";
    }
    return s;
  }
  function verArmazem(src, id, img, agora) {
    if (!pipA || pipA.closed || agora - ARM.t < 700) return;
    if (ARM.fixo) { if (agora - ARM.t > 5000) { ARM.t = agora; desenharArmazem(); } return; }   // lista congelada pelo botão Fixar
    ARM.t = agora;
    const r = acharArmazem(id, img);
    if (!r || r.itens.filter(it => it.rot).length < 3) { desenharArmazem(); return; }
    ARM.visto = Date.now();
    for (const it of r.itens) {
      if (it.bobina && ITENS["x-indutor"]) { it.item = ITENS["x-indutor"]; continue; }   // Bobina = Indutor de Alta Frequência
      if (!it.cor || !it.rot || it.bobina) continue;
      it.sig = assinArm(id, it, r.p);
      // leitura sem item: tenta de novo depois de uns segundos (até 4 vezes), o OCR às vezes erra uma letra
      const c = ARM.cache.get(it.sig);
      if (c && (c.item || c.bob || c.tent >= 4 || Date.now() - c.t < 3000)) { it.item = c.item; it.texto = c.texto; if (c.bob) it.bobina = true; continue; }
      if (ARM.fila.some(f => f.sig === it.sig)) { it.lendo = true; continue; }
      const c1 = recArm(src, it, r.p), c2 = it.cols === 1 ? recArm(src, it, r.p, true) : null;
      if (c1) { ARM.fila.push({sig: it.sig, c1, c2, cor: it.cor, cols: it.cols, rows: it.rows, ret: it.ret}); it.lendo = true; }
    }
    // fica com a primeira leitura (o nome do item que o jogo mostra com o mouse em cima não estraga mais nada).
    // Leituras seguintes só completam: item reconhecido onde antes não tinha. O armazém rolado é juntado:
    // acha quantas linhas a tela andou comparando os itens, e vai somando as linhas novas (armazém inteiro).
    // "Limpar" lê de novo.
    for (const it of r.itens) it.borda = it.j === 0 || it.j + it.rows >= r.NR;
    const B = ARM.res;
    const cobre = (a, b) => a.i < b.i + b.cols && b.i < a.i + a.cols && a.j < b.j + b.rows && b.j < a.j + a.rows;
    let s = null, conflitos = 0;
    // a primeira coluna pode aparecer ou sumir (borda da tela): alinha as colunas pela posição x
    if (B) {
      const dc = Math.round((r.x0 - B.x0) / r.p);
      if (Math.abs(dc) <= 1 && Math.abs(r.x0 - B.x0 - dc * r.p) < r.p / 4) {
        if (dc < 0) { for (const b of B.itens) { b.i -= dc; b.x -= dc * r.p; } B.x0 = r.x0; B.NC -= dc; }
        else if (dc > 0) { for (const it of r.itens) { it.i += dc; it.x -= 0; } r.x0 = B.x0; r.NC += dc; }
        B.NC = Math.max(B.NC, r.NC); r.NC = B.NC;
      }
    }
    if (B && B.NC === r.NC && Math.abs(B.x0 - r.x0) < r.p / 4) {
      let bs = -1;
      for (let k = -r.NR; k <= B.NR; k++) {
        // a barra "Expandir Armazenamento" (linha vazia gap) tem que cair no mesmo lugar nas duas leituras
        const gB = new Set(B.gaps || []), gR = (r.gaps || []).map(g => g + k);
        if (gR.some(g => g >= 0 && g < B.NR && !gB.has(g)) || [...gB].some(g => g >= k && g < k + r.NR && !gR.includes(g))) continue;
        let ok = 0, ruim = 0;
        for (const it of r.itens) {
          if (!it.rot || !it.cor || it.borda) continue;
          const J = it.j + k; if (J < 0 || J + it.rows > B.NR) continue;
          const b = B.itens.find(b => b.i === it.i && b.j === J && !b.borda);
          if (b && b.cols === it.cols && b.rows === it.rows && b.cor === it.cor && !(b.item && it.item && b.item !== it.item)) ok++; else ruim++;
        }
        const nota = ok - ruim * 0.5 - Math.abs(k - (ARM.s || 0)) * 0.01;
        if (ok >= 3 && ok >= ruim * 2 && nota > bs) { bs = nota; s = k; }
      }
      // itens reconhecidos que não batem com o guardado (balão do jogo estraga 1 ou 2; 3 ou mais = armazém mudou)
      if (s !== null) for (const it of r.itens) {
        if (!it.item || it.borda) continue;
        const J = it.j + s;
        for (const b of B.itens) if (b.item && !b.borda && b.i < it.i + it.cols && it.i < b.i + b.cols && b.j < J + it.rows && J < b.j + b.rows && (b.item !== it.item || b.i !== it.i || b.j !== J)) { conflitos++; break; }
      }
    }
    ARM.mudou = B && (s === null || conflitos >= 3) ? (ARM.mudou || 0) + 1 : 0;
    // registro para o Diagnóstico: por que a leitura não juntou com a guardada
    if (B && ARM.mudou) {
      ARM.diag.push(`${new Date().toTimeString().slice(0, 8)} ${s === null ? "sem rolagem achada" : conflitos + " conflitos"} (${ARM.mudou}x) · nova ${r.NC}x${r.NR} p${r.p.toFixed(1)} x0 ${Math.round(r.x0)} y0 ${Math.round(r.y0)} rot ${r.itens.filter(i => i.rot && i.cor).length} · guardada ${B.NC}x${B.NR} x0 ${Math.round(B.x0)} · quadro ${img.w}x${img.h}`);
      if (ARM.diag.length > 60) ARM.diag.shift();
      if (src && src.toBlob && ARM.fotos.length < 6) src.toBlob(b => { if (b) { ARM.fotos.push(b); } }, "image/jpeg", 0.9);
    }
    // só troca tudo depois de 4 leituras seguidas (~3 s) diferentes: rolagem, balão ou um quadro ruim não apagam a lista
    if (!B || ARM.mudou >= 4) { if (B) ARM.diag.push(`${new Date().toTimeString().slice(0, 8)} LISTA TROCADA pela leitura nova`); ARM.res = r; ARM.mudou = 0; ARM.s = 0; }
    else if (s !== null) {
      ARM.s = s;
      // rolou acima do começo guardado: empurra o guardado para baixo
      if (s < 0) { for (const b of B.itens) b.j -= s; B.gaps = (B.gaps || []).map(g => g - s); B.NR -= s; s = 0; ARM.s = 0; }
      B.gaps = [...new Set([...(B.gaps || []), ...(r.gaps || []).map(g => g + s)])];
      for (const it of r.itens) {
        it.j += s;
        const sob = B.itens.filter(b => cobre(b, it));
        if (it.item || it.bobina || it.lendo) {
          // o guardado vale, a não ser que tenha sido lido cortado na beira da tela e agora está inteiro
          if (sob.some(b => (b.item || b.bobina || b.lendo) && !(b.borda && !it.borda) && !(frouxo(b) && !frouxo(it) && it.item))) continue;
          for (const b of sob) B.itens.splice(B.itens.indexOf(b), 1);
          B.itens.push(it);
        } else if (!sob.length) B.itens.push(it);
      }
      B.NR = Math.max(B.NR, r.NR + s);
    }
    lerFilaArm();
    desenharArmazem();
  }
  // item guardado numa caixa do tamanho errado (balão do jogo por cima juntou casas): uma leitura boa depois troca
  function frouxo(b) {
    if (!b.item) return false; const I = typeof b.item === "object" ? b.item : ITENS[b.item]; if (!I || !I.size) return false;
    return !((I.size[0] === b.cols && I.size[1] === b.rows) || (I.size[1] === b.cols && I.size[0] === b.rows));
  }
  function limparArmazem() { ARM.res = null; ARM.cache.clear(); ARM.fila = []; ARM.visto = 0; ARM.t = 0; desenharArmazem(); }
  async function lerFilaArm() {
    if (ARM.ocup || !ARM.fila.length) return;
    if (!worker2 || ocr2Ocupado || vendaOcup) { setTimeout(lerFilaArm, 300); return; }
    ARM.ocup = true; ocr2Ocupado = true;
    try {
      while (ARM.fila.length) {
        const f = ARM.fila.shift();
        let t = (await worker2.recognize(f.c1.c)).data.text.trim().replace(/\s+/g, " ");
        let item = itemArmazem(t, f.cor, f.cols, f.rows, f.ret);
        if (!item && f.c2) { const t2 = (await worker2.recognize(f.c2.c)).data.text.trim().replace(/\s+/g, " "); item = itemArmazem(t2, f.cor, f.cols, f.rows, f.ret); if (item) t = t2; }
        const bob = !item && f.cor === 5 && /^bob/.test(semAc(t));   // Bobina (dourada, 6 casas): não é do comerciante, fica apagada
        if (bob && ITENS["x-indutor"]) item = ITENS["x-indutor"];   // Bobina = Indutor de Alta Frequência
        ARM.cache.set(f.sig, {item, bob, texto: t, t: Date.now(), tent: ((ARM.cache.get(f.sig) || {}).tent || 0) + 1}); ARM.lidos++;
        if (ARM.cache.size > 600) ARM.cache.delete(ARM.cache.keys().next().value);
        if (ARM.res) for (const it of ARM.res.itens) if (it.sig === f.sig) { it.item = item; it.texto = t; it.lendo = false; if (bob) it.bobina = true; }
        desenharArmazem();
      }
    } catch (e) { console.warn("armazém", e); }
    finally { ARM.ocup = false; ocr2Ocupado = false; }
  }
  const kCurto = v => v >= 1e6 ? (v / 1e6).toFixed(1).replace(".", ",") + "M" : v >= 1000 ? Math.round(v / 1000) + "K" : String(Math.round(v));
  function armazemHtml(larg) {
    const r = ARM.res;
    const datas = Object.values(DADOS.mercado || {}).map(v => v[1]).sort(), dt = datas.length ? datas[datas.length - 1].split("-").reverse().slice(0, 2).join("/") : "-";
    const idade = ARM.visto ? Math.round((Date.now() - ARM.visto) / 1000) : null;
    const quando = ARM.fixo ? "lista fixada" : idade == null ? "abra o armazém no jogo" : idade <= 2 ? "lido agora" : `lido há ${idade < 60 ? idade + " s" : Math.round(idade / 60) + " min"}`;
    let h = `<div class="arm-top"><b>ARMAZÉM</b><span>${quando} · preços do mercado de ${dt} <button class="btn${ARM.fixo ? " arm-fixo" : ""}" id="armfixar" title="Congela a lista: o radar para de ler o armazém até você clicar de novo">${ARM.fixo ? "🔒 Fixado" : "Fixar"}</button> <button class="btn" id="armdiag" title="Salva o quadro e o registro para eu ver o erro">Diagnóstico</button> <button class="btn" id="armlimpar" title="Apaga a leitura e lê o armazém de novo">Limpar</button></span></div>
      <div class="arm-leg"><span class="v">✓ verde</span> = vender no mercado <span class="x">✕ vermelho</span> = vender no contato <span class="a">apagado</span> = não é roxo/dourado</div>`;
    if (!r) return h + `<div class="empty">Abra o armazém no jogo com o "Ouvir o jogo" ligado (compartilhando a janela do jogo). O radar lê os itens roxos e dourados que aparecem na tela.</div>`;
    const NRv = Math.max(1, ...r.itens.map(it => it.j + it.rows)), cel = Math.max(26, Math.min(86, Math.floor((larg - 4) / r.NC))), W = cel * r.NC, H = cel * NRv;
    let nm = 0, nc = 0, ler = 0, caixas = "", fundo = "";
    for (const it of r.itens) {
      let cols = it.cols, rows = it.rows;
      const i = it.item;
      // tamanho do item conhecido: usa ele (o balão do jogo por cima pode ter aumentado a caixa)
      if (i) { const [a, b] = i.size; if (!(a === cols && b === rows) && !(a === rows && b === cols)) { if (a <= cols && b <= rows) { cols = a; rows = b; } else if (b <= cols && a <= rows) { cols = b; rows = a; } } }
      const st = `left:${it.i * cel}px;top:${it.j * cel}px;width:${cols * cel - 3}px;height:${rows * cel - 3}px`;
      if (it.bobina) { fundo += `<div class="arm-it apag bob" style="${st}"><span class="nm">Bobina</span></div>`; continue; }
      if (!i) {
        if (it.lendo) ler++;
        // caixa grande demais (balão do jogo por cima juntou casas): desenha casa por casa
        if (cols > 3 || rows > 3) { for (let a = 0; a < cols; a++) for (let b = 0; b < rows; b++) fundo += `<div class="arm-it apag" style="left:${(it.i + a) * cel}px;top:${(it.j + b) * cel}px;width:${cel - 3}px;height:${cel - 3}px"></div>`; }
        else fundo += `<div class="arm-it apag${it.lendo ? " lendo" : ""}" style="${st}"></div>`;
        continue;
      }
      const dc = decisao(i), mk = dc.onde === "MERCADO", ct = dc.onde === "CONTATO";
      if (mk) nm++; else if (ct) nc++;
      const nome = nomeItem(i).replace(/ \(.*\)$/, "");
      const pe = mk ? `${cols > 1 ? "mercado " : ""}+${kCurto(dc.ganho)}` : ct ? "contato" : "sem preço";
      caixas += `<div class="arm-it ${i.rarity === 5 ? "dour" : "roxo"} ${mk ? "mk" : ct ? "ct" : "sp"}${cols === 1 ? " c1" : ""}" style="${st}" title="${nome} · contato ${kfmtV(i.contactPrice)} · mercado ${dc.pm ? kfmtV(dc.pm.m) : "?"}"><span class="nm">${nome}</span><i>${mk ? "✓" : ct ? "✕" : "?"}</i><span class="pe">${pe}</span></div>`;
    }
    h += `<div class="arm-grade" style="width:${W}px;height:${H}px;--cel:${cel}px">${fundo}${caixas}</div>`;
    h += `<div class="arm-res">Mercado: <b class="v">${nm} itens</b> · Contato: <b class="x">${nc} itens</b>${ler ? ` <span class="muted">· lendo ${ler}...</span>` : ""}</div>`;
    return h;
  }
  function desenharArmazem() {
    if (!pipA || pipA.closed) return;
    const d = pipA.document.getElementById("armlista"); if (d) d.innerHTML = armazemHtml(pipA.innerWidth - 24);
  }
  async function abrirArmazem() {
    try {
      if (pipA && !pipA.closed) { pipA.focus(); return; }
      if ("documentPictureInPicture" in window) pipA = await documentPictureInPicture.requestWindow({width: 560, height: 640});
      else { pipA = window.open("", "radar-armazem", "width=560,height=660"); if (!pipA) return; pipA.document.write("<!doctype html><html><head><meta charset=utf-8></head><body></body></html>"); pipA.document.close(); }
      const doc = pipA.document;
      doc.title = "Armazém";
      for (const st of document.querySelectorAll("style")) doc.head.appendChild(st.cloneNode(true));
      doc.documentElement.classList.add("pip");
      doc.body.innerHTML = `<div id="armlista"></div>`;
      doc.addEventListener("click", e => { if (!e.target.closest) return; if (e.target.closest("#armdiag")) { diagnostico(); return; } if (e.target.closest("#armlimpar")) { ARM.fixo = false; limparArmazem(); } else if (e.target.closest("#armfixar")) { ARM.fixo = !ARM.fixo; desenharArmazem(); } });
      pipA.addEventListener("resize", () => desenharArmazem());
      pipA.addEventListener("pagehide", () => { pipA = null; });
      const tick = setInterval(() => { if (!pipA || pipA.closed) { clearInterval(tick); return; } desenharArmazem(); }, 2000);
      desenharArmazem();
    } catch (e) { setStatus("Não consegui abrir a janela do armazém: " + (e.message || e)); }
  }
  let ultVer = -1, ultHover = null, ultUlt = null;
  function desenhar(forcar) {
    const hv = caixaAtual();
    const chave = mapa.versao + "|" + mapa.visivel + "|" + status + "|" + (S.ultimo && S.ultimo.hora) + "|" + etapaAtual() + "|" + naoReconhecido() + "|" + ladoVisivel();
    if (!forcar && chave === ultVer && hv === ultHover) return;
    ultVer = chave; ultHover = hv;
    const el = $("mapa1");
    if (el) el.innerHTML = htmlMapa(Math.min(el.clientWidth || 600, 640));
    const ev = $("visita1"); if (ev) ev.innerHTML = visitaHtml(false);
    const eh = $("hist1"); if (eh) eh.innerHTML = historicoHtml();
    if (pip && !pip.closed) {
      const d = pip.document.getElementById("pmapa");
      const vh = "";   // resumo da visita tirado da janela flutuante
      // janela larga: o aviso de vermelho fica numa coluna à direita (vazia quando não tem aviso).
      // janela estreita: o aviso aparece embaixo dos passos
      const largo = pip.innerWidth >= 560, lado = ladoHtml(), wEsq = largo ? Math.min(420, pip.innerWidth - 290) : pip.innerWidth - 20;
      const esq = painelHtml() + (!largo ? lado : "") + htmlMapa(wEsq) + (vh ? `<div class="pvis"><div class="row"><h3>RESUMO DA VISITA</h3><button class="btn" id="plvis">Limpar resumo</button></div>${vh}</div>` : "");
      const tp = pip.document.querySelector(".ptopo"); if (tp) tp.style.width = largo ? wEsq + "px" : "";
      d.innerHTML = largo ? `<div class="pcols"><div class="pesq" style="width:${wEsq}px">${esq}</div><div class="pdir">${lado}</div></div>` : esq;
    }
  }

  async function abrirFlutuante() {
    try {
      if (pip && !pip.closed) { pip.focus(); return; }
      if ("documentPictureInPicture" in window) {
        pip = await documentPictureInPicture.requestWindow({width: 680, height: 560});
      } else {
        pip = window.open("", "radar-mapa", "width=680,height=580");
        if (!pip) return;
        pip.document.write("<!doctype html><html><head><meta charset=utf-8></head><body></body></html>"); pip.document.close();
      }
      const doc = pip.document;
      doc.title = "Mapa do Comerciante";
      for (const st of document.querySelectorAll("style")) doc.head.appendChild(st.cloneNode(true));
      doc.documentElement.classList.add("pip");
      doc.body.innerHTML = `<div class="row ptopo"><b>RADAR</b><span><button class="btn" id="pdiag" title="Salva uma imagem e um relatório para mandar ao Claude">Diagnóstico</button> <button class="btn" id="plimpar" title="Apaga só o mapa do mercador">Limpar mapa</button></span></div><div id="pmapa"></div>`;
      doc.getElementById("plimpar").onclick = () => limparTudo();
      doc.getElementById("pdiag").onclick = () => diagnostico();
      doc.addEventListener("keydown", e => atalho(e));
      doc.addEventListener("click", e => { if (!e.target.closest) return; if (e.target.closest("#plvis")) limparVisita(); if (e.target.closest("#plado")) { ladoFechado = S.ultimo && S.ultimo.hora; desenhar(true); } const b = e.target.closest("[data-conf]"); if (b) confirmar(b.dataset.conf, b.dataset.item); });
      pip.addEventListener("resize", () => desenhar(true));
      pip.addEventListener("pagehide", () => { pip = null; });
      desenhar(true);
    } catch (e) { setStatus("Não consegui abrir a janela flutuante: " + (e.message || e)); }
  }

  // imagem do quadro atual + relatório (para mandar ao Claude)
  function diagnostico() {
    const hh = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
    const baixar = (url, nome) => { const a = document.createElement("a"); a.href = url; a.download = nome; document.body.appendChild(a); a.click(); a.remove(); };
    const hv = caixaAtual();
    const txt = [`quadro ${cv ? cv.width + "x" + cv.height : "-"} · ${Math.round(tempoQuadro)} ms por quadro · célula ${mapa.p} · visível ${mapa.visivel} · rolagem ${mapa.desloc}`,
      `OCR carregado: ${!!worker} ${!!worker2} falhou: ${ocrFalhou}`,
      `carga em cima: ${hv ? `${hv.cols}x${hv.rows} @${hv.x},${hv.y} ${hv.tipo} ${hv.preco}` : "-"} · S.tipo ${S.tipo} S.preco ${S.preco} S.tam ${S.tam}`,
      `realce agora: ${ultRz ? JSON.stringify({i: ultRz.i, d: ultRz.d, d2: ultRz.d2, base: ultRz.base}) : "-"} níveis: ${(Grade.realce.niveis || []).join(",")}`,
      "cargas: " + mapa.caixas.map(c => `${c.cols}x${c.rows}@${c.x},${c.y + mapa.desloc}:${c.tipo || "?"}:${c.preco || "?"}`).join(" | "),
      (typeof AUDIO !== "undefined" && AUDIO.t0 ? `áudio: ${AUDIO.modo} · recebido ${Math.round(100 * AUDIO.recebido / ((performance.now() - AUDIO.t0) / 1000 * SR))}% do tempo · buracos ${((AUDIO.lacunas || 0) / SR).toFixed(1)} s · vídeo ${video ? video.videoWidth + "x" + video.videoHeight : "-"}` : "áudio: -"),
      `escuta: ${PASSOS.n} comparações em ${Math.round((performance.now() - PASSOS.t0) / 1000)} s (${Math.round(PASSOS.ms || 0)} ms cada) · aba ${document.visibilityState} · rigor ${S.rigorFp}`,
      `venda: botão achado ${VDIAG.botao}x · leituras ${VDIAG.ocr} · lidas ${VDIAG.lidas} · sem OCR ${VDIAG.semOcr || 0} · último texto: ${VDIAG.texto}`,
      "sons que quase bateram (não reconhecidos):", ...QUASE.slice(-40),
      "armazém (leituras que não juntaram):", ...ARM.diag,
      "", ...DIARIO].join("\n");
    salvarArquivo(`diagnostico_${hh}.txt`, new Blob([txt + "\n\nERROS:\n" + LOG_ERROS.join("\n")], {type: "text/plain"}));
    if (cv && cv.width) cv.toBlob(b => b && salvarArquivo(`diagnostico_${hh}.png`, b), "image/png");
    ARM.fotos.forEach((b, k) => salvarArquivo(`diagnostico_${hh}_armazem${k + 1}.jpg`, b)); ARM.fotos = [];
    const w = typeof AUDIO !== "undefined" && AUDIO.wav(); if (w) salvarArquivo(`diagnostico_${hh}_audio.wav`, w);
    if (PASTA) setStatus(`Diagnóstico salvo na pasta ${PASTA.name}.`);
  }

  return {abrirArmazem, limparArmazem, armazemHtml, get __ARM() { return ARM; }, set __pipA(v) { pipA = v; }, verArmazem, __lb: linhaArm, __recArm: recArm, __arm: acharArmazem, itemArmazem, __rot: temRotulo, get ultimaPega() { return PEGAS.length ? PEGAS[PEGAS.length - 1].t : -1e9; }, __rz: () => ultRz, desfazer, visitaDe, ladoHtml, abrirVenda, limparVendas, desenharVenda, interpretarVenda, interpretarListagem, regioesListagem, itemPorNome, acharBotaoVenda, anotarVenda, anotarVisita, limparVisita, confirmar, apagarHistorico, historicoHtml, visitaHtml, melhor, painelHtml, htmlMapa, caixaEm, diagnostico, iniciar, parar, processar, caixaAtual, marcar, limpar, abrirFlutuante, desenhar, mapa, interpretar, carregarOcr, get worker() { return worker && worker2; }};
})();
function limparTudo() { S.ultimo = null; S.hist = []; Visao.limpar(); mostrar(); enviarCelular(); }
$("flutuante").onclick = () => Visao.abrirFlutuante();
$("diag").onclick = () => Visao.diagnostico();
$("limpar").onclick = limparTudo;
$("limpar2").onclick = limparTudo;
// atalho: tecla / do teclado numérico abre a janela flutuante (funciona com o site em foco)
function atalho(e) { if (e.code === "NumpadDivide" && !e.repeat && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName || "")) { e.preventDefault(); Visao.abrirFlutuante(); } }
document.addEventListener("keydown", atalho);
$("limparvis").onclick = () => Visao.limparVisita();
$("visita1").addEventListener("click", e => { const b = e.target.closest && e.target.closest("[data-conf]"); if (b) Visao.confirmar(b.dataset.conf, b.dataset.item); });
$("apagarhist").onclick = () => { if (confirm("Apagar todo o histórico de lucro e acertos?")) Visao.apagarHistorico(); };
setTimeout(() => Visao.desenhar(true), 0);
