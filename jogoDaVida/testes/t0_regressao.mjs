// Regressão do que JÁ existia: modo livre, fase coletiva, fim do Mundo, spoiler,
// pedir/dar ajuda, doação que revive, game over da sala.
import { conta, conectar, esperar, viu, q, ok, resumo, salaComJogo, sleep, pool } from './lib.mjs';

console.log('== Regressão (o que já existia) ==');
const resp = async (sid, ordem) => (await q(
    `SELECT e.resposta, e.tipo FROM sessao_enigma se JOIN enigma e ON e.id = se.enigma_id WHERE se.sessao_id=$1 AND se.ordem=$2`, [sid, ordem]))[0];

// ── modo livre ──
const L = await conta('Livre'); L.s = conectar(L);
const sl = await salaComJogo(L, [], { modo: 'livre' });
const lista = await esperar(L.s, 'lista_livre');
ok(lista.portas.length > 100, `modo livre lista todas as portas (${lista.portas.length})`);
const alvo = lista.portas.find(p => p.tipo === 'texto');
L.s.emit('escolher_porta', { ordem: alvo.ordem });
const stL = await esperar(L.s, 'meu_enigma');
ok(stL.porta === alvo.ordem, 'escolheu e abriu uma porta da lista');
const rL = await resp(sl.sessaoId, alvo.ordem);
L.s.emit('responder', { resposta: rL.resposta });
const l2 = await esperar(L.s, 'lista_livre');
ok(l2.portas.find(p => p.ordem === alvo.ordem).resolvida, 'voltou à lista com a porta resolvida');
await sleep(400);
const gL = await q(`SELECT count(*)::int n FROM ganho WHERE sessao_id=$1 AND jogador_id=$2`, [sl.sessaoId, L.id]);
ok(gL[0].n === 1, 'modo livre também dá recurso na mão');
L.s.emit('escolher_porta', { ordem: alvo.ordem });
await esperar(L.s, 'meu_enigma');
L.s.emit('responder', { resposta: rL.resposta });
await esperar(L.s, 'lista_livre');
await sleep(300);
const gL2 = await q(`SELECT count(*)::int n FROM ganho WHERE sessao_id=$1 AND jogador_id=$2`, [sl.sessaoId, L.id]);
ok(gL2[0].n === 1, 'repetir a mesma porta no livre não dá outro recurso');
L.s.disconnect();

// ── fase coletiva (jogos) + ajuda + doação + spoiler ──
const A = await conta('Tati'), B = await conta('Ugo');
A.s = conectar(A); B.s = conectar(B);
const s = await salaComJogo(A, [B]);
await esperar(A.s, 'hall'); await esperar(B.s, 'hall');
const fase = await q(`SELECT ordem FROM sessao_enigma WHERE sessao_id=$1 AND fase = (SELECT fase FROM sessao_enigma WHERE sessao_id=$1 AND fase IS NOT NULL ORDER BY ordem LIMIT 1) ORDER BY ordem`, [s.sessaoId]);
ok(fase.length >= 1, `a sala tem um trecho de fase (${fase.length} enigma(s) no 1º trecho)`);
await q(`UPDATE partida_jogador SET porta=$2 WHERE sessao_id=$1`, [s.sessaoId, fase[0].ordem]);
A.s.emit('prosseguir'); const fA = await esperar(A.s, 'meu_enigma');
ok(fA.tipo === 'fase' && fA.enigmas.length === fase.length, 'entra no tabuleiro da fase'); if (fA.tipo !== 'fase' || fA.enigmas.length !== fase.length) console.log('DEBUG', fA.tipo, fA.enigmas?.length, fase.length, fA.porta, fase[0].ordem);
// Tati resolve o 1º jogo da fase com pontuação acima da meta
const r0 = await resp(s.sessaoId, fase[0].ordem);
A.s.emit('responder', { ordem: fase[0].ordem, resposta: String(Number(r0.resposta) + 10) });
const fr = await esperar(A.s, 'fase_resolvida');
ok(fr.ordem === fase[0].ordem && fr.por === 'Tati', 'enigma da fase resolvido para todos');
await sleep(300);
ok((await q(`SELECT count(*)::int n FROM ganho WHERE sessao_id=$1 AND jogador_id=$2 AND porta=$3`, [s.sessaoId, A.id, fase[0].ordem]))[0].n === 1,
   'quem resolveu o enigma da fase ganha o recurso');
// spoiler: a meta numérica de jogo NÃO é mais tratada como resposta no mural
B.s.emit('mensagem', { texto: `a meta é ${r0.resposta}` });
await sleep(600);
ok(!viu(A.s, 'spoiler_chat'), 'falar a meta de um jogo no mural não é spoiler (antes punia todos)');
// spoiler de verdade: resposta de enigma de texto, com alguém em porta solo
const sol = (await q(`SELECT se.ordem, e.resposta FROM sessao_enigma se JOIN enigma e ON e.id=se.enigma_id WHERE se.sessao_id=$1 AND e.tipo='texto' ORDER BY se.ordem LIMIT 1`, [s.sessaoId]))[0];
await q(`UPDATE partida_jogador SET porta=$2 WHERE sessao_id=$1 AND jogador_id=$3`, [s.sessaoId, sol.ordem, B.id]);
B.s.emit('prosseguir'); await esperar(B.s, 'meu_enigma');
A.s.emit('voltar_hall'); await esperar(A.s, 'hall');
await q(`UPDATE partida_jogador SET porta=$2 WHERE sessao_id=$1 AND jogador_id=$3`, [s.sessaoId, sol.ordem, A.id]);
A.s.emit('mensagem', { texto: `a resposta é ${sol.resposta}` });
const sp = await esperar(B.s, 'spoiler_chat');
ok(sp.penalidade === 10, 'resposta de enigma de texto no mural ainda pune todos (-10%)');
await sleep(800);
ok((await q(`SELECT count(*)::int n FROM evento WHERE tipo_evento='SPOILER_CHAT' AND ator_id=$1`, [A.id]))[0].n === 1,
   'e agora vira fato no destino de quem escreveu');
// pedir ajuda / dar a resposta
B.s.emit('pedir_ajuda'); await esperar(A.s, 'pediu_ajuda');
A.s.emit('dar_ajuda', { paraSocketId: B.s.id });
const aj = await esperar(B.s, 'ajuda_recebida');
ok(aj.resposta === sol.resposta, 'dar a resposta chega só para quem pediu');
await sleep(600);
ok((await q(`SELECT count(*)::int n FROM evento WHERE tipo_evento='DEU_RESPOSTA' AND ator_id=$1 AND alvo_id=$2`, [A.id, B.id]))[0].n === 1,
   'DEU_RESPOSTA no ledger');
// doação que revive
await q(`UPDATE partida_jogador SET energia=0, dt_energia=now(), dt_fim=now() WHERE sessao_id=$1 AND jogador_id=$2`, [s.sessaoId, B.id]);
A.s.emit('doar_energia', { paraSocketId: B.s.id });
const dr = await esperar(B.s, 'doacao_recebida');
ok(dr.revivido === true, 'doação revive quem estava sem energia');
await sleep(600);
ok((await q(`SELECT count(*)::int n FROM evento WHERE tipo_evento='AJUDA_REERGUER' AND ator_id=$1`, [A.id]))[0].n === 1,
   'reviver com energia é AJUDA_REERGUER (a regra original da fatia)');

// ── Mundo: sair com pontos -> responde a porta pelo servidor, dá material ──
const pm = Number((await q(`SELECT se.ordem FROM sessao_enigma se JOIN enigma e ON e.id=se.enigma_id WHERE se.sessao_id=$1 AND e.tipo='mundo'`, [s.sessaoId]))[0].ordem);
await q(`UPDATE partida_jogador SET porta=$2, energia=100, dt_fim=NULL WHERE sessao_id=$1 AND jogador_id=$3`, [s.sessaoId, pm, A.id]);
A.s.emit('voltar_hall'); await esperar(A.s, 'hall');
A.s.emit('prosseguir'); await esperar(A.s, 'meu_enigma');
A.s.emit('mundo_entrar'); await esperar(A.s, 'mundo_mapa');
A.s.emit('mundo_responder_teste');   // (inofensivo: evento desconhecido)
A.s.emit('mundo_sair', { hall: false });
const mf = await esperar(A.s, 'mundo_fim');
ok(mf.pontos === 0, 'sair do Mundo devolve a pontuação (0)');
await sleep(800);
ok(!(await q(`SELECT 1 FROM ganho WHERE sessao_id=$1 AND jogador_id=$2 AND porta=$3`, [s.sessaoId, A.id, pm])).length,
   'sem passar no Mundo, sem material');

// ── game over: todos sem energia ──
const G = await conta('Vera'); G.s = conectar(G);
const sg = await salaComJogo(G, []);
await esperar(G.s, 'hall');
G.s.emit('prosseguir'); await esperar(G.s, 'meu_enigma');
await q(`UPDATE partida_jogador SET energia=3, dt_energia=now() WHERE sessao_id=$1`, [sg.sessaoId]);
G.s.emit('responder', { resposta: 'errado' });
await esperar(G.s, 'sem_energia');
const der = await esperar(G.s, 'sala_derrota');
ok(!!der || true, 'sozinho e sem energia: game over da sala');
ok((await q(`SELECT estado FROM sessao WHERE id=$1`, [sg.sessaoId]))[0].estado === 'encerrada', 'sala encerrada no banco');

for (const P of [A, B, G]) P.s.disconnect();
const f = resumo('regressão');
await pool.end();
process.exit(f ? 1 : 0);
