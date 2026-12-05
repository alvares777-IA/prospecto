---
name: ambiente-de-teste-local
description: Como os testes de ponta a ponta rodam no notebook — Postgres de teste na porta 5440, servidor na 3014, pasta testes/
metadata:
  type: reference
---

Montado em 2026-12-05 para testar o roteiro de jogabilidade:

- Container **`jogodavida-teste-pg`** (postgres:16-alpine), porta
  `127.0.0.1:5440`, usuário/senha/banco `teste`/`teste`/`jogodavida`.
  Descartável: pode apagar e recriar (passo a passo em `testes/README.md`).
- `jogoDaVida/.env` (gitignored) aponta para ele: `PORT=3014`,
  `ADMIN_SENHA=teste`. Rodar o servidor local: `node server/index.js`.
- Testes: `jogoDaVida/testes/` (`npm test`; `npm run ui` com `CHROME_PATH`).
  A `lib.mjs` recusa banco que não seja localhost com "teste" no nome:
  os testes alteram dados.

No notebook, o stack docker local NÃO serve para isso hoje:
`prospecto-postgres-1` não sobe porque a porta 5433 está com o
`economia_postgres` (outro projeto), e `prospecto-ia-jogodavida-1` falha
com "Cannot find module /app/server/index.js" (bind mount). Não mexi em
nenhum dos dois. Ver [[prospecto-ia-datacenter-deploy]].
