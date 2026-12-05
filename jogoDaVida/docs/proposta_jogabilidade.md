# Proposta de jogabilidade — de coletânea de jogos a um lugar para voltar

*Registrado em: 2026-12-05*
*Estado: **passos 1 a 7 implementados e testados** em 2026-12-05 (seção 7).
O passo 8 (fases e personagens originais no TIM) foi retirado por decisão
do dono do projeto. Como cada sistema funciona para o testador:
`docs/manual_do_jogo.md`.*

A ideia original do projeto é **vários jogos dentro de um**, jogados
**sozinho ou em grupos colaborativos**, onde as pessoas fiquem muito tempo
jogando. Este documento analisa o protótipo como está e propõe como chegar
lá sem trair os pilares do GDD.

---

## 1. O que existe hoje

- **Sala → hall com portas → sequência.** São 4 portas solo, mais os trechos
  de **fase** coletiva. No **modo livre**, o jogador escolhe a porta.
- **Conteúdo:**
  - 100 enigmas de texto e 100 interativos;
  - 6 arcades: Paddle, Comilão, Cobrinha, Invasores, Enduro e TIM, este com
    92 fases;
  - o **Mundo**, um mapa de blocos compartilhado com fome, baú da equipe,
    socorro/pacto e adversários.
- **Verbos sociais:**
  - pedir, dar, oferecer e negar ajuda;
  - doar energia;
  - desistir, com marca de "orgulho" se havia alguém à frente;
  - penalidade de spoiler no chat.
- **Energia:** vai de 0 a 100 e **zera a cada jogo**. A energia que
  atravessava salas está desligada.
- **Destino:** o motor PL/pgSQL está completo. Só o Mundo chama
  `registrar_evento` (`server/jogo.js`, função de ato do mundo). Ajuda e
  doação nos enigmas vão só para a tabela `carater`.

---

## 2. Diagnóstico: por que ainda não prende

### 2.1 O loop central não fecha — problema nº 1

Nenhum código chama `consumir_consequencias`, e o `server/outbox.js`
previsto não existe. **O motor de destino calcula e nunca entrega.** Não há
recibo.

Os eixos GENEROSIDADE e CONFIABILIDADE não têm `limiar`. O único efeito
cadastrado é `LUZ_QUENTE`.

O GDD diz que a fase 3, o recibo, "é onde se descobre se o jogo existe".
Essa fase foi pulada: o jogo cresceu em conteúdo sem ganhar aquilo que o
diferencia de qualquer outro.

### 2.2 Nada atravessa a sessão

A energia zera, o destino não aparece e não existe progresso coletivo
persistente. Sem isso não há motivo para voltar, e o critério de sucesso
do GDD é exatamente "voltam para uma 2ª sessão sem eu pedir".

### 2.3 "Vários jogos em um" hoje é um menu, não um mundo

Enigmas, arcades e Mundo são independentes: o resultado de um não muda
nada no outro. Coletâneas de minijogos prendem por muito tempo quando duas
condições se juntam:

- cada minijogo **produz algo** que se gasta em outro lugar, formando uma
  economia;
- existe um **projeto de longo prazo** que só avança com todos os jogos.

### 2.4 Os jogos solo não têm dilema

Nos arcades e nos enigmas solo, a única interação social é "me dá a
resposta". O dilema "voltar ou seguir" (`loop_de_jogo.md`) só existe de
verdade no Mundo.

### 2.5 O conteúdo acaba

200 enigmas e 92 fases são consumidos uma vez. Tempo longo de jogo vem de
**sistemas que geram situações**, não de mais conteúdo fixo. São eles: o
Mundo, as catástrofes, conteúdo criado por jogadores e o desafio diário.

### 2.6 Risco de direitos

> **Decisão (2026-12-05):** o dono do projeto não quer se preocupar com
> isso agora. O passo 8 foi retirado do roteiro.

O TIM reproduz as 87 fases do *The Incredible Machine*, com os personagens
Mort, Pokey, Bob e Kelly. Comilão, Invasores e Enduro seguem de perto
jogos conhecidos.

O GDD já aponta esse risco para a Matrix ("barato hoje, caro depois"), e
aqui ele é maior, porque há fases copiadas. Antes de publicar:

- manter o **motor** do TIM, que é próprio;
- trocar fases e personagens por originais;
- não fazer novas recriações.

### 2.7 Documentação desatualizada

O `CLAUDE.md` ainda descreve "2 salas, 4 jogadores, 1 regra" e cita um
`outbox.js` que não existe.

---

## 3. A proposta: a Praça

Um conceito costura tudo o que já existe: **o hall vira um lugar que
evolui**. O nome provisório é *a Praça*, com vocabulário próprio.

```
  Enigmas (mente) ──► Chaves      ┐
  Arcades (reflexo) ─► Fôlego     ├─► uso pessoal  (desbloquear, sobreviver)
  Mundo (coleta) ────► Materiais  │      ×
  Máquinas ──────────► Engenhos   ┘   obra coletiva (a Praça cresce: novas
                                       portas, novas áreas, novos jogos)
```

- **Cada jogo devolve um recurso**, não só "passou/não passou". O servidor
  converte o resultado em recurso usando valores de `parametro`. É dado,
  não código.
- **O mesmo recurso serve para você ou para o grupo.** É o P01 aplicado à
  coletânea: toda partida termina numa escolha real, guardar ou doar para
  a obra. Essa escolha vira fato para o motor de destino.
- **A Praça persiste por grupo**, no banco, e abre portas novas: um jogo,
  uma área, uma era. O grupo volta para ver a obra avançar; o jogador solo
  contribui no tempo dele.
- **Escassez diária.** O fôlego (energia) recarrega devagar ao longo do dia
  e não zera a cada jogo. Isso dá motivo para voltar amanhã sem permitir
  farm infinito.

---

## 4. Sugestões por eixo

### A. Fechar o loop do destino (pré-requisito de tudo)

1. **Criar `server/outbox.js`.** Ele faz poll de `consumir_consequencias`
   por sessão e emite **só** para o socket do jogador afetado. O recibo é
   reconstruído a partir do `evento.contexto`.
2. **Levar os atos dos enigmas ao ledger.** Dar resposta, doar, recusar e
   desistir com alguém à frente passam a chamar `registrar_evento`, e não
   só gravar em `carater`.
3. **Efeitos que mudam a jogabilidade**, não só a cor:
   - `PASSAGEM_LIVRE`: uma porta pulada;
   - `PORTA_EM_DUPLA`: um obstáculo que só se vence com outra pessoa, ideia
     de `progressao_catastrofes_voz.md`;
   - `ECO`: aparece um recado anônimo de ajuda.

   Cada efeito tem limiar por eixo, com histerese.
4. **Recibo com a frase do próprio jogador**, quando ela existir. Por
   exemplo: "espera aí que eu volto", seguido do que ele fez depois. É o
   momento mais forte que o projeto pode produzir. Exige avisar na entrada
   que conversas podem reaparecer (`loop_de_jogo.md`, seção 6).

### B. Ligar os jogos entre si

É a economia e a obra coletiva da seção 3.

### C. Tornar sociais os jogos solo

- **Revezamento:** num arcade, cada um joga um trecho e a pontuação é do
  time. Quem vai mal derruba todos; quem vai bem pode carregar o colega.
- **Informação assimétrica:** um jogador vê o mapa ou a regra, o outro age.
  Ninguém resolve sozinho.
- **Rastro:** você joga vendo o rastro de quem passou antes. Esse rastro
  pode ter sido deixado de propósito como bom ou como enganoso. É traição
  sem mecânica nova.
- **Aposta no colega:** gastar o próprio fôlego para dar uma vida extra a
  outro jogador.

### D. Solo que ainda é social (assíncrono)

- **Recados no caminho:** deixar uma dica ou uma armadilha numa porta para
  quem vem depois, inclusive de outras salas. Ajudar um desconhecido vira
  fato no destino, e quem joga sozinho também alimenta o motor.
- **Desafio do dia:** o mesmo enigma ou fase para todos, com comparação
  assíncrona. Cria hábito diário a custo baixo.
- **Criar enigma para os outros:** é o "ensinar novato" de
  `loop_de_jogo.md`. Quem cria ganha quando outros resolvem. Os próprios
  jogadores produzem conteúdo sem fim.

### E. Gerar situações em vez de conteúdo

- **Catástrofes** (`progressao_catastrofes_voz.md`) no Mundo e na Praça:
  terremoto (todos), vírus (vários), doença (um). O alvo é parte sorteado,
  parte destinado. Elas criam o retardatário, e com ele o dilema, sem
  roteiro.
- **Mundo por temporadas:** o mapa persiste alguns dias e depois renasce
  com outra semente. Quem deixou recursos para a temporada seguinte é
  lembrado.

### F. Arco longo: encarnação (GDD, fase 4)

O fim da temporada é a morte. O jogador renasce com atributos sorteados
(sorteia-se o quê, nunca o quanto), e o destino continua. O próprio GDD diz
que "a fase 4 sozinha já é um jogo".

---

## 5. Ordem recomendada

| # | Entrega | Por quê | Toca |
|---|---|---|---|
| 1 | Outbox e recibo; atos dos enigmas no ledger; 2 ou 3 limiares com efeito jogável | Valida a premissa. Tudo depende disso. | `server/outbox.js` (novo), `server/jogo.js`, `server/index.js`, `public/app.js`, seed em `db/schema_pg.sql` |
| 2 | Fôlego com recarga diária, persistente | Primeiro motivo para voltar | `parametro`, `energia_atual`, `partida_jogador` |
| 3 | Cada jogo devolve um recurso; escolher entre doar à obra e guardar | Liga a coletânea | `parametro`, evento `CONTRIBUIU_OBRA` |
| 4 | Praça persistente: uma barra da obra que abre portas | Projeto longo do grupo | tabelas `obra` e `obra_contribuicao` |
| 5 | Recados assíncronos e desafio do dia | Torna social o jogo solo | tabela `recado`, hall |
| 6 | Um arcade em revezamento | Socializa um jogo solo já existente | um enigma-jogo existente |
| 7 | Catástrofes e temporadas do Mundo | Gera situações | `server/mundo.js` |
| 8 | Fases e personagens originais no TIM | Tira o risco de direitos antes de publicar | `db/enigmas/tim-niveis.js` |

**Escopo:** o passo 1 não amplia a fatia vertical; ele **completa** o que o
GDD definiu. Os passos 3 em diante ampliam. Recomendação: fazer o 1,
testar com pessoas reais e só então decidir o resto.

**Fora de hora agora:**

- polimento visual;
- voz, porque WebRTC/TURN é infraestrutura cara;
- novos arcades copiados;
- mais enigmas fixos.

---

## 6. Questões em aberto

- Nome da Praça e dos recursos: chaves, fôlego, materiais, engenhos.
- O grupo da Praça é a sala, um grupo fixo de amigos ou um servidor
  público?
- A recarga diária de fôlego vale também para anônimos?
- Recados assíncronos atravessam salas desconhecidas? Se sim, é preciso
  moderação mínima: denunciar e ocultar.

---

## 7. O que foi implementado (2026-12-05)

| # | Entrega | Onde |
|---|---|---|
| 1 | Outbox + recibo; atos das portas no ledger; 13 limiares em 3 eixos, para cima e para baixo; efeitos que mudam o jogo | `server/destino.js`, `server/outbox.js`, `public/destino.js`, schema §8 |
| 2 | Fôlego da conta com recarga por hora; piso de entrada como empréstimo | `server/jogo.js`, schema §9 |
| 3–4 | Recurso por porta; guardar × dar à obra; 4 obras com desbloqueio; loja de usos pessoais | `server/praca.js`, `public/praca.js`, schema §10 |
| 5 | Recados nas portas entre salas, com voto que volta ao autor; desafio do dia | `server/comunidade.js`, `public/comunidade.js`, schema §11 |
| 6 | Revezamento da Cobrinha (abre com a obra A Pista) | `server/revezamento.js`, `public/revez.js`, schema §12 |
| 7 | Catástrofes no Mundo (terremoto, vírus, doença) e nas salas (doença); sino; temporadas com mapa comum e legado | `server/mundo.js`, `server/temporada.js`, schema §13 |

### Decisões tomadas na implementação

- **A Praça é uma só** para todas as salas, não uma por grupo. Com pouca
  gente jogando, uma obra comum faz o jogador solo sentir que constrói algo
  com outros. Grupos fixos ficam para depois.
- **Limiar para baixo:** o motor só sabia subir. Ganhou `limiar.direcao`
  (1 ou -1). Recuar de patamar não devolve o efeito do patamar de baixo:
  vira uma consequência silenciosa `AURA`, que só refaz o ambiente.
- **Forma e momento sorteados no banco:** `efeito_codigo` aceita opções
  (`A|B`) e `consequencia.dt_elegivel` guarda o atraso sorteado. Os dois
  dados ficam no payload, para auditoria.
- **Piso de fôlego como empréstimo:** sem isso, entrar e sair de uma sala
  daria fôlego de graça.
- **Anônimo fora do ledger:** ele é apagado ao sair e `evento` é imutável.
  Os atos dele continuam marcando `carater`, e as contribuições à obra e os
  recados ficam, com o nome.
- **Alvo de catástrofe:** a chance de o alvo ser pelo destino (menor saldo)
  é `catastrofe_peso_destino`. O dado e o modo vão no evento
  `SOFREU_CATASTROFE`.
- **Spoiler:** a meta numérica de jogo/revezamento deixou de contar como
  "resposta no mural". Antes, dizer "200" punia a sala inteira.
- **Doente cheio também é curável:** doar para quem adoeceu vale como
  cuidado, mesmo com o alvo em 100%.

### Correções de bugs que já existiam

- O último jogador a sair de uma sala **não gravava a energia**: `sala.sair()`
  apagava a meta da sala antes de o disconnect ler a meta.
- Presenças que ficavam abertas quando o processo caía agora são fechadas
  na subida, para o outbox não entregar para quem não está lá.
