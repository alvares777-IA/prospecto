// Passos 3 e 4: ganho por porta, guardar x obra, obra concluída, loja, bolso furado.
import { conta, conectar, esperar, viu, q, ok, resumo, salaComJogo, sleep, pool, param, BASE } from './lib.mjs';

console.log('== Passos 3 e 4: a Praça ==');
// Praça zerada para o teste ser repetível
await q(`DELETE FROM obra_contribuicao`);
await q(`UPDATE ganho SET obra_id = NULL`);
await q(`UPDATE obra SET dt_concluida = NULL`);
await param('bonus_enigma', 3);
await q(`UPDATE enigma SET ativo = 'N' WHERE origem = 'revezamento:1'`);

const resposta = async (sid, ordem) => (await q(
    `SELECT e.resposta, e.tipo FROM sessao_enigma se JOIN enigma e ON e.id = se.enigma_id WHERE se.sessao_id=$1 AND se.ordem=$2`, [sid, ordem]))[0];
const ultimoPraca = s => [...s.log].reverse().find(x => x.ev === 'praca')?.d;

const A = await conta('Duda'), B = await conta('Eli');
A.s = conectar(A); B.s = conectar(B);
const salaA = await salaComJogo(A, []);
const salaB = await salaComJogo(B, []);          // Eli joga em OUTRA sala
await esperar(A.s, 'hall'); await esperar(B.s, 'hall');
ok(viu(A.s, 'praca'), 'ao entrar, recebe o estado da Praça');
const p0 = ultimoPraca(A.s);
ok(p0.praca.obra?.codigo === 'FONTE' && p0.loja.length >= 4, 'obra atual é a Fonte e a loja tem itens');

// porta 1: resolve -> 1 chave na mão
A.s.emit('prosseguir'); await esperar(A.s, 'meu_enigma');
let r1 = await resposta(salaA.sessaoId, 1);
A.s.emit('responder', { resposta: r1.resposta });
await esperar(A.s, 'hall', { filtro: d => d.porta === 2 });
await sleep(400);
let p1 = ultimoPraca(A.s);
ok(p1.ganhos.length === 1 && p1.ganhos[0].recurso === 'chave' && p1.ganhos[0].qtd === 1, 'resolver a porta 1 deu 1 chave na mão');

// guardar
const g1 = p1.ganhos[0].id;
A.s.emit('destinar_ganho', { id: g1, destino: 'guardar' });
await sleep(500);
let p2 = ultimoPraca(A.s);
ok(p2.ganhos.length === 0 && p2.recursos.chave === 1, 'guardou: chave foi para o estoque pessoal');
A.s.emit('destinar_ganho', { id: g1, destino: 'obra' });
const av = await esperar(A.s, 'praca_aviso');
ok(av.erro === 'ganho', 'destinar o mesmo ganho de novo é recusado');
await sleep(800);
const ev1 = await q(`SELECT count(*)::int n FROM evento WHERE ator_id=$1 AND tipo_evento='GUARDOU_RECURSO'`, [A.id]);
ok(ev1[0].n === 1, 'guardar virou fato no ledger (GUARDOU_RECURSO)');

// porta 2 (html): resolve e dá à obra; Eli, em outra sala, vê a Praça mudar
A.s.emit('prosseguir'); await esperar(A.s, 'meu_enigma');
const r2 = await resposta(salaA.sessaoId, 2);
A.s.emit('responder', { resposta: r2.resposta });
await esperar(A.s, 'hall', { filtro: d => d.porta === 3 });
await sleep(400);
const g2 = ultimoPraca(A.s).ganhos[0];
const tB = Date.now();
A.s.emit('destinar_ganho', { id: g2.id, destino: 'obra' });
const pub = await esperar(B.s, 'praca_publica', { desde: tB });
ok(pub.obra.progresso.chave === 1 && pub.obra.doadores[0]?.apelido === 'Duda', 'Eli (outra sala) vê a chave da Duda na obra');

// completa a Fonte: faltam 7 chaves, 4 faíscas, 4 materiais. Simula as outras contribuições.
const obraId = Number((await q(`SELECT id FROM obra WHERE codigo='FONTE'`))[0].id);
await q(`INSERT INTO obra_contribuicao (obra_id, apelido, recurso, qtd) VALUES ($1,'(teste)','chave',6),($1,'(teste)','faisca',4),($1,'(teste)','material',4)`, [obraId]);
// dois ganhos de chave ao mesmo tempo, só falta 1: um completa, o outro é recusado
const gx = Number((await q(`INSERT INTO ganho (jogador_id, sessao_id, recurso, qtd) VALUES ($1,$2,'chave',1) RETURNING id`, [A.id, salaA.sessaoId]))[0].id);
const gy = Number((await q(`INSERT INTO ganho (jogador_id, sessao_id, recurso, qtd) VALUES ($1,$2,'chave',1) RETURNING id`, [B.id, salaB.sessaoId]))[0].id);
const t2 = Date.now();
A.s.emit('destinar_ganho', { id: gx, destino: 'obra' });
B.s.emit('destinar_ganho', { id: gy, destino: 'obra' });
const conc = await esperar(B.s, 'obra_concluida', { desde: t2 });
ok(conc.codigo === 'FONTE', `obra concluída avisada a todos (último: ${conc.ultimo})`);
await sleep(600);
const chavesFonte = (await q(`SELECT SUM(qtd)::int n FROM obra_contribuicao WHERE obra_id=$1 AND recurso='chave'`, [obraId]))[0].n;
ok(chavesFonte === 8, `corrida: a obra recebeu exatamente o que faltava (${chavesFonte}/8 chaves)`);
const naPista = (await q(`SELECT SUM(oc.qtd)::int n FROM obra_contribuicao oc JOIN obra o ON o.id=oc.obra_id WHERE o.codigo='PISTA'`))[0].n;
ok(naPista === 1, 'a segunda doação simultânea foi para a próxima obra (Pista), sem estourar a Fonte');
const bonus = Number((await q(`SELECT param('bonus_enigma', NULL, NULL) v`))[0].v);
ok(bonus === 4, 'desbloqueio da Fonte aplicado: bonus_enigma = 4');
const proxima = (await (await fetch(BASE + '/praca')).json());
ok(proxima.obra?.codigo === 'PISTA' && proxima.prontas.some(o => o.codigo === 'FONTE'), 'GET /praca: Fonte pronta, próxima obra é a Pista');

// loja: 3 chaves -> passagem livre
await q(`INSERT INTO jogador_recurso (jogador_id, recurso, qtd) VALUES ($1,'chave',3)
         ON CONFLICT (jogador_id, recurso) DO UPDATE SET qtd = 3`, [A.id]);
A.s.emit('comprar', { codigo: 'ATRAVESSAR' });
const est = await esperar(A.s, 'destino_estado', { filtro: d => d.cargas?.PASSAGEM_LIVRE >= 1 });
ok(est.cargas.PASSAGEM_LIVRE >= 1, 'comprou passagem livre com 3 chaves');
A.s.emit('comprar', { codigo: 'ATRAVESSAR' });
const sem = await esperar(A.s, 'praca_aviso', { filtro: d => d.erro });
ok(sem.erro === 'sem_recurso' && sem.falta === 'chave', 'sem chaves, a compra é recusada');

// loja: fôlego com faíscas (partida viva -> energia sobe)
await q(`INSERT INTO jogador_recurso (jogador_id, recurso, qtd) VALUES ($1,'faisca',2)
         ON CONFLICT (jogador_id, recurso) DO UPDATE SET qtd = 2`, [A.id]);
await q(`UPDATE partida_jogador SET energia = 50, dt_energia = now() WHERE sessao_id=$1 AND jogador_id=$2`, [salaA.sessaoId, A.id]);
const tF = Date.now();
A.s.emit('comprar', { codigo: 'FOLEGO' });
const en = await esperar(A.s, 'energia', { filtro: d => d.energia > 55, desde: tF });
ok(Math.round(en.energia) === 60, `fôlego comprado: energia 50 -> ${en.energia}`);

// bolso furado: o próximo ganho vem pela metade (1 chave -> 0, escapa). Eli, porta 1 da sala dele.
await q(`INSERT INTO jogador_efeito (jogador_id, efeito_codigo, cargas) VALUES ($1,'BOLSO_FURADO',1)
         ON CONFLICT (jogador_id, efeito_codigo) DO UPDATE SET cargas = 1`, [B.id]);
B.s.emit('prosseguir'); await esperar(B.s, 'meu_enigma');
const rb = await resposta(salaB.sessaoId, 1);
B.s.emit('responder', { resposta: rb.resposta });
await esperar(B.s, 'hall', { filtro: d => d.porta === 2 });
await sleep(500);
const gf = await q(`SELECT qtd, furado, destino FROM ganho WHERE jogador_id=$1 AND porta=1 AND sessao_id=$2`, [B.id, salaB.sessaoId]);
ok(gf[0]?.furado === true && gf[0].qtd === 0 && gf[0].destino === 'escapou', 'bolso furado: o ganho escapou (metade de 1 = 0)');
ok(!ultimoPraca(B.s).ganhos.some(g => g.porta === 1), 'o ganho que escapou não aparece na mão');

A.s.disconnect(); B.s.disconnect();
const f = resumo('passos 3 e 4');
await pool.end();
process.exit(f ? 1 : 0);
