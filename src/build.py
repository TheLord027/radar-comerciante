"""Monta web/index.html com os dados e os sons embutidos (um arquivo só)."""
import base64, json, os, sys
AQUI = os.path.dirname(os.path.abspath(__file__))
DET = os.path.join(AQUI, '..', '..', 'detector')
SONS = sys.argv[1] if len(sys.argv) > 1 else os.path.join(DET, 'sons')
d = json.load(open(os.path.join(DET, 'dados_merchant.json'), encoding='utf-8'))
sys.path.insert(0, DET)
from merchant import NOMES_PT  # noqa
tipos_pt = {}
for pt, en in NOMES_PT.items(): tipos_pt.setdefault(en, pt)
dados = {
  'items': [{k: i[k] for k in ('id','name','size','soundId','rarity','referencePrice','contactPrice','iconUrl')} for i in d['items']],
  'pools': [{k: p[k] for k in ('profile','typeId','price','weight','weightTotal','items')} for p in d['pools']],
  'profiles': [{'id': p['id'], 'maps': p.get('maps') or []} for p in d['profiles']],
  'types': d['types'],
  'nomesPt': json.load(open(os.path.join(DET, 'nomes_pt.json'), encoding='utf-8')),
  'tiposPt': tipos_pt,
  'apelidos': NOMES_PT,
}
# preços do mercado (tirados dos vídeos do usuário): nome em português -> [preço, data]
VENDA = os.path.join(AQUI, '..', '..', 'venda', 'precos-mercado.json')
if os.path.exists(VENDA):
    npt = dados['nomesPt']; por_pt = {npt.get(i['name'], i['name']): i['id'] for i in d['items']}
    mk = json.load(open(VENDA, encoding='utf-8'))
    falta = [n for n in mk if n not in por_pt]
    assert not falta, falta
    dados['mercado'] = {por_pt[n]: v for n, v in mk.items()}
# itens do armazém que não caem do comerciante (preços lidos na tela de venda do usuário)
EXTRAS = os.path.join(AQUI, '..', '..', 'venda', 'itens-extras.json')
if os.path.exists(EXTRAS):
    dados['extras'] = json.load(open(EXTRAS, encoding='utf-8'))
    dados.setdefault('mercado', {})
    for x in dados['extras']: dados['mercado'][x['id']] = x['mercado']
sons = {}
for n in sorted(os.listdir(SONS)):
    if n.endswith('.ogg'):
        sons[n[:-4]] = base64.b64encode(open(os.path.join(SONS, n), 'rb').read()).decode()
assert len(sons) == 76, len(sons)
t = open(os.path.join(AQUI, 'template.html'), encoding='utf-8').read()
t = t.replace('/*DADOS*/null', json.dumps(dados, ensure_ascii=False, separators=(',', ':')))
t = t.replace('/*EVENTO*/', open(os.path.join(AQUI, 'evento.js'), encoding='utf-8').read())
t = t.replace('/*FP*/', open(os.path.join(AQUI, 'fp.js'), encoding='utf-8').read())
t = t.replace('/*VISAO*/', open(os.path.join(AQUI, 'visao.js'), encoding='utf-8').read())
t = t.replace('/*GRADE*/', open(os.path.join(AQUI, 'grade.js'), encoding='utf-8').read())
t = t.replace('/*SONS*/null', json.dumps(sons, separators=(',', ':')))
out = os.path.join(AQUI, '..', 'index.html')
open(out, 'w', encoding='utf-8').write(t)
print(out, os.path.getsize(out))
