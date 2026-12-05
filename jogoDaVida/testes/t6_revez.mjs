// Passo 6: revezamento — desbloqueado pela obra A Pista; a equipe soma pontos.
import { conta, conectar, esperar, viu, q, ok, resumo, salaComJogo, sleep, pool, param } from './lib.mjs';

console.log('== Passo 6: revezamento ==');
await q(`UPDATE enigma SET ativo = 'N' WHERE origem = 'revezamento:1'`);
// a Fonte pronta, a Pista quase: falta 1 engrenagem
await q(`DELETE FROM obra_contribuicao`);
await q(`UPDATE obra SET dt_concluida = CASE WHEN codigo = 'FONTE' THEN now() ELSE NULL END`);
const pista = Number((await q(`SELECT id FROM obra WHERE codigo='PISTA'`))[0].id);
await q(`INSERT INTO obra_contribuicao (obra_id, apelido, recurso, qtd) VALUES ($1,'(teste)','chave',10),($1,'(teste)','faisca',8),($1,'(teste)','material',6),($1,'(teste)','engrenagem',1)`, [pista]);

const A = await conta('Jo'), B = await conta('Kai'), C = await conta('Lia');
for (const P of [A, B, C]) P.s = conectar(P);

// Jo dá a última engrenagem -> Pista pronta -> o revezamento abre
const sx = await salaComJogo(A, [], { iniciar: false });
const g = Number((await q(`INSERT INTO ganho (jogador_id, sessao_id, recurso, qtd) VALUES ($1,$2,'engrenagem',1) RETURNING id`, [A.id, sx.sessaoId]))[0].id);
A.s.emit('destinar_ganho', { id: g, destino: 'obra' });
const conc = await esperar(A.s, 'obra_concluida');
ok(conc.codigo === 'PISTA', 'a obra A Pista ficou pronta');
await sleep(300);
ok((await q(`SELECT ativo FROM enigma WHERE origem='revezamento:1'`))[0].ativo === 'S', 'o desbloqueio ativou a porta do revezamento');
A.s.disconnect(); A.s = conectar(A);

// sala nova já tem o revezamento na sequência
const sala = await salaComJogo(A, [B, C]);
const seq = await q(`SELECT se.ordem, e.tipo FROM sessao_enigma se JOIN enigma e ON e.id=se.enigma_id WHERE se.sessao_id=$1 ORDER BY se.ordem`, [sala.sessaoId]);
const ordemRv = seq.find(x => x.tipo === 'revezamento')?.ordem;
ok(!!ordemRv, `sequência da sala nova tem o revezamento (porta ${ordemRv})`);
for (const P of [A, B, C]) await esperar(P.s, 'hall');
await q(`UPDATE partida_jogador SET porta = $2 WHERE sessao_id = $1`, [sala.sessaoId, ordemRv]);   // todos chegam à porta
for (const P of [A, B]) { P.s.emit('prosseguir'); const st = await esperar(P.s, 'meu_enigma'); ok(st.tipo === 'revezamento', `${P.apelido} abre a porta do revezamento`); }

A.s.emit('revez_pedir');
const e0 = await esperar(A.s, 'revez_estado');
ok(e0.meta === 300 && e0.total === 0 && !e0.bastao, 'placar começa em 0/300, bastão livre');

// Jo pega o bastão; Kai tenta e não consegue
const enA0 = Number((await q(`SELECT energia_atual(id) e FROM partida_jogador WHERE sessao_id=$1 AND jogador_id=$2`, [sala.sessaoId, A.id]))[0].e);
A.s.emit('revez_pegar'); await esperar(A.s, 'revez_bastao');
const enA1 = Number((await q(`SELECT energia_atual(id) e FROM partida_jogador WHERE sessao_id=$1 AND jogador_id=$2`, [sala.sessaoId, A.id]))[0].e);
ok(enA0 - enA1 >= 4.9, `pegar o bastão custa energia (${(enA0 - enA1).toFixed(1)}%)`);
B.s.emit('revez_pegar');
const oc = await esperar(B.s, 'revez_aviso');
ok(oc.erro === 'ocupado', 'com o bastão na mão de outro, não dá para pegar');
B.s.emit('responder', { resposta: '500' });
const semB = await esperar(B.s, 'revez_volta');
ok(semB.erro === 'sem_bastao', 'pontos sem o bastão não valem');

// Jo corre: 120
A.s.emit('responder', { resposta: '120' });
const v1 = await esperar(A.s, 'revez_volta');
ok(v1.aceita && v1.total === 120 && !v1.concluiuAgora, 'volta da Jo: +120 (equipe 120/300)');

// bastão esquecido expira
await param('revezamento_bastao_seg', 2);
C.s.emit('prosseguir'); await esperar(C.s, 'meu_enigma');
C.s.emit('revez_pegar'); await esperar(C.s, 'revez_bastao');
await sleep(7500);
const exp = await esperar(A.s, 'feed', { filtro: d => /demorou demais/.test(d.texto) });
ok(!!exp, 'bastão parado demais volta a ficar livre (e a sala é avisada)');
C.s.emit('responder', { resposta: '200' });
const vC = await esperar(C.s, 'revez_volta');
ok(vC.erro === 'sem_bastao', 'quem perdeu o bastão não entrega a volta');
await param('revezamento_bastao_seg', 240);
C.s.emit('voltar_hall'); await esperar(C.s, 'hall');   // Lia fica no hall, sem correr

// Kai corre com pontuação absurda: limitada ao teto (250) -> 370 >= 300 -> todos passam
B.s.emit('revez_pegar'); await esperar(B.s, 'revez_bastao');
const t0 = Date.now();
B.s.emit('responder', { resposta: '99999' });
const v2 = await esperar(B.s, 'revez_volta');
ok(v2.pontos === 250 && v2.total === 370 && v2.concluiuAgora, 'volta limitada ao teto (250); equipe 370 — meta batida');
for (const P of [A, B, C]) {
    const h = await esperar(P.s, 'hall', { filtro: d => d.porta === ordemRv + 1, desde: t0 });
    ok(!!h, `${P.apelido} passou para a porta ${ordemRv + 1}${P === C ? ' (sem ter corrido)' : ''}`);
}
await sleep(800);
const gs = await q(`SELECT jogador_id, recurso FROM ganho WHERE sessao_id=$1 AND porta=$2`, [sala.sessaoId, ordemRv]);
ok(gs.length === 2 && gs.every(x => x.recurso === 'faisca') && !gs.some(x => Number(x.jogador_id) === C.id),
   'quem correu (Jo e Kai) leva faísca; quem foi carregado (Lia) não');
const ce = await q(`SELECT ator_id FROM evento WHERE tipo_evento='CARREGOU_EQUIPE' AND sessao_id=$1`, [sala.sessaoId]);
ok(ce.length === 2, 'CARREGOU_EQUIPE gravado para os dois corredores');

// quem chega depois passa direto
const D = await conta('Mar'); D.s = conectar(D);
D.s.emit('entrar_sala', { avatar_codigo: 'A03', codigo: sala.codigo });
await esperar(D.s, 'hall');
await q(`UPDATE partida_jogador SET porta = $3 WHERE sessao_id = $1 AND jogador_id = $2`, [sala.sessaoId, D.id, ordemRv]);
D.s.emit('prosseguir');
const hD = await esperar(D.s, 'hall', { filtro: d => d.porta === ordemRv + 1 });
ok(!!hD, 'quem chega depois da meta batida passa direto pela porta');

for (const P of [A, B, C, D]) P.s.disconnect();
const f = resumo('passo 6');
await pool.end();
process.exit(f ? 1 : 0);
