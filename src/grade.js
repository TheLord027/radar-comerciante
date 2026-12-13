// Acha o grid do Comerciante numa imagem (tons de cinza) e as caixas dele.
// Cópia em JavaScript do grade.py / mapa.py do detector. Só olha a imagem.
(function (raiz) {
"use strict";
const RAIO = 420, VAZIO = 10, MAX_CELULAS = 5;
// tamanhos de carga que existem no Comerciante (colunas x linhas); outro tamanho = leitura errada (ex.: balão por cima)
const TAM_OK = new Set(["1x1", "1x2", "2x1", "2x2", "2x3", "3x2"]);
const tamOk = c => TAM_OK.has(c.cols + "x" + c.rows);
let P_ESP = 0;   // tamanho de célula esperado (64 px em 1080p); 0 = sem preferência

// img = {w, h, d: Uint8Array (cinza)}
function linhas(img, x0, y0, x1, y1, eixo) {
  // pontuação de "linha fina" por coluna (eixo=1) ou linha (eixo=0) do retângulo
  const d = img.d, W = img.w;
  if (eixo === 1) {
    const n = x1 - x0, s = new Float32Array(n), rows = y1 - y0;
    for (let y = y0; y < y1; y++) {
      const o = y * W + x0;
      for (let j = 4; j < n - 4; j++) {
        const meio = Math.max(d[o + j - 1], d[o + j], d[o + j + 1]);
        if (meio < 52 || meio > 120) continue;
        const viz = Math.max(d[o + j - 4], d[o + j + 4]);
        if (meio - viz >= 12) s[j]++;
      }
    }
    for (let j = 0; j < n; j++) s[j] /= rows;
    return s;
  } else {
    const n = y1 - y0, s = new Float32Array(n), cols = x1 - x0;
    for (let i = 4; i < n - 4; i++) {
      const y = y0 + i;
      let c = 0;
      for (let x = x0; x < x1; x++) {
        const meio = Math.max(d[(y - 1) * W + x], d[y * W + x], d[(y + 1) * W + x]);
        if (meio < 52 || meio > 120) continue;
        const viz = Math.max(d[(y - 4) * W + x], d[(y + 4) * W + x]);
        if (meio - viz >= 12) c++;
      }
      s[i] = c / cols;
    }
    return s;
  }
}

function picos(s, lim) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] >= lim) { let j = i; while (j < s.length && s[j] >= lim) j++; out.push((i + j - 1) / 2); i = j; }
    else i++;
  }
  return out;
}
const mod = (a, p) => ((a % p) + p) % p;
function cabe(pc, p, tol, todas = null) {
  let melhor = [0, 0];
  for (const ref of pc) {
    const f = mod(ref, p);
    let ok = 0;
    for (const x of pc) { const r = mod(x - f, p); if (Math.min(r, p - r) <= tol) ok++; }
    if (ok > melhor[1]) melhor = [f, ok];
    if (todas && ok >= 2 && !todas.some(([g]) => Math.min(mod(g - f, p), p - mod(g - f, p)) <= tol)) todas.push([f, ok]);
  }
  return melhor;
}
function ajustar(pc, p, f, tol = 3.5) {
  const ks = [], xs = [];
  for (const x of pc) { const k = Math.round((x - f) / p); if (Math.abs(x - (f + k * p)) <= tol) { ks.push(k); xs.push(x); } }
  if (new Set(ks).size < 2) return [p, f];
  const n = ks.length, mk = ks.reduce((a, b) => a + b) / n, mx = xs.reduce((a, b) => a + b) / n;
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sxy += (ks[i] - mk) * (xs[i] - mx); sxx += (ks[i] - mk) ** 2; }
  const b = sxy / sxx, a = mx - b * mk;
  if (Math.abs(b - p) > 1.5) return [p, f];
  return [b, a];
}
function grade(sx, sy) {
  const px = picos(sx, 0.12), py = picos(sy, 0.12);
  let melhor = null; const cands = [];
  for (let p = 40; p <= 140; p++) {
    const [fx, okx] = cabe(px, p, 3.0), [fy, oky] = cabe(py, p, 3.0);
    if (okx < 3 || oky < 3) continue;
    cands.push([okx + oky, p, fx, fy]);
    if (!melhor || okx + oky > melhor[0]) melhor = [okx + oky, p, fx, fy];
  }
  if (!melhor) return null;
  // empate (ou quase) entre tamanhos: fica com o mais perto do esperado (evita achar meia célula)
  if (P_ESP) for (const c of cands) if (c[0] >= melhor[0] - 1 && Math.abs(c[1] - P_ESP) < Math.abs(melhor[1] - P_ESP) - 6) melhor = c;
  const [, p, fx0, fy0] = melhor;
  const [pxx, fx] = ajustar(px, p, fx0), [pyy, fy] = ajustar(py, p, fy0);
  // outras fases possíveis (linhas que não são do grid, como bordas do cabeçalho, podem enganar a fase)
  const ax = [], ay = []; cabe(px, p, 3.0, ax); cabe(py, p, 3.0, ay);
  const alt = (l, f0) => l.sort((a, b) => b[1] - a[1]).map(([f]) => f).filter(f => Math.min(mod(f - f0, p), p - mod(f - f0, p)) > 3).slice(0, 2);
  return {p: pxx, fx, py: pyy, fy, nota: melhor[0], altx: alt(ax, fx), alty: alt(ay, fy)};
}

// existe linha fina no segmento? (lim = retângulo permitido [x0,x1) da imagem)
function temLinha(img, lim, x0, y0, x1, y1) {
  const d = img.d, W = img.w, H = img.h;
  const fina = [];
  if (x0 === x1) {
    const x = x0;
    if (x < lim.x0 + 5 || x >= lim.x1 - 5) return true;
    for (let y = Math.max(0, y0 + 4); y < Math.min(H, y1 - 3); y++) {
      const o = y * W;
      fina.push(teste(Math.max(d[o + x - 1], d[o + x], d[o + x + 1]), d[o + x - 5], d[o + x + 5], d[o + Math.max(0, x - 10)], d[o + Math.min(W - 1, x + 10)]));
    }
  } else {
    const y = y0;
    if (y < 5 || y >= H - 5) return true;
    for (let x = Math.max(lim.x0, x0 + 4); x < Math.min(lim.x1, x1 - 3); x++) {
      fina.push(teste(Math.max(d[(y - 1) * W + x], d[y * W + x], d[(y + 1) * W + x]), d[(y - 5) * W + x], d[(y + 5) * W + x], d[Math.max(0, y - 10) * W + x], d[Math.min(H - 1, y + 10) * W + x]));
    }
  }
  if (fina.length < 8) return true;
  // 4 pedaços (como numpy.array_split); se algum for quase todo linha, é borda
  const n = fina.length, base = Math.floor(n / 4), sobra = n % 4;
  let i = 0;
  for (let k = 0; k < 4; k++) {
    const t = base + (k < sobra ? 1 : 0);
    let c = 0; for (let j = 0; j < t; j++) c += fina[i + j];
    i += t;
    if (t && c / t >= 0.7) return true;
  }
  return false;
}
function teste(meio, va, vb, va2 = va, vb2 = vb) {
  const viz = Math.max(va, vb), menor = Math.min(va, vb);
  // borda de uma carga revelada pela dica (fundo laranja + borda clara): um lado claro e uniforme, o outro escuro
  const claro = (a, b) => a >= 40 && b >= 40, escuro = (a, b) => a <= 32 && b <= 32;
  if ((claro(va, va2) && escuro(vb, vb2) && va - vb >= 15) || (claro(vb, vb2) && escuro(va, va2) && vb - va >= 15)) return 1;
  if (meio >= 120 && meio <= 230 && meio - viz >= 25) return 1;   // linha clara (borda da carga revelada)
  if (meio < 52 || meio > 120) return 0;
  return (meio - viz >= 12) || (meio - menor >= 25 && menor <= 35 && viz >= 90) ? 1 : 0;
}
function medianaRet(img, x1, y1, x2, y2) {
  const h = new Uint32Array(256); let n = 0;
  for (let y = Math.max(0, y1); y < Math.min(img.h, y2); y++) for (let x = Math.max(0, x1); x < Math.min(img.w, x2); x++) { h[img.d[y * img.w + x]]++; n++; }
  if (!n) return 0;
  let acc = 0; for (let v = 0; v < 256; v++) { acc += h[v]; if (acc * 2 >= n) return v; }
  return 255;
}

// grid perto do ponto (mx, my) -> {p, py, fx, fy} em coordenadas da imagem, ou null
function gradePerto(img, mx, my) {
  const x0 = Math.max(0, mx - RAIO), y0 = Math.max(0, my - RAIO), x1 = Math.min(img.w, mx + RAIO), y1 = Math.min(img.h, my + RAIO);
  if (x1 - x0 < 100 || y1 - y0 < 100) return null;
  const g = grade(linhas(img, x0, y0, x1, y1, 1), linhas(img, x0, y0, x1, y1, 0));
  if (!g) return null;
  g.fx += x0; g.fy += y0; g.altx = g.altx.map(f => f + x0); g.alty = g.alty.map(f => f + y0);
  return g;
}

// todas as caixas do grid, começando pela célula do ponto (mx, my).
// bal = retângulo do balão do jogo (caixas encostando nele ficam para depois)
function mapearGrade(img, mx, my, bal = null, maxCel = 24) {
  const gr = gradePerto(img, mx, my);
  if (!gr) return null;
  // testa a fase principal e as alternativas; fica com a que achar mais cargas de tamanho válido
  let melhor = null;
  // se achou meia célula (linhas fracas no meio das casas), tenta também o dobro
  for (const k of gr.p < 60 ? [1, 2] : [1])
    for (const fx of [gr.fx, ...(gr.altx || [])])
      for (const fy of [gr.fy, ...(gr.alty || [])])
        for (const dx of k === 2 ? [0, gr.p] : [0]) for (const dy of k === 2 ? [0, gr.py] : [0]) {
          const r = mapearFase(img, mx, my, bal, maxCel, gr.p * k, gr.py * k, fx + dx, fy + dy);
          r.nok = r.caixas.filter(tamOk).length;
          if (!melhor || r.nok > melhor.nok) melhor = r;
        }
  return melhor;
}
function mapearFase(img, mx, my, bal, maxCel, p, py, fx, fy) {
  const lim = {x0: Math.floor(Math.max(0, mx - (maxCel / 2 + 2) * p)), x1: Math.floor(Math.min(img.w, mx + (maxCel / 2 + 2) * p))};
  const bx = c => Math.round(fx + c * p), by = r => Math.round(fy + r * py);
  const cache = new Map();
  const lv = (c, r) => { const k = "v" + c + "," + r; if (!cache.has(k)) cache.set(k, temLinha(img, lim, bx(c), by(r), bx(c), by(r + 1))); return cache.get(k); };
  const lh = (c, r) => { const k = "h" + c + "," + r; if (!cache.has(k)) cache.set(k, temLinha(img, lim, bx(c), by(r), bx(c + 1), by(r))); return cache.get(k); };
  const dentro = (c, r) => bx(c) >= lim.x0 && by(r) >= 0 && bx(c + 1) < lim.x1 && by(r + 1) < img.h;
  const c0 = Math.floor((mx - fx) / p), r0 = Math.floor((my - fy) / py);
  const visto = new Set(), caixas = [];
  const fila = [[0,0],[-3,0],[3,0],[0,-3],[0,3],[-3,-3],[3,3],[-3,3],[3,-3],[-5,0],[5,0],[0,5],[0,-5]].map(([a, b]) => [c0 + a, r0 + b]);
  while (fila.length && visto.size < maxCel * maxCel) {
    const [c, r] = fila.shift();
    const key = c + "," + r;
    if (visto.has(key) || !dentro(c, r)) continue;
    if (Math.abs(c - c0) > maxCel || Math.abs(r - r0) > maxCel) continue;
    const comp = new Set(), pilha = [[c, r]]; let ok = true;
    while (pilha.length) {
      const [a, b] = pilha.pop(); const k = a + "," + b;
      if (comp.has(k)) continue;
      comp.add(k);
      if (comp.size > MAX_CELULAS * MAX_CELULAS || !dentro(a, b)) { ok = false; break; }
      if (!lv(a + 1, b)) pilha.push([a + 1, b]);
      if (!lv(a, b)) pilha.push([a - 1, b]);
      if (!lh(a, b + 1)) pilha.push([a, b + 1]);
      if (!lh(a, b)) pilha.push([a, b - 1]);
    }
    for (const k of comp) visto.add(k);
    if (!ok) continue;
    const cel = [...comp].map(k => k.split(",").map(Number));
    const cs = cel.map(v => v[0]), rs = cel.map(v => v[1]);
    const c1 = Math.min(...cs), c2 = Math.max(...cs), r1 = Math.min(...rs), r2 = Math.max(...rs);
    if ((c2 - c1 + 1) * (r2 - r1 + 1) !== comp.size) continue;
    const x1 = bx(c1), y1 = by(r1), x2 = bx(c2 + 1), y2 = by(r2 + 1);
    const noBalao = bal && !(x2 <= bal.x0 || x1 >= bal.x1 || y2 <= bal.y0 || y1 >= bal.y1);
    if (!noBalao && medianaRet(img, x1 + 6, y1 + 6, x2 - 6, y2 - 6) >= VAZIO)
      caixas.push({x: x1, y: y1, w: x2 - x1, h: y2 - y1, cols: c2 - c1 + 1, rows: r2 - r1 + 1});
    for (let a = c1; a <= c2; a++) fila.push([a, r1 - 1], [a, r2 + 1]);
    for (let b = r1; b <= r2; b++) fila.push([c1 - 1, b], [c2 + 1, b]);
  }
  return {p: Math.round(p), caixas};
}

// sem saber onde está o mouse: tenta vários pontos da tela e fica com o que achar mais caixas
function procurarGrade(img, bal = null) {
  const passo = Math.round(img.w / 7);
  let melhor = null;
  for (let y = Math.round(img.h * 0.3); y < img.h * 0.8; y += passo) {
    for (let x = Math.round(img.w * 0.4); x < img.w * 0.95; x += passo) {
      const r = mapearGrade(img, x, y, bal);
      if (r) r.nok = r.caixas.filter(tamOk).length;
      if (r && (!melhor || r.nok > melhor.nok)) melhor = r;
    }
  }
  return melhor && melhor.nok >= 3 ? melhor : null;
}

// carga com o mouse em cima: o jogo clareia o fundo dela (cinza ~18 -> ~29).
// bs = retângulos na tela; devolve {i, d} (índice e quanto está mais clara que as outras) ou null
function nivelCaixa(img, b) {
  const passo = Math.max(2, Math.round(Math.min(b.w, b.h) / 14)), v = [];
  for (let y = Math.max(0, Math.round(b.y + b.h * 0.3)); y < Math.min(img.h, b.y + b.h - 5); y += passo)
    for (let x = Math.max(0, b.x + 5); x < Math.min(img.w, b.x + b.w - 5); x += passo) v.push(img.d[y * img.w + x]);
  if (v.length < 12) return null;
  v.sort((a, c) => a - c);
  return v[Math.floor(v.length * 0.35)];   // fundo da carga (o ícone e o nome em branco ficam fora)
}
// bases[k] = nível normal daquela carga (sem o mouse); sem base usa a mediana das outras
function realce(img, bs, bases = null) {
  const nv = bs.map(b => nivelCaixa(img, b));
  const ok = nv.filter(v => v != null).sort((a, c) => a - c);
  if (ok.length < 3) return null;
  realce.niveis = nv;
  const base = ok[Math.floor(ok.length / 2)];
  let i = -1, d = 0, d2 = 0;
  nv.forEach((v, k) => { if (v == null) return; const x = v - (bases && bases[k] != null ? bases[k] : base); if (x > d) { d2 = d; d = x; i = k; } else if (x > d2) d2 = x; });
  return i >= 0 && d >= 5 && d - d2 >= 3 ? {i, d, d2, base} : {i: -1, d, d2, base};
}

// ------------------------------------------------------------------ mapa (caixas + rolagem)
class Mapa {
  constructor() { this.limpar(); }
  limpar() { this.caixas = []; this.desloc = 0; this.falhas = 0; this.visivel = false; this.ultima = null; this.versao = (this.versao || 0) + 1; }
  semente() {
    if (!this.caixas.length) return null;
    const c = this.caixas[Math.floor(this.caixas.length / 2)];
    return [c.x + c.w / 2, c.y + this.desloc + c.h / 2];
  }
  atualizar(achadas, p) {
    achadas = (achadas || []).filter(tamOk);
    // carga solta, longe de todas as outras, não é do grid (barra do jogo, botões...)
    const encosta = (a, b) => a !== b && a.x <= b.x + b.w + 8 && b.x <= a.x + a.w + 8 && a.y <= b.y + b.h + 8 && b.y <= a.y + a.h + 8;
    if (achadas.length >= 3) achadas = achadas.filter(a => achadas.some(b => encosta(a, b)));
    if (!achadas || !achadas.length) {
      this.falhas++;
      if (this.falhas >= 3 && this.visivel) { this.visivel = false; this.versao++; }
      return [];
    }
    this.falhas = 0;
    if (!this.visivel) { this.visivel = true; this.versao++; }
    this.p = p;
    let desloc = 0;
    if (this.caixas.length) {
      const votos = new Map();
      for (const a of achadas) for (const c of this.caixas)
        if (Math.abs(c.x - a.x) <= 3 && Math.abs(c.w - a.w) <= 3 && Math.abs(c.h - a.h) <= 3) { const d = a.y - c.y; votos.set(d, (votos.get(d) || 0) + 1); }
      let mais = 0;
      if (votos.size) {
        // votos com 1-3 px de diferença são o mesmo deslocamento (a imagem treme um pouco). Sem juntar, o voto
        // certo se dividia e uma fileira repetida (cargas iguais uma embaixo da outra) ganhava: o mapa ficava
        // deslocado e a carga com o mouse em cima virava a carga de cima
        const soma = d => { let s = 0; for (const [d2, v] of votos) if (Math.abs(d2 - d) <= 3) s += v; return s; };
        const cand = [...votos.keys()].map(d => [d, soma(d), votos.get(d)]);
        mais = Math.max(...cand.map(c => c[1]));
        const perto = cand.filter(c => Math.abs(c[0] - this.desloc) <= 3);
        const maisPerto = perto.length ? Math.max(...perto.map(c => c[1])) : 0;
        // fica no deslocamento atual se ele ainda tem quase tantos votos quanto o melhor
        const lista = maisPerto >= 0.7 * mais ? perto.filter(c => c[1] === maisPerto) : cand.filter(c => c[1] === mais);
        lista.sort((a, b) => b[2] - a[2] || Math.abs(a[0] - this.desloc) - Math.abs(b[0] - this.desloc));
        desloc = lista[0][0];
        if (maisPerto >= 0.7 * mais) mais = maisPerto;
      } else desloc = this.desloc;
      // não bate com o mapa guardado: não apaga nada (só o botão Limpar apaga), só espera bater de novo
      if (mais < Math.min(2, achadas.length)) return [];
    }
    this.desloc = desloc;
    const novas = [];
    for (const a of achadas) {
      const ym = a.y - desloc;
      if (a.mesclada) {
        // carga colorida que antes foi lida como vários pedaços: troca os pedaços pela carga inteira
        const dentro = this.caixas.filter(c => sobrepoe(c, a.x, ym, a.w, a.h));
        const mesma = dentro.length === 1 && Math.abs(dentro[0].x - a.x) <= 4 && Math.abs(dentro[0].y - ym) <= 4 && dentro[0].cols === a.cols && dentro[0].rows === a.rows;
        // pedaço de uma carga da mesma cor já guardada (balão do jogo em cima da carga revelada esconde parte dela):
        // não é arrasto, fica a guardada
        const parte = a.cor && a.semRot && dentro.some(c => (c.corN || c.cor) === a.cor && !(c.cols === a.cols && c.rows === a.rows) && c.cols * c.rows >= a.cols * a.rows);
        if (parte) continue;
        if (dentro.length && !mesma) {
          // se não couber nas guardadas, a carga colorida foi ARRASTADA para cá (o jogo deixa mudar a carga de lugar):
          // apaga o que estava aqui e traz o que já se sabia dela (item, foto) do lugar antigo
          const moveu = !dentro.every(c => c.x >= a.x - 4 && c.y >= ym - 4 && c.x + c.w <= a.x + a.w + 4 && c.y + c.h <= ym + a.h + 4);
          let velha = null;
          if (moveu && a.cor) velha = this.caixas.find(c => !dentro.includes(c) && (c.corN || c.cor) === a.cor && c.cols === a.cols && c.rows === a.rows) || null;
          const tirar = velha ? [...dentro, velha] : dentro;
          this.caixas = this.caixas.filter(c => !tirar.includes(c));
          if (tirar.includes(this.ultima)) this.ultima = null;
          if (velha) {
            const c = {...velha, x: a.x, y: ym, w: a.w, h: a.h};
            this.caixas.push(c); novas.push(c); this.versao++;
            continue;
          }
        }
      }
      if (a.inteira) {
        // carga colorida inteira que antes foi guardada em pedaços (a foto do item desenhou linha no meio)
        const dentro = this.caixas.filter(c => sobrepoe(c, a.x, ym, a.w, a.h));
        const tudoDentro = dentro.length && dentro.every(c => c.x >= a.x - 4 && c.y >= ym - 4 && c.x + c.w <= a.x + a.w + 4 && c.y + c.h <= ym + a.h + 4);
        const mesma = dentro.length === 1 && dentro[0].cols === a.cols && dentro[0].rows === a.rows;
        if (tudoDentro && !mesma) {
          const base = dentro.find(c => c.itens) || dentro.find(c => c.tipo) || {};
          this.caixas = this.caixas.filter(c => !dentro.includes(c));
          if (dentro.includes(this.ultima)) this.ultima = null;
          const c = {tipo: null, preco: null, itens: null, tent: 0, ...base, x: a.x, y: ym, w: a.w, h: a.h, cols: a.cols, rows: a.rows, cor: a.inteira};
          this.caixas.push(c); novas.push(c);
          continue;
        }
      }
      if (this.caixas.some(c => sobrepoe(c, a.x, ym, a.w, a.h))) continue;
      // cargas de 1 casa só aparecem nas primeiras fileiras do comerciante: uma de 1 casa mais para baixo é
      // uma casa vazia ou o arrasto (bug que criava um quadradinho em cima de outra carga)
      if (a.cols === 1 && a.rows === 1 && this.caixas.length >= 4) {
        const topo = Math.min(...this.caixas.map(c => c.y)), p = this.p || a.w;
        if (ym > topo + 1.6 * p) continue;
      }
      const c = {x: a.x, y: ym, w: a.w, h: a.h, cols: a.cols, rows: a.rows, tipo: null, preco: null, itens: null, tent: 0, cor: a.cor || null};
      this.caixas.push(c); novas.push(c);
    }
    if (novas.length) this.versao++;
    return novas;
  }
  caixaNaTela(sx, sy) { return this.caixas.find(c => c.x <= sx && sx < c.x + c.w && c.y <= sy - this.desloc && sy - this.desloc < c.y + c.h) || null; }
  // tela = mapa + desloc (desloc = quanto a lista rolou; para cima fica negativo)
  naTela(c) { return {x: c.x, y: c.y + this.desloc, w: c.w, h: c.h}; }
}
function sobrepoe(c, x, y, w, h, folga = 6) {
  return !(x + w - folga <= c.x || c.x + c.w - folga <= x || y + h - folga <= c.y || c.y + c.h - folga <= y);
}

const API = {nivelCaixa, realce, mapearGrade, procurarGrade, gradePerto, Mapa, tamOk, set pEsperado(v) { P_ESP = v; }, get pEsperado() { return P_ESP; }};
if (typeof module !== "undefined") module.exports = API; else raiz.Grade = API;
})(typeof window !== "undefined" ? window : globalThis);
