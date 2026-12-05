// Anônimo que usou tudo de novo é apagado ao sair sem quebrar chave estrangeira,
// e não deixa rastro no ledger (regra: anônimo fora do motor de destino).
import { conta, conectar, esperar, q, ok, resumo, salaComJogo, sleep, pool } from './lib.mjs';

console.log('== Anônimo: apagado ao sair, sem rastro no ledger ==');
const PISTA = 'pista do anônimo ' + Date.now().toString(36);
const X = { apelido: 'Anonimo', s: conectar(null) };
const K = await conta('Kelly'); K.s = conectar(K);
const sala = await salaComJogo(X, [K]);
await esperar(X.s, 'hall');
const xid = Number((await q(`SELECT p.jogador_id FROM presenca p JOIN jogador j ON j.id=p.jogador_id WHERE p.sessao_id=$1 AND j.anonimo='S'`, [sala.sessaoId]))[0].jogador_id);

// resolve a porta 1, guarda; deixa recado; dá um ganho à obra
X.s.emit('prosseguir'); await esperar(X.s, 'meu_enigma');
const r1 = (await q(`SELECT e.resposta FROM sessao_enigma se JOIN enigma e ON e.id=se.enigma_id WHERE se.sessao_id=$1 AND se.ordem=1`, [sala.sessaoId]))[0].resposta;
X.s.emit('responder', { resposta: r1 });
await esperar(X.s, 'pode_recado');
X.s.emit('deixar_recado', { ordem: 1, texto: PISTA });
await esperar(X.s, 'recado_resultado');
await sleep(300);
const g = (await q(`SELECT id FROM ganho WHERE jogador_id=$1`, [xid]))[0].id;
X.s.emit('destinar_ganho', { id: g, destino: 'guardar' });
await sleep(400);
const g2 = Number((await q(`INSERT INTO ganho (jogador_id, sessao_id, recurso, qtd) VALUES ($1,$2,'chave',1) RETURNING id`, [xid, sala.sessaoId]))[0].id);
X.s.emit('destinar_ganho', { id: g2, destino: 'obra' });
await sleep(400);
// nega ajuda à Kelly (ato que, de conta, iria para o ledger)
K.s.emit('prosseguir'); await esperar(K.s, 'meu_enigma');
K.s.emit('pedir_ajuda'); await esperar(X.s, 'pediu_ajuda');
X.s.emit('nao_ajudar', { paraSocketId: K.s.id }); await esperar(X.s, 'recusou_ajuda');
// Kelly doa ao anônimo (anônimo como ALVO)
await q(`UPDATE partida_jogador SET energia = 50, dt_energia = now() WHERE sessao_id=$1 AND jogador_id=$2`, [sala.sessaoId, xid]);
K.s.emit('doar_energia', { paraSocketId: X.s.id }); await esperar(X.s, 'doacao_recebida');
await sleep(1200);
ok((await q(`SELECT count(*)::int n FROM evento WHERE ator_id=$1 OR alvo_id=$1`, [xid]))[0].n === 0, 'anônimo não aparece no ledger (nem como alvo)');
ok((await q(`SELECT count(*)::int n FROM evento WHERE ator_id=$1 AND tipo_evento='DOOU_ENERGIA' AND alvo_id IS NULL`, [K.id]))[0].n === 1,
   'a doação da Kelly ao anônimo foi gravada sem alvo');
ok((await q(`SELECT count(*)::int n FROM obra_contribuicao WHERE jogador_id=$1`, [xid]))[0].n === 1, 'a contribuição do anônimo entrou na obra');

X.s.disconnect();
await sleep(1500);
ok((await q(`SELECT 1 FROM jogador WHERE id=$1`, [xid])).length === 0, 'anônimo apagado ao sair (sem erro de chave estrangeira)');
ok((await q(`SELECT count(*)::int n FROM obra_contribuicao WHERE apelido='Anonimo' AND jogador_id IS NULL`))[0].n >= 1, 'a contribuição dele continua na obra, com o nome');
ok((await q(`SELECT count(*)::int n FROM recado WHERE texto=$1 AND jogador_id IS NULL`, [PISTA]))[0].n === 1, 'o recado dele continua na porta');
K.s.disconnect();
const f = resumo('anônimo');
await pool.end();
process.exit(f ? 1 : 0);
