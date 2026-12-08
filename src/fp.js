// ---------- fingerprint estilo Shazam: só os picos mais fortes do espectro, em pares ----------
const FP_HOP = 120, FP_FAN = 10, FP_DT = 30, FP_DF = 64;
// a.fim (opcional) = posição absoluta do fim do trecho no áudio capturado, múltipla de FP_HOP: aí os quadros já
// calculados na comparação anterior (0,12 s atrás) são reaproveitados em vez de refazer as ~300 FFTs toda vez
const FPC = {m: new Map(), ult: -1};
function fpEspectroDb(a) {
  if (a.fim != null && a.length >= N_FFT && (a.fim - a.length) % FP_HOP === 0) {
    if (a.fim < FPC.ult) FPC.m = new Map();
    FPC.ult = a.fim;
    const F = Math.floor((a.length - N_FFT) / FP_HOP) + 1, d = new Float32Array(F * B), k0 = (a.fim - a.length) / FP_HOP;
    for (let f = 0; f < F; f++) {
      let row = FPC.m.get(k0 + f);
      if (!row) { row = new Float32Array(B); fftMag(a, f * FP_HOP, row, 0); for (let i = 0; i < B; i++) row[i] = 20 * Math.log10(row[i] + 1e-7); FPC.m.set(k0 + f, row); }
      d.set(row, f * B);
    }
    if (FPC.m.size > 3 * F) for (const k of FPC.m.keys()) if (k < k0) FPC.m.delete(k);
    return {F, d};
  }
  if (a.length < N_FFT) { const b = new Float32Array(N_FFT); b.set(a); a = b; }
  const F = Math.floor((a.length - N_FFT) / FP_HOP) + 1, d = new Float32Array(F * B);
  for (let f = 0; f < F; f++) fftMag(a, f * FP_HOP, d, f * B);
  for (let i = 0; i < d.length; i++) d[i] = 20 * Math.log10(d[i] + 1e-7);
  return {F, d};
}
// picos: máximo local numa vizinhança de 5 quadros x 9 faixas, no máximo "porQuadro" por quadro
function fpPicos(S, rel, porQuadro, fundo, fundoDb) {
  const {F, d} = S; let mx = -1e9; for (let i = 0; i < d.length; i++) if (d[i] > mx) mx = d[i];
  const lim = mx - rel, out = [];
  for (let t = 0; t < F; t++) {
    const cand = [];
    for (let f = 0; f < B; f++) {
      const v = d[t * B + f];
      if (v < lim || (fundo && v < fundo[f] + fundoDb)) continue;
      let ok = true;
      for (let dt = -2; dt <= 2 && ok; dt++) { const tt = t + dt; if (tt < 0 || tt >= F) continue;
        for (let df = -4; df <= 4; df++) { const ff = f + df; if (ff < 0 || ff >= B || (dt === 0 && df === 0)) continue; if (d[tt * B + ff] > v) { ok = false; break; } } }
      if (ok) cand.push([v, f]);
    }
    cand.sort((a, b) => b[0] - a[0]);
    for (const [, f] of cand.slice(0, porQuadro)) out.push([t, f]);
  }
  return out; // ordenado por tempo
}
function fpHashes(pk, fan) {
  const H = [];
  for (let i = 0; i < pk.length; i++) {
    const [t1, f1] = pk[i]; let n = 0;
    for (let j = i + 1; j < pk.length; j++) {
      const [t2, f2] = pk[j], dt = t2 - t1;
      if (dt === 0) continue; if (dt > FP_DT) break;
      if (Math.abs(f2 - f1) > FP_DF) continue;
      H.push([((f1 >> 1) * 256 + (f2 >> 1)) * 32 + dt, t1]);
      if (++n >= fan) break;
    }
  }
  return H;
}
class Impressoes {
  constructor() { this.db = new Map(); this.n = []; this.sid = []; this.nome = []; }
  adicionar(sid, nome, audio) {
    const k = this.n.length;
    const H = fpHashes(fpPicos(fpEspectroDb(audio), 25, 4), 6);
    this.n.push(H.length); this.sid.push(sid); this.nome.push(nome);
    for (const [h, t] of H) { let l = this.db.get(h); if (!l) this.db.set(h, l = []); l.push(k * 100000 + t); }
  }
  // [{sid, nota, votos, nome}] do melhor para o pior (um por número de som)
  comparar(audio, permitidos) { return this.melhores(this.votar(audio), permitidos); }
  // votos de cada som (feito uma vez; melhores() filtra pelos sons permitidos)
  votar(audio) {
    const S = fpEspectroDb(audio);
    const fundo = new Float32Array(B), col = new Float32Array(S.F);
    for (let f = 0; f < B; f++) { for (let t = 0; t < S.F; t++) col[t] = S.d[t * B + f]; fundo[f] = mediana(col); }
    const H = fpHashes(fpPicos(S, 60, 15, fundo, 8), FP_FAN);
    const votos = new Map();
    for (const [h, t] of H) {
      const l = this.db.get(h); if (!l) continue;
      for (const v of l) { const k = Math.floor(v / 100000), tt = v % 100000; const key = k * 10000 + ((t - tt) >> 1) + 5000; votos.set(key, (votos.get(key) || 0) + 1); }
    }
    return votos;
  }
  melhores(votos, permitidos) {
    const melhor = new Map();
    for (const [key, v] of votos) {
      const k = Math.floor(key / 10000), sid = this.sid[k];
      if (permitidos && !permitidos.has(sid)) continue;
      const v2 = v + (votos.get(key + 1) || 0), nota = Math.min(1, v2 / Math.max(8, this.n[k]));
      const m = melhor.get(sid); if (!m || nota > m.nota) melhor.set(sid, {sid, nota, votos: v2, nome: this.nome[k]});
    }
    return [...melhor.values()].sort((a, b) => b.nota - a.nota);
  }
}
