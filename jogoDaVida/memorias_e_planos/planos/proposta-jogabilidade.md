# Roteiro — proposta de jogabilidade (a Praça)

Pedido de 2026-12-05: analisar o jogo e sugerir melhorias para que ele
seja "vários jogos em um", jogável sozinho ou em grupo, por muito tempo.

A análise completa está em `docs/proposta_jogabilidade.md`.

Achado principal (antes): o motor de destino calculava, mas nada consumia
`consequencia`. Resolvido no passo 1.

**Estado: passos 1–7 feitos e testados em 2026-12-05.** Testes em
`testes/` (`npm test` lá dentro; leia `testes/README.md`). Detalhes da
implementação e decisões: `docs/proposta_jogabilidade.md`, seção 7.

## Roteiro (cada item vira plano próprio antes de codar)

- [x] 1. Outbox, recibo, atos dos enigmas no ledger e 2 ou 3 limiares com
      efeito jogável (`PASSAGEM_LIVRE`, `PORTA_EM_DUPLA`, `ECO`).
- [x] 2. Fôlego com recarga diária, persistente.
- [x] 3. Cada jogo devolve um recurso; escolher entre doar à obra e guardar
      (`CONTRIBUIU_OBRA`).
- [x] 4. Praça persistente: a obra coletiva abre portas.
- [x] 5. Recados assíncronos e desafio do dia.
- [x] 6. Um arcade em revezamento.
- [x] 7. Catástrofes e temporadas do Mundo.
- [~] 8. ~~Fases e personagens originais no TIM~~ — retirado: o dono do projeto decidiu não se preocupar com direitos autorais (2026-12-05).

O passo 1 completa a fatia vertical. Do 3 em diante, amplia o escopo.
