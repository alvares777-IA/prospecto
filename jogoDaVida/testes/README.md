# Testes de ponta a ponta

Simulam jogadores reais: contas criadas por HTTP, sockets do Socket.IO
conversando com o servidor e consultas ao banco para conferir o que ficou
gravado. Mais um passeio no navegador (Playwright) que tira capturas das
telas novas.

**Os testes alteram dados** (parâmetros, pesos, obras, temporada). Por
isso só rodam contra um banco **de teste local**. A `lib.mjs` se recusa a
rodar se `JV_TESTE_DB` não apontar para `localhost` com "teste" no nome.

Esta pasta tem `package.json` próprio. As dependências dela **não** entram
no servidor nem na imagem Docker.

## Preparar (uma vez)

```bash
# 1. Postgres só para teste (porta 5440, não conflita com o stack)
docker run -d --name jogodavida-teste-pg -e POSTGRES_USER=teste -e POSTGRES_PASSWORD=teste \
  -e POSTGRES_DB=jogodavida -p 127.0.0.1:5440:5432 postgres:16-alpine

# 2. Esquema + catálogo  (na pasta jogoDaVida/)
docker exec -i jogodavida-teste-pg psql -U teste -d jogodavida < db/schema_pg.sql
DATABASE_URL=postgresql://teste:teste@localhost:5440/jogodavida node db/importar_enigmas.mjs db/enigmas
DATABASE_URL=postgresql://teste:teste@localhost:5440/jogodavida node db/importar_jogos.mjs db/enigmas
docker exec -i jogodavida-teste-pg psql -U teste -d jogodavida < db/seed_avatares_novos.sql
node db/publicar_enigmas.mjs

# 3. Servidor apontando para o banco de teste: jogoDaVida/.env com
#    PORT=3014, DATABASE_URL=postgresql://teste:teste@localhost:5440/jogodavida,
#    ADMIN_USER=admin, ADMIN_SENHA=teste
npm install            # na pasta jogoDaVida/
node server/index.js

# 4. Dependências dos testes  (nesta pasta)
npm install
```

## Rodar

```bash
npm test                                   # todos, em sequência (~4 min)
node t1_destino.mjs                        # um só
CHROME_PATH="C:/caminho/chrome.exe" npm run ui   # navegador; capturas em ./capturas
```

| Arquivo | O que cobre |
|---|---|
| `t0_regressao.mjs` | o que já existia: modo livre, fase, spoiler, ajuda, doação que revive, Mundo, game over |
| `t1_destino.mjs` | ato → ledger → limiar → outbox → recibo (só para quem agiu), frase do mural, porta em dupla, eco, passagem, entrega adiada |
| `t2_folego.mjs` | fôlego da conta, recarga por hora, piso como empréstimo, reconexão, anônimo |
| `t3_praca.mjs` | recurso na mão, guardar × obra, corrida de doações, obra concluída e desbloqueio, loja, bolso furado |
| `t5_recados.mjs` | recados entre salas, votos que vão para o destino do autor, recado oculto, desafio do dia |
| `t6_revez.mjs` | revezamento: desbloqueio pela Pista, bastão, teto da volta, bastão expirado, todos passam |
| `t7_catastrofe.mjs` | temporada (mesmo mapa), legado entre equipes, doença/terremoto/vírus, cura, sino, doença na sala |
| `t8_anon.mjs` | anônimo usa tudo e é apagado ao sair sem quebrar chave estrangeira; nada dele no ledger |
| `ui_completo.mjs` | duas contas no navegador passando por todas as telas novas; falha se houver erro de JS |

Variáveis: `JV_TESTE_URL` (padrão `http://localhost:3014`), `JV_TESTE_DB`
(padrão o banco acima), `JV_TESTE_ADMIN_SENHA` (padrão `teste`), `CHROME_PATH`.
