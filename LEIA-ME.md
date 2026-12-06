# Radar do Comerciante (versão site)

Um arquivo só: `index.html`. Abra no **Chrome ou Edge** do PC (clique duas vezes). Nada para instalar.

## Como usar
1. Escolha o **mapa** e o **modo** da partida.
2. Se souber, escolha o **tipo** e o **preço** da carga (deixa as chances bem mais certas).
3. Clique em **Ouvir o jogo**, escolha a **janela do jogo** e marque **Compartilhar áudio**.
   Se a janela não tiver a opção de áudio, escolha **Tela inteira** e marque **Compartilhar áudio do sistema** (feche Discord e música).
4. No Comerciante: passe o mouse na carga, espere o preço e **arraste e solte**.
   O site mostra o item, a chance de vermelho, o valor esperado e o retorno.

## Mapa do Comerciante (janela flutuante)
Depois de clicar em **Ouvir o jogo**, clique em **Abrir janela flutuante**. Ela fica por cima do jogo (o jogo precisa estar em "Tela cheia sem borda").
- O site usa a imagem da janela compartilhada para achar o grid do Comerciante e desenhar uma cópia dele, com o nome curto de cada carga (verde = incomum, azul = rara).
- Passe o mouse na carga e espere o balão com o preço: o site lê o tipo e o preço sozinho (OCR no navegador; na primeira vez baixa uns 10 MB, precisa de internet) e marca a carga de amarelo.
- Arraste e solte: quando o som for reconhecido, a carga no mapa ganha as imagens dos itens possíveis com a %.
- **Limpar** apaga o mapa. Se abrir outro Comerciante, o mapa recomeça sozinho.

- **Tamanho da carga:** o site mede a carga no grid (2x2, 3x2, 1x2...) e só mostra e só compara itens desse tamanho. Uma carga 2x2 nunca mostra item 3x2.
- **Trocar de carga é instantâneo:** o jogo clareia a carga com o mouse em cima; o site vê isso em cada quadro (sem esperar a leitura de texto). Se a carga já foi lida antes, ou o tipo dela só tem um preço naquele mapa, ela já fica pronta na hora. O balão é lido logo depois só para confirmar.

**Rigor** (padrão 18): suba se aparecer item errado, desça se não reconhecer.

## Como o som é reconhecido
Primeiro por fingerprint (estilo Shazam): só os picos mais fortes do som, em pares, procurados no áudio. Aguenta outros sons tocando junto. Se o fingerprint não tiver certeza, usa a comparação do espectro inteiro (método antigo).

## Ensinar o site (deixa mais preciso)
Cada arrastada vira uma gravação na lista **Gravações**. Depois de abrir a carga, escolha o item que veio de verdade e clique em **Ensinar**.
O site guarda aquele som do seu jogo (no navegador, não some ao fechar) e passa a comparar com ele também. **Apagar aprendidos** desfaz tudo.
O som de pegar e o de soltar da mesma carga são somados, o que também ajuda.

## Ver no celular
Só funciona com o site **online** (aberto como arquivo, o celular não consegue abrir).
Jeito grátis: entre em https://app.netlify.com/drop e arraste a pasta `web` (ou só o `index.html`).
Abra o link que ele der no PC, clique em **Ver no celular** e aponte a câmera para o QR.
O resultado vai do PC para o celular por um canal aleatório no ntfy.sh (só os itens, nada mais).

## Para quem mexe no código
`src/template.html` é a página, `src/grade.js` acha o grid (cópia do grade.py/mapa.py), `src/visao.js` faz a leitura da tela e o mapa; `src/build.py` junta os dados (`detector/dados_merchant.json`, `nomes_pt.json`) e os 76 sons (`detector/sons`) dentro do `index.html`.
`src/fp.js` é o fingerprint. A comparação antiga é a mesma do detector v4 (`core.py`), com uma diferença: o "portão" de volume é +4 dB (no Python é +10), porque com +10 metade dos sons baixinhos era ignorada no teste.
