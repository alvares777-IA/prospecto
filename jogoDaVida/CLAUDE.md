# CLAUDE.md

Instruções persistentes para o Claude Code neste repositório.
Leia antes de propor ou escrever qualquer coisa.

---

## Contexto do desenvolvedor

Sou programador **PL/SQL sênior**. Domino HTML, CSS, JavaScript, jQuery e
Bootstrap, e desenvolvo páginas dinâmicas com `htp.p` em procedures no
banco. Sou **iniciante em Node.js**.

Isso significa:

- **Não explique**: SQL, PL/SQL, modelagem relacional, índices,
  transações, HTML, CSS, jQuery, seletores, DOM, Bootstrap.
  Vá direto ao ponto.
- **Explique**: o ecossistema Node — `npm`, `package.json`, módulos ES vs
  CommonJS, `async/await`, Promises, o event loop, middleware do Express,
  e como o Socket.IO gerencia conexões e salas.
- Meu instinto vem de **requisição/resposta com estado no banco**. O que
  mais vai me pegar é estado vivo em memória entre requisições e código
  que não roda na ordem em que está escrito. Quando isso aparecer,
  sinalize.
- Analogias com PL/SQL e com web tradicional funcionam melhor comigo do
  que analogias com gamedev.
- Prefiro entender a ter pronto. Se um atalho me esconder um conceito
  importante, avise antes de tomá-lo.

---

## O projeto

Protótipo **2D em navegador** de um jogo multiplayer social ambientado em
um mundo simulado. O objetivo do protótipo é validar **história e
sistemas**, não gráficos.

Existe um **motor de destino**: regras ocultas de premiação e punição
avaliadas sobre o histórico de ações do jogador. As regras não são
explicadas. Suas consequências chegam depois, acompanhadas de um
**recibo** que mostra o ato que as causou.

Se o protótipo provar que os sistemas engajam, uma versão 3D com equipe
especializada vem depois. **O servidor troca apenas fatos e códigos
opacos de efeito com o cliente — nenhuma regra vaza para fora do banco —,
então essa migração não mexe no motor.**

### Stack

| Camada | Tecnologia |
|---|---|
| Cliente | HTML + CSS + JavaScript puro (DOM), Bootstrap, jQuery |
| Tempo real | Socket.IO |
| Servidor | Node.js + Express |
| Backend de dados | PostgreSQL (o mesmo container do stack PROSPECTO-IA, banco `jogodavida`) |
| Acesso a dados | driver `pg` direto, de dentro do servidor Node |
| Hospedagem | mesma máquina do stack; endereço próprio `jogodavida.rssc.com.br` quando publicar |

**Deliberadamente ausentes:** Phaser, Canvas, WebGL, React, TypeScript,
build step. Salas são `div`. Verbos são `button`. Feio é aceitável;
lento de iterar não é.

### Estado atual

A fatia vertical cresceu (ver `docs/proposta_jogabilidade.md` e
`docs/manual_do_jogo.md`):

- Salas com código, sequência de portas (enigmas de texto/interativos,
  arcades, fases coletivas, o Mundo, revezamento) ou modo livre.
- **Motor de destino ligado de ponta a ponta:** atos das portas, do Mundo,
  da Praça e dos recados vão para o ledger; três eixos com limiares para
  cima e para baixo; o `outbox.js` entrega a consequência e o **recibo**
  só para quem agiu (efeitos: luz quente/fria, passagem livre, eco, fôlego
  extra, porta em dupla, bolso furado).
- **Fôlego:** a energia da conta atravessa os jogos e recarrega com as horas.
- **A Praça** (uma para todas as salas): recurso por porta, guardar × dar à
  obra, obras que desbloqueiam coisas, loja de usos pessoais.
- **Recados nas portas** entre salas, **desafio do dia**, **revezamento**,
  **catástrofes** (Mundo e salas) e **temporadas** do Mundo com legado.

Ainda não: eras, guerras, facções, renascimento, viagem no tempo, voz.

---

## Regras invioláveis

Se uma solicitação minha conflitar com uma destas, **aponte o conflito
antes de implementar**.

1. **O navegador nunca decide nada.** Toda validação e toda regra de
   destino ficam no servidor. O cliente envia intenção e renderiza
   resultado.
2. **O navegador nunca fala com o banco.** Só o servidor Node. Qualquer
   credencial que chegue ao browser está vazada — o usuário abre o
   DevTools e lê. A string de conexão do Postgres vive só no `.env` do
   servidor.
3. **Nenhum segredo versionado.** Credenciais em `.env`, que está no
   `.gitignore`. Se você me vir prestes a commitar uma, interrompa.
4. **Regras de destino vivem em tabela, não em código.** Balanceamento é
   `UPDATE`. Nem o Node nem o navegador contêm pesos ou limiares.
5. **Eventos são imutáveis.** Nunca se corrige um evento; compensa-se com
   outro. O ledger é a verdade, o saldo é cache.
6. **Toda escrita de gameplay é idempotente.** GUID gerado no servidor,
   `evento_uid` único. Retry de rede não pode duplicar destino.
7. **O destino atravessa a morte.** `destino_saldo` está ligado ao
   `jogador`, nunca à sessão ou à encarnação. Nada de zerar no
   renascimento.

---

## Design

Antes de propor mecânicas, leia os documentos em `docs/`.

**Toda regra de destino precisa de uma escassez associada (P01).** Regra
sem custo associado vira farm. Se eu pedir uma mecânica sem definir o que
ela consome, pergunte qual é a escassez antes de escrever o código.

Diretrizes que valem como restrição técnica:

- Regra oculta, **consequência visível**. O jogador nunca sabe a regra,
  mas sempre percebe que algo mudou e por causa de quê.
- Aleatoriedade decide a **forma** e o **momento** da consequência.
- Todo sorteio é gravado (`destino_lancamento.roll`), mesmo quando falha.
  Regra oculta sem auditoria é indepurável.
- O **recibo** é reconstruído a partir do `contexto` JSON do evento, nunca
  é uma imagem armazenada. No 2D isso fica ainda mais barato: texto,
  posições e nomes bastam.
- O recibo aparece **só para o jogador afetado**.
- Anti-farm desde o início: janela deslizante, teto de ocorrências, alvo
  distinto.
- Os **verbos são públicos, a regra é oculta.** A descrição da sala deixa
  claro o que conta como traição e o que conta como ajuda ali. O que fica
  escondido é o peso, a janela, o limiar e a probabilidade.
- Evitar termos e elementos identificáveis da franquia Matrix ("Zion",
  agentes, pílulas, chuva de código verde). Vocabulário próprio.

---

## Estrutura do repositório

```
server/
  index.js          # Express + Socket.IO, ponto de entrada; orquestra os módulos
  db.js             # pool pg (conexão) + ping
  persistencia.js   # gravação: jogador, sessao, presenca; fôlego para o /eu
  sala.js           # estado vivo de cada sala (em memória)
  jogo.js           # portas, energia/fôlego, ajuda, doação, passagem, eco
  destino.js        # ato -> registrar_evento (retry, uid); frases do mural; aura, cargas, recibo
  outbox.js         # consome `consequencia` e entrega ao socket certo (com o recibo)
  praca.js          # recurso por porta, guardar x obra, obras, loja
  comunidade.js     # recados nas portas, desafio do dia
  revezamento.js    # porta de equipe: bastão, voltas, meta da sala
  temporada.js      # temporadas do Mundo, legado, saldo p/ alvo de catástrofe
  mundo.js          # o Mundo (tempo real): blocos, fome, baú, socorro, catástrofes
  auth.js, admin.js # login; /admin (tabelas de apoio + ferramentas de teste)
public/
  index.html
  app.js            # DOM, eventos, render (salas, portas, fases)
  destino.js        # recibo, aura, cargas, porta trancada
  praca.js          # na mão, obra, loja, temporada
  comunidade.js     # recados nas portas, desafio do dia
  revez.js          # revezamento
  mundo.js          # canvas do Mundo
  estilo.css
db/
  schema_pg.sql     # esquema + motor de destino (funções PL/pgSQL); idempotente
docs/
  game_design_document.md
  design_principios.md
  mecanica_traicao_cooperacao.md
  mecanica_eras_renascimento.md
  setup_ambiente.md
.env                # NUNCA versionado
```

Código em `public/` que contenha regra de jogo é bug de arquitetura.
Aponte quando vir.

---

## Contrato com o banco

O servidor Node chama funções PL/pgSQL no Postgres (`db/schema_pg.sql`).
Não há API REST intermediária.

| Função | Uso |
|---|---|
| `registrar_evento(uid, sessao, tipo, ator, alvo, valor, contexto, dt)` | Único caminho de escrita de gameplay. Idempotente por `uid`. Devolve o `evento_id`. |
| `consumir_consequencias(sessao_id)` | Devolve as pendentes da sessão E marca como entregues (não é leitura pura). |
| `reconstruir_saldo(jogador_id)` | Recalcula `destino_saldo` a partir do ledger. |
| `folego_atual(jogador_id)` / `ajustar_folego(jogador_id, delta)` | Fôlego da conta com a recarga até agora. |

`consumir_consequencias` só devolve o que já chegou ao seu momento
(`dt_elegivel`); cada consequência visível traz o `evento_id` que a
causou — o recibo é reconstruído dele (`server/destino.js`). Escritas de
gameplay passam por `destino.registrar()`, que gera o UID uma vez e repete
até gravar. Anônimo nunca entra no ledger (é apagado ao sair).

Abrir/fechar sessão e gravar presença são feitos com `INSERT`/`UPDATE`
diretos em `server/persistencia.js`.

O servidor manipula **apenas fatos**: UUID, tipo, ator, alvo, timestamp,
contexto. Nunca pontos. Do banco vêm **códigos opacos** de efeito
(`LUZ_QUENTE`), mapeados no cliente para a apresentação. Assim regra nova
é `UPDATE` em tabela, sem deploy.

---

## Separação de estado

| Tipo | Onde vive | Frequência |
|---|---|---|
| **Vivo** — quem está na sala, turno, posição | Memória do processo Node | Contínuo |
| **Persistente** — conta, destino, encarnação | PostgreSQL | Ao fim de ações, nunca em loop |

Estado vivo some quando o processo reinicia, e isso é aceitável. Se algo
**não** pode sumir, vai para o banco.

---

## Convenções de código

- JavaScript moderno: `const`/`let`, `async/await`, módulos ES.
  Sem callbacks aninhados, sem `var`.
- Nomes de tabelas, colunas e funções em **português** (padrão do
  schema). Código JS em português também — é protótipo, e coerência
  interna vale mais que convenção.
- jQuery é permitido no cliente. No servidor, dependências mínimas:
  `express`, `socket.io`, `dotenv`, `pg` (+ `passport`/`passport-google-oauth20`
  e `express-session`/`connect-pg-simple` para o login). Antes de adicionar
  qualquer outra, pergunte.
- Toda query ao Postgres com timeout e tratamento de falha explícito. A
  entrada na sala responde ao vivo; a gravação segue atrás e fica
  tentando até conseguir — o jogo nunca trava esperando o banco, mas
  nenhuma entrada fica sem registro.
- Nada de build step, transpilador ou bundler.

---

## Como quero trabalhar

- Mudanças pequenas e verificáveis. Prefiro três passos que eu entendo a
  um passo que eu aceito no escuro.
- Ao criar arquivo novo, diga onde ele entra e o que preciso rodar para
  ver funcionando.
- Se eu pedir algo que aumenta o escopo da fatia vertical, diga isso
  antes de implementar.
- Se houver um jeito mais simples que o que pedi, proponha antes.
- Este é um protótipo para testar **história e sistemas**. Se você se
  pegar sugerindo polimento visual, animação ou otimização de
  performance, provavelmente é a hora errada. Diga isso.

---

## Memórias e planos

Toda nova memória ou plano deve ser criado em `memorias_e_planos/memorias/` ou `memorias_e_planos/planos/` (nesta pasta), com índice em `memorias_e_planos/MEMORY.md` — não em `~/.claude`.

