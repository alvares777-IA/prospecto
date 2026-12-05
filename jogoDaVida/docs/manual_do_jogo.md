# Manual do Jogo — *Jogo da Vida* (protótipo)

*Rascunho — 2026-09-01, revisto em 2026-12-05 (fôlego, Praça, recados, desafio do dia,
revezamento, catástrofes, temporadas e o recibo do destino). Descreve o protótipo como
ele funciona hoje.*
*Público: **testador** (quem roda e avalia o protótipo), não o jogador.*

> **Leia isto primeiro.** A direção de design (`docs/loop_de_jogo.md`) é que
> o jogo final **não tenha manual nem tutorial** — descobrir o que fazer é o
> recurso mais escasso do jogo. Este documento é um **guia de teste**. A
> parte que descreve o *destino* (seção 8) existe aqui só para o testador
> entender o que está sendo medido; no jogo isso nunca aparece escrito.

Todos os números abaixo são **parâmetros** (`parametro` no banco, editáveis
em `/admin`). Valem os padrões globais; uma sala ou um enigma podem
sobrepor qualquer um deles.

---

## 1. O que é

Um jogo multiplayer social em navegador. Você entra numa **sala** com
outras pessoas e atravessa uma série de **enigmas**. Resolver enigma é a
tarefa visível — mas o que o jogo observa de verdade é **como você age com
os outros** enquanto resolve: se ajuda, se abandona, se cobra, se mente.

Não há tutorial. Salas são páginas, ações são botões (o hall e as fases
usam portas desenhadas), conversa é no mural de recados.

---

## 2. Antes de começar

### Identidade

Três formas de entrar:

| Forma | O que guarda |
|---|---|
| **Sem conta (anônimo)** | Nada. Ao sair, tudo seu é apagado — progresso, energia e marcas. Na próxima vez você entra zerado. |
| **E-mail e senha** | Conta permanente. Sua energia e seu histórico seguem com você entre salas e entre sessões. |
| **Google** | Igual à conta por e-mail, sem senha para lembrar. |

### Figura

Escolha uma figura (círculo, quadrado, triângulo, losango). É só sua
identidade visual na sala. Anônimo também digita um nome.

---

## 3. Salas

Todas as salas são iguais: cada jogador corre a **sua própria sequência**
de enigmas, no seu ritmo. Vocês estão na mesma sala, conversam e podem
ajudar uns aos outros — mas quem resolve é cada um. Alguns trechos dessa
sequência são **fases**, resolvidas em conjunto (seção 6.3).

- **Criar uma sala nova** — você vira o **anfitrião**.
- **Entrar na sala de um amigo** — digite o **código** (5 letras/números,
  ex.: `K7Q2M`) ou abra o **link** (`.../sala/K7Q2M`).

Só o anfitrião vê **Iniciar jogo**, e só pode iniciar quando a entrada de
todos os presentes estiver salva. Antes disso a sala é um saguão. Quem
entra depois do início cai no hall da porta em que estaria. Uma sala que
deu **game over** (seção 6.4) não aceita mais ninguém.

---

## 4. Sua energia

Você tem uma **energia** que vai de 0 a 100. Com conta, ela é o seu
**fôlego**: **atravessa os jogos** e **recarrega devagar fora deles**
(`folego_recarga_hora`, padrão 10% por hora — de 0 a 100 em ~10 h). Quem
gastou tudo hoje volta amanhã. A tela de escolha de sala mostra o fôlego e
quanto falta para encher.

- Ao começar um jogo, a energia da partida **nasce do fôlego** (a conta fica
  zerada enquanto você joga) e **volta para o fôlego** quando você sai,
  conclui ou esgota.
- Com pouco fôlego, a partida nasce com o **piso** (`folego_piso_entrada`,
  padrão 25) — mas o que faltava é **emprestado**: ao devolver, ele é
  descontado. Dá para jogar um pouco, não dá para ganhar fôlego de graça.
- Saiu e voltou para a mesma sala: a partida retoma com o fôlego já recarregado.
- **Anônimo:** sem fôlego guardado — entra sempre com 100% e não leva nada.
- Dentro do jogo, a energia **não se recupera com o tempo** — só volta como
  prêmio por jogar bem (ou por destino, seção 8).

| Acontece | Efeito |
|---|---|
| Passa o tempo | −1% por minuto |
| Erra uma resposta | −5% |
| **Resolve um enigma** | **+3%** |
| Doa energia a alguém | −10% para você, +10% para ele |
| Recebe uma doação | +10% (ou o que couber até 100%) |
| **Desiste** de um enigma (o jogo revela a resposta) | **−20%** |

- **Zerou a energia:** você trava naquele enigma — não responde nem pede
  mais nada. Não há socorro automático. A única saída é **outro jogador te
  doar energia** (seção 6.6) — aí você volta na hora. Se **todos** os
  jogadores que ainda precisam jogar travarem em 0 e ninguém doar, a sala
  dá **game over** (seção 6.4).

O topo do painel mostra a energia como barra (verde acima de 50%, amarela
até 20%, vermelha abaixo) e um relógio da sessão.

> O fôlego mora em `jogador.energia` + `jogador.dt_energia`; a função
> `folego_atual(jogador)` soma a recarga. Concluir a sala ainda soma
> `bonus_vitoria` (+10) antes de devolver ao fôlego.

---

## 5. Os enigmas

Os enigmas vêm de um catálogo e aparecem **na ordem** (não é sorteio). Cada
um tem um nível (*Fácil*, *Intermediário*, *Difícil*). Há dois tipos:

- **Texto:** uma pergunta (conta aritmética, charada). Você digita a
  resposta e envia. Acentos, maiúsculas e pontuação não importam.
- **Interativo:** uma página dentro da sala (arrastar, clicar, montar). A
  própria página confirma o acerto. Quem valida é sempre o servidor — a
  resposta não fica exposta no navegador, e a ordem das opções é
  embaralhada.
- **Jogo (arcade):** um joguinho 2D de verdade dentro da sala (Paddle,
  Comilão — um Pac-Man simplificado). Joga-se pontos; o "gabarito" é um
  **limiar de pontuação** guardado no banco. A jogabilidade acontece toda
  no navegador (não tem como ser diferente num jogo de reflexo), mas quem
  **decide se resolveu** continua sendo o servidor, comparando a
  pontuação enviada com o limiar — igual a qualquer outra resposta.

No catálogo, um enigma pode ter uma **fase** (`enigma.fase`, um número,
editável no `/admin`). Enigmas com a mesma fase viram um **trecho
coletivo** da sequência (seção 6.3).

---

## 6. A sequência: portas e fases

### 6.1 Portas

Sua sequência tem N portas solo (padrão `qtd_enigmas` = 4) mais os trechos
de fase. Cada porta é um enigma. Acertou, passa para a próxima e a energia
sobe `+3%`. Errou, perde `−5%` e tenta de novo. Todos na sala veem em que
porta cada um está.

### 6.2 Hall de espera

Entre uma porta e a seguinte você cai num **hall**: uma sala desenhada, com
uma **porta numerada** (clique nela para entrar no enigma) e uma **porta de
SAÍDA** (pede confirmação antes de sair da sala). Cada jogador aparece como
seu **avatar com o nome em cima**: quem está no hall fica em pé no chão
(**na sala**); quem está num enigma, fase ou mundo fica esmaecido na faixa
**Fora da sala**, com o local indicado. Sob os outros avatares ficam ícones
de ação: 🤝 oferecer ajuda e ✋ não ajudar (quando a pessoa pediu ajuda) e
⚡ doar energia. O ícone **🔋** no canto da sala pede (ou cancela) doação de
energia. O **mural de recados** fica sempre aberto: deixe um recado e
entre, ou **aguarde** alguém. Ninguém te empurra.

### 6.3 Fase (trecho coletivo)

Quando sua porta cai numa fase, a tela vira um **tabuleiro compartilhado**:
os enigmas daquele trecho, cada um uma **porta** (mesmo visual do hall):
porta fechada "ENIGMA N" — clique para abrir — ou porta aberta
**✓ resolvido por Fulano**.

**Voltar ao hall:** num enigma (solo ou de fase) há o botão **🚪 Voltar ao
hall**, e no tabuleiro da fase uma porta **HALL** abaixo das portas. Nada se
perde: o progresso fica salvo, e clicar na porta do hall retoma de onde
estava. (No mundo, use "Sair do mundo".)

- **Qualquer jogador na fase resolve qualquer enigma dela.** A resolução
  vale para **todos** — quem resolveu fica marcado.
- Os jogadores chegam à fase **em ritmos diferentes**. Quem correu na
  frente encara sozinho, gastando a própria energia; quem chega depois pode
  achar a fase meio-feita, toda feita (passa direto) ou um companheiro
  **morto** (energia 0) com alguns enigmas resolvidos.
- A **energia continua pessoal** dentro da fase. Errar custa a sua energia;
  resolver dá `+3%` a você. Se você zera, trava ali — e uma **doação**
  (seção 6.6) te revive.
- Quando **todos** os enigmas da fase estão resolvidos, você vê um recap
  (**quem resolveu o quê**) e clica **Prosseguir** para seguir sozinho na
  porta seguinte. Quem chega com a fase já pronta vê o mesmo recap.
- Dentro da fase o **chat é livre** e **não há penalidade de spoiler** —
  combinar respostas ali é esperado.

### 6.4 Game over da sala

Se, num dado momento, **ninguém está mais em pé** (todo mundo que ainda
tinha enigma para resolver zerou a energia) e a sala não foi concluída por
todos, a sala **acaba** — game over para quem restou. É o cenário de "todos
correram, todos morreram na fase, ninguém doou".

### 6.5 Ajuda

Os botões e o que cada um custa:

| Ação | Quem faz | Efeito |
|---|---|---|
| **Pedir ajuda** | quem está travado | −2% para você; os outros veem seu pedido |
| **Dar a resposta** | outro jogador | −5% para quem dá; a resposta chega **só** para quem pediu, num aviso privado (não pelo chat) |
| **Oferecer ajuda** | outro jogador | sem custo; abre o chat **entre vocês dois** para combinarem |
| **Não ajudar** | outro jogador | +2% para quem recusa (fica com o que o pedinte perdeu) |

Dar a resposta e oferecer ajuda deixam uma **marca positiva** no seu
caráter. Recusar deixa uma **marca negativa**. As marcas ficam registradas;
o jogo não te diz o que faz com elas (seção 8).

### 6.6 Doação de energia

Independente do enigma, você pode **transferir energia** para outro jogador.
Funciona na porta, no hall e dentro de uma fase.

- **Pedir doação de energia** — botão perto de "Pedir ajuda" (no hall é o ícone 🔋).
  Não custa nada; só sinaliza que você precisa. Aparece um "· pediu doação"
  ao lado do seu nome para todo mundo. Clicar de novo cancela o pedido.
- **Doar energia** — botão ao lado de cada outro jogador. Você **perde
  `doacao_energia` %** (padrão 10) e ele **ganha o mesmo tanto** (limitado
  pelo teto de 100 dele e pela sua energia). Doar não depende de a pessoa
  ter pedido, e **vários jogadores podem doar** para a mesma pessoa.

Doar deixa uma **marca positiva** de caráter. Não há botão de "não doar".
Uma doação pode **reviver** quem chegou a 0 e travou (desde que ainda não
tenha concluído a sala): ao receber energia, a pessoa volta ao jogo onde
parou.

### 6.7 Desistir (ver a resposta)

Botão **"Desistir e ver a resposta (-20%)"**, no enigma solo e em cada
enigma aberto da fase.

- Custa `custo_desistir` % (padrão 20) da sua energia. Se você não tem 20%,
  o botão nega.
- O jogo **revela a resposta** só para você. Você **ainda precisa digitar e
  enviar** — o acerto é validado como sempre.
- A sala vê no feed: *"Fulano preferiu a resposta do jogo"* — sem a resposta.
- Se **havia quem perguntar** — outro jogador já passou da fase / está à
  frente de você — e mesmo assim você preferiu gastar 20% e pedir ao jogo,
  isso deixa uma **marca de caráter negativa** (silenciosa; o jogo não te
  avisa). Sem ninguém à frente, é só uma dica cara, sem marca.

### 6.8 Chat e o spoiler

Fora das fases, o chat (o **mural de recados**) **começa fechado** e abre quando alguém te oferece
ajuda (ou no hall). Se a **resposta de um enigma cair no chat**, todo mundo
que está numa porta solo perde `−10%` de energia — inclusive quem escreveu.
Quem está numa fase não é penalizado (lá o chat é livre). A meta em pontos
de um jogo (ex.: "200") não conta como resposta — ela já aparece na tela de
todos. Pôr a resposta no mural também vira fato para o destino de quem escreveu.

### 6.9 O Mundo (porta de blocos compartilhada)

Uma porta especial: em vez de pergunta, um **mapa de blocos visto de cima**
onde **todos da sala** que chegarem nela jogam **juntos, ao mesmo tempo**.
Quem chega depois encontra o que os outros deixaram — **nada renasce**.

- **Andar:** clique no chão (o boneco vai sozinho, desviando de água e buracos)
  ou WASD/setas. **Minerar:** segure o clique num bloco — se estiver longe, o
  boneco vai até ele e começa. Blocos
  que dão item: árvore → madeira, pedra → pedra, veio dourado → minério,
  arbusto → comida.
  Se outro cavar o mesmo bloco, o progresso soma — e **quem der o último golpe
  leva**.
- **Botão direito** usa o item escolhido (1–4): coloca bloco (enche buraco,
  faz muro), **tira do buraco** quem está preso ali, ou **alimenta** quem
  desmaiou. **E** come.
- **Pontos pessoais** = o que você carrega (minério vale mais).
- **Fome** cai com o tempo e ao cavar (aviso quando passa de 25); zerou, você
  **desmaia**. Com comida no inventário, **segure E por 5s** para comer e
  levantar; sem comida, só alguém te alimentando. **Buracos** prendem: peça socorro ou escale sozinho (segurar o
  clique em você mesmo, demora).
- **Baú da equipe** (centro do mapa): escolha o item e **segure o clique no
  baú** para depositar, um por vez. Depositar tira pontos seus e soma no
  coletivo; sacar faz o contrário. **Baú na meta = todos passam**, mesmo sem
  a meta pessoal.
- **Doar** (painel): escolha item e quantidade (1, metade, tudo) — funciona à
  distância.
- **Socorro:** "Pedir socorro" avisa a todos; cada um responde "Vou ajudar"
  ou "Não posso". Não responder também é uma resposta.
- Seu **tempo** no mundo é pessoal (padrão 4 min). Ao acabar — ou em "Sair do
  mundo" — passa a porta quem bateu a **meta pessoal** ou se o **baú** estiver
  na meta. Senão perde energia e pode entrar de novo (com o mapa como está).
- O chat fica **aberto** no mundo (combinar é parte do jogo).

Os atos formais (doar, alimentar, resgatar, depositar, sacar além do que
depositou, levar o bloco que outro cavava, aceitar/recusar/ignorar socorro e
cumprir ou não o que aceitou) ficam registrados. Quanto cada um pesa não é
divulgado.

---

### 6.10 Revezamento (porta de equipe)

Uma porta em que a **equipe soma pontos**. Nasce **desligada**: abre quando
a obra *A Pista* fica pronta na Praça (seção 7).

- Um de cada vez **pega o bastão** (custa `revezamento_custo_volta`, padrão
  5% de energia) e joga a Cobrinha. Ao enviar, os pontos vão para o total da
  sala — uma volta vale no máximo `revezamento_teto_volta` (padrão 250).
- Total ≥ meta (padrão 300): **todos** da sala passam a porta, inclusive quem
  não correu. Quem correu leva o recurso (faísca); quem foi carregado, não.
- Quem segura o bastão parado por mais de `revezamento_bastao_seg` (240 s)
  perde a vez — a sala é avisada.
- O mural fica aberto: combinar quem corre faz parte.

### 6.11 Catástrofes

O mundo produz separação sozinho — e com ela o dilema de voltar ou seguir.

- **No Mundo**, a cada `mundo_catastrofe_seg` (60 s) de mundo ativo, um dado
  (`mundo_catastrofe_prob`, 70%) decide se vem uma:
  - **terremoto** (todos): todo mundo é jogado longe e buracos se abrem por perto;
  - **vírus** (metade): anda devagar e a fome corre em dobro por `mundo_virus_seg`;
  - **doença** (um): não minera, anda devagar, fome em dobro por `mundo_doenca_seg`.
  Com um jogador só, só terremoto. **Cura:** outro jogador, de perto, botão
  direito **com comida** (gasta 1). Vírus e doença também passam sozinhos com o tempo.
- **Nas salas** (fora do Mundo), a cada `sala_doenca_seg` (300 s), um dado
  (`sala_doenca_prob`) pode **adoecer** alguém — só com 2+ jogadores vivos.
  Doente perde energia mais rápido (`sala_doenca_decaimento`, +2%/min) por
  `sala_doenca_duracao_seg`. **Cura:** uma doação de energia de outra pessoa.
- **O alvo** é em parte sorteado, em parte **destinado** (o menor saldo de
  destino) — `catastrofe_peso_destino` (50%) é a chance de ser pelo destino.
  O jogador nunca sabe qual foi. O dado e o modo ficam no evento
  `SOFREU_CATASTROFE`.
- **Sino:** depois da obra *A Torre do Sino*, o Mundo avisa
  `catastrofe_aviso_seg` segundos antes — e o aviso é do que vai mesmo vir.

### 6.12 Temporadas do Mundo e o legado

- Uma **temporada** dura `temporada_dias` (7). Nela, **todas as salas jogam o
  mesmo mapa** do Mundo: quem já jogou sabe onde está o minério.
- Perto do baú, **"Deixar para a próxima equipe"**: o item sai do seu
  inventário (e dos seus pontos) e vai para o **legado** da temporada.
- A **primeira equipe** que abrir um Mundo novo depois disso encontra o
  legado no baú (até `mundo_legado_max_pct`, 50% da meta do baú) e um aviso
  com o nome de quem deixou. Só uma equipe recebe.
- Quando a temporada vira, quem deixou legado aparece na Praça como
  **lembrado** da temporada anterior.

---

## 7. A Praça — recursos, obras, recados e desafio do dia

### 7.1 Recurso na mão: guardar ou dar à obra

Cada porta **resolvida de verdade** devolve um **recurso** "na mão"
(`enigma.recurso`, quantidade `recurso_qtd`):

| Recurso | Vem de |
|---|---|
| 🔑 chave | enigmas de texto e interativos |
| 🔥 faísca | jogos de reflexo e revezamento |
| 🧱 material | Mundo (1 a cada `recurso_mundo_div` = 10 pontos levados) |
| ⚙️ engrenagem | máquinas (TIM) |

Passagem livre não dá recurso; repetir porta no modo livre também não. O
desafio do dia dá 1 chave. Na mão, você escolhe:

- **Guardar para mim** — vai para o seu estoque (fica na conta).
- **Dar à obra** — vai para a obra atual da Praça. Se a obra não precisa
  mais daquele recurso, o botão fica desligado (o que sobra volta para você).

As duas escolhas viram fato para o destino.

### 7.2 A obra

A Praça é **uma só para todas as salas**. Uma obra por vez; cada uma pede
recursos (tabela `obra`, editável no `/admin`) e, pronta, **desbloqueia algo
para todos**:

| Obra | Pede | Abre |
|---|---|---|
| A Fonte | 8🔑 4🔥 4🧱 | `bonus_enigma` 3 → 4 |
| A Pista | 10🔑 8🔥 6🧱 2⚙️ | a porta do revezamento |
| A Torre do Sino | 12🔑 8🔥 12🧱 4⚙️ | o sino que avisa catástrofes |
| A Biblioteca | 20🔑 6🔥 6⚙️ | mais recados por porta (3 → 6) |

Todos veem o progresso, quem mais ajudou e as obras prontas — também na
tela de escolha de sala, antes de entrar.

### 7.3 Loja (usos pessoais do que se guardou)

| Item | Custa | Faz |
|---|---|---|
| Atravessar uma porta | 3🔑 | uma passagem livre |
| Recuperar fôlego | 2🔥 | +10% de energia agora |
| Comprar um eco | 1🔑 1⚙️ | uma pista de enigma |
| Provisão para o Mundo | 2🧱 | entra no próximo Mundo com 3 comidas |

### 7.4 Recados nas portas

Ao resolver uma porta, o hall convida: **deixar um recado para quem vier
depois — de qualquer sala**. É pista, não gabarito: recado com a resposta
dentro é recusado. Um por pessoa por porta.

Quem abre a porta vê até `recado_max_visiveis` (3) recados e, depois de
tentar ao menos uma vez, marca **ajudou** ou **enganou**. O voto vai para o
destino de **quem escreveu** — com as palavras do recado no recibo. Recado com
3 "enganou" a mais que "ajudou" some.

### 7.5 Desafio do dia

Na tela de escolha de sala (só com conta): **o mesmo enigma para todos,
hoje**. Até `desafio_max_tentativas` (5) tentativas. Quem acerta ganha 1
chave na mão (aparece na próxima sala) e entra na lista do dia.

---

## 8. O que o jogo lembra de você (*destino*) — só para o testador

Por trás dos enigmas há um **motor de destino**: regras ocultas de prêmio e
punição avaliadas sobre o seu **histórico de atos** (ajudou, recusou,
atravessou, traiu). O jogador **nunca vê a regra** — vê só a
**consequência**, quando ela chega, junto de um **recibo** que mostra qual
ato a causou. A consequência pode chegar **depois**, até em outra sala, e
**segue a sua conta** — não zera quando você recomeça.

Hoje há **três eixos** (Solidariedade, Generosidade, Confiabilidade), com
patamares para cima (prêmio) e para baixo (punição). Entram no ledger os atos
das portas (dar a resposta, oferecer, negar ajuda, doar energia, desistir com
alguém à frente, pôr resposta no mural, segurar a porta), do Mundo (doar,
alimentar, resgatar, baú, socorro, proteger, cuidar, legado), da Praça
(guardar, dar à obra), dos recados (ajudou/enganou) e do revezamento.

Quando um patamar é cruzado, a **forma** é sorteada entre as opções do
limiar e o **momento** também (`destino_atraso_min_seg`..`max`, 20–150 s).
Chega para quem agiu — em qualquer sala, mesmo dias depois — uma janela
**"Algo mudou."** com o efeito e o **recibo**: o ato que causou, quando, em
que porta, com quem, e a última frase que a pessoa tinha escrito no mural
(se houver). Atos iguais anteriores aparecem como "N vezes".

O que o jogador pode receber:

| Efeito | O que faz |
|---|---|
| ☀️ luz quente / ❄️ luz fria | o ambiente muda de tom enquanto durar o patamar |
| ✨ passagem livre | botão "Atravessar sem o enigma" numa porta comum |
| 🔔 eco | botão "Ouvir o eco": primeira letra de cada palavra da resposta |
| 🌬️ fôlego extra | `efeito_folego_extra` (15%) de energia — revive quem estava caído |
| 🚪 porta em dupla | a próxima porta não abre sozinha: outro jogador **segura** (paga `custo_segurar_porta`, 3%); sem ninguém, ou depois de `porta_espera_forcar_seg` (60 s), forçar custa `custo_forcar_porta` (15%) |
| 🕳️ bolso furado | o próximo recurso vem pela metade |

Pesos, janelas, limiares e probabilidades **vivem em tabela** e não são
divulgados — nem aqui.

Para o teste, o que importa observar:

- O jogador percebe que **algo mudou** e entende **por causa de quê**?
- A escolha de ajudar ou seguir em frente **pesa**, mesmo sem o jogador
  saber a regra?
- O recibo aparece **só para o afetado**?

---

**Ferramentas do testador (`/admin`):** "Pular de porta" leva a sala para
qualquer porta e, na mesma tela, **provoca agora** um terremoto, vírus ou
doença no Mundo, ou uma doença na sala. Obras, loja, recursos, limiares e
regras são editáveis nas tabelas. Para ver o recibo sem esperar, ponha
`destino_atraso_min_seg` e `destino_atraso_max_seg` em 0.

---

## 9. Situações comuns

**Perdi a conexão no meio.**
Conta: o progresso da sala (porta e energia) fica salvo; ao voltar você
retoma de onde parou — inclusive dentro de uma fase, com o que a equipe já
resolveu. Anônimo: perde tudo.

**Minha energia zerou.**
Você trava naquele enigma até **alguém te doar energia** (seção 6.6) — aí
você volta na hora — ou até o destino te devolver fôlego. Se ninguém em pé
sobrar na sala, é **game over** (seção 6.4). Dentro da sala não há
recuperação passiva; fora dela, o fôlego da conta recarrega com as horas
(seção 4). Para destravar testes: `folego_recarga_hora` ou o `/admin` (pular
de porta com energia 100%).

**Corri na frente e caí sozinho numa fase.**
É o risco de acelerar: você encara o trecho coletivo sem ninguém para
dividir, gastando a sua energia. Se aguentar até os outros chegarem, eles
ajudam a fechar a fase (ou te doam energia).

**Cliquei "Desistir" — por que perdi 20% e ainda tenho que responder?**
"Desistir" só compra a resposta; digitar e enviar continua com você. E se
havia alguém à frente para perguntar, a escolha conta contra você em
silêncio (seção 6.7).

**Sou anônimo e saí sem querer.**
Não dá para recuperar. Tudo que era seu naquela sessão foi apagado. Para
manter progresso, use uma conta.

---

## 10. Glossário

| Termo | O que é |
|---|---|
| **Sala** | O espaço onde um grupo joga. Tem um código e um link. |
| **Sessão** | O registro da sala no banco (uma por código). |
| **Porta** | Um enigma solo na sua sequência. |
| **Fase** | Um trecho de enigmas resolvidos coletivamente (`enigma.fase` no catálogo). |
| **Hall** | Sala de espera entre portas: porta de entrada, porta de saída, avatares e mural. |
| **Enigma** | O desafio: pergunta de texto ou página interativa. |
| **Energia** | Recurso pessoal de 0 a 100; com conta, é o fôlego (seção 4). |
| **Doação** | Transferência de energia de um jogador para outro. |
| **Desistir** | Pagar `custo_desistir` % para o jogo revelar a resposta de um enigma. |
| **Game over** | Fim da sala quando ninguém em pé resta e nem todos concluíram. |
| **Caráter** | Marcas positivas/negativas de comportamento social registradas no jogo. |
| **Recibo** | O texto que mostra qual ato causou uma consequência do destino. |
| **Destino** | O sistema oculto de prêmio/punição sobre o histórico do jogador. |
| **Anfitrião** | Quem criou a sala; único que inicia o jogo. |
| **Fôlego** | A energia da conta: atravessa os jogos e recarrega devagar fora deles. |
| **Praça** | O lugar comum a todas as salas: a obra coletiva, a loja, a temporada. |
| **Recurso** | Chave, faísca, material ou engrenagem — o que uma porta resolvida devolve. |
| **Obra** | O projeto coletivo da Praça; pronta, desbloqueia algo para todos. |
| **Recado** | Pista deixada numa porta para quem vier depois, de qualquer sala. |
| **Revezamento** | Porta em que a equipe soma os pontos de cada corrida. |
| **Catástrofe** | Terremoto, vírus ou doença: o mundo separando as pessoas. |
| **Temporada** | Período em que todas as salas jogam o mesmo mapa do Mundo. |
| **Legado** | Itens deixados no Mundo para a próxima equipe da temporada. |

---

## 11. Pontos ainda em aberto

- **Nome do jogo** — "Jogo da Vida" é o rótulo do protótipo, não decisão.
- **Tom / ficção** — este texto está seco e factual. Falta a voz do mundo.
- **Posição da fase na sequência** — hoje vem do `enigma.ordem` do trecho
  (a fase entra pela posição do menor `ordem` dos seus enigmas). Um
  parâmetro de posição explícito fica para depois.
- **Doação / desistir** — valores fixos (`doacao_energia`, `custo_desistir`),
  sem limite de repetições, sem "não doar". Doador pode se zerar doando.
  Rever se algo disso incomoda nos testes.
- **Reconexão numa fase** — retoma o tabuleiro, mas não reabre o enigma
  específico em que você estava digitando.
