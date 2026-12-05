// Passo 1: atos dos enigmas -> ledger -> limiar -> outbox -> recibo + efeitos.
import { conta, conectar, esperar, viu, q, ok, resumo, salaComJogo, param, sleep, pool } from './lib.mjs';

console.log('== Passo 1: recibo e efeitos do destino ==');
await param('destino_atraso_min_seg', 0);
await param('destino_atraso_max_seg', 0);
// peso maior só neste teste, para cruzar os patamares com poucos atos
await q(`UPDATE regra_destino SET peso = -12 WHERE codigo = 'NEGAR_AJUDA'`);

try {
    const A = await conta('Ana'), B = await conta('Beto');
    A.s = conectar(A); B.s = conectar(B);
    const { codigo, sessaoId } = await salaComJogo(A, [B]);
    ok(!!codigo, `sala ${codigo} criada e iniciada`);
    await esperar(A.s, 'hall'); await esperar(B.s, 'hall');
    ok(viu(A.s, 'destino_estado'), 'conta logada recebe destino_estado ao entrar');

    // Beto entra na porta 1 e pede ajuda
    B.s.emit('prosseguir'); await esperar(B.s, 'meu_enigma');
    B.s.emit('pedir_ajuda'); await esperar(A.s, 'pediu_ajuda');
    const bSock = B.s.id;

    // Ana nega 2x -> -24 -> cruza -15 (ISOLADO_1 = LUZ_FRIA)
    A.s.emit('nao_ajudar', { paraSocketId: bSock }); await esperar(A.s, 'recusou_ajuda');
    A.s.emit('nao_ajudar', { paraSocketId: bSock }); await esperar(A.s, 'recusou_ajuda');
    const d1 = await esperar(A.s, 'destino', { timeout: 10000 });
    ok(d1.efeito === 'LUZ_FRIA', `1º recibo: efeito LUZ_FRIA (veio ${d1.efeito})`);
    ok(d1.recibo?.ato?.tipo === 'NEGOU_AJUDA' && d1.recibo.ato.alvo === 'Beto', 'recibo aponta o ato: negou ajuda a Beto');
    ok(d1.aura?.includes('LUZ_FRIA'), 'aura agora tem LUZ_FRIA');
    ok(!JSON.stringify(d1).match(/saldo|peso|eixo|limiar|pontos/i), 'recibo não vaza saldo/peso/eixo/limiar');
    await sleep(300);
    ok(!viu(B.s, 'destino'), 'Beto NÃO recebe o recibo da Ana');

    // Ana escreve no mural e nega de novo -> -36 -> ISOLADO_2 (PORTA_EM_DUPLA), frase no recibo
    A.s.emit('mensagem', { texto: 'espera aí que eu já volto' });
    await sleep(200);
    A.s.emit('nao_ajudar', { paraSocketId: bSock }); await esperar(A.s, 'recusou_ajuda');
    const d2 = await esperar(A.s, 'destino', { timeout: 10000 });
    ok(d2.efeito === 'PORTA_EM_DUPLA', `2º recibo: PORTA_EM_DUPLA (veio ${d2.efeito})`);
    ok(d2.recibo?.ato?.frase === 'espera aí que eu já volto', 'a frase do mural voltou no recibo');
    ok((d2.recibo?.antes || []).length >= 1, 'recibo lista atos anteriores do mesmo sentido');
    ok(d2.cargas?.PORTA_EM_DUPLA === 1, 'carga PORTA_EM_DUPLA = 1');
    ok(d2.aura?.includes('LUZ_FRIA'), 'aura continua fria no 2º patamar');

    // Ana tenta entrar na porta -> trancada (Beto está vivo na sala: não pode forçar já)
    A.s.emit('prosseguir');
    const tr = await esperar(A.s, 'porta_trancada');
    ok(tr.porta === 1 && tr.podeForcar === false && tr.esperaSeg > 0, `porta trancada, sem forçar ainda (espera ${tr.esperaSeg}s)`);
    const trB = await esperar(B.s, 'tranca');
    ok(trB.trancado === true && trB.nome === 'Ana', 'Beto vê que a porta da Ana está trancada');
    A.s.emit('forcar_porta');
    const tr2 = await esperar(A.s, 'porta_trancada');
    ok(tr2.podeForcar === false, 'forçar antes da hora é recusado');

    // Beto segura a porta
    const eB0 = (await q(`SELECT energia_atual(id) e FROM partida_jogador WHERE sessao_id=$1 AND jogador_id=$2`, [sessaoId, B.id]))[0].e;
    B.s.emit('segurar_porta', { paraSocketId: A.s.id });
    await esperar(A.s, 'porta_liberada');
    const eB1 = (await q(`SELECT energia_atual(id) e FROM partida_jogador WHERE sessao_id=$1 AND jogador_id=$2`, [sessaoId, B.id]))[0].e;
    ok(Number(eB0) - Number(eB1) >= 2.9, `segurar custou energia ao Beto (${(eB0 - eB1).toFixed(1)}%)`);
    const cg = (await q(`SELECT cargas FROM jogador_efeito WHERE jogador_id=$1 AND efeito_codigo='PORTA_EM_DUPLA'`, [A.id]))[0];
    ok(cg.cargas === 0, 'carga PORTA_EM_DUPLA gasta');
    A.s.emit('prosseguir');
    const en = await esperar(A.s, 'meu_enigma');
    ok(en.porta === 1, 'Ana entra na porta depois de Beto segurar');
    await sleep(500);
    const seg = await q(`SELECT count(*)::int n FROM evento WHERE tipo_evento='SEGUROU_PORTA' AND ator_id=$1 AND alvo_id=$2`, [B.id, A.id]);
    ok(seg[0].n === 1, 'evento SEGUROU_PORTA gravado (Beto -> Ana)');

    // ECO: dá uma carga pelo banco e ouve
    await q(`INSERT INTO jogador_efeito (jogador_id, efeito_codigo, cargas) VALUES ($1,'ECO',1)
             ON CONFLICT (jogador_id, efeito_codigo) DO UPDATE SET cargas = 1`, [A.id]);
    A.s.emit('ouvir_eco', {});
    const eco = await esperar(A.s, 'eco');
    const resp = (await q(`SELECT e.resposta FROM sessao_enigma se JOIN enigma e ON e.id=se.enigma_id WHERE se.sessao_id=$1 AND se.ordem=1`, [sessaoId]))[0].resposta;
    ok(eco.pista && eco.pista[0] === resp.trim()[0] && eco.pista.length === resp.trim().length, `eco mascara a resposta ("${resp}" -> "${eco.pista}")`);
    A.s.emit('ouvir_eco', {});
    const neg = await esperar(A.s, 'efeito_negado');
    ok(neg.motivo === 'sem_carga', 'segundo eco sem carga é negado');

    // PASSAGEM_LIVRE: atravessa a porta 1
    await q(`INSERT INTO jogador_efeito (jogador_id, efeito_codigo, cargas) VALUES ($1,'PASSAGEM_LIVRE',1)
             ON CONFLICT (jogador_id, efeito_codigo) DO UPDATE SET cargas = 1`, [A.id]);
    A.s.emit('usar_passagem');
    const h = await esperar(A.s, 'hall', { filtro: d => d.porta === 2 });
    ok(h.porta === 2, 'passagem livre levou Ana ao hall da porta 2');

    // consequência que nasce enquanto o dono está FORA: espera e chega quando ele volta
    B.s.disconnect();
    await sleep(800);
    await q(`INSERT INTO consequencia (jogador_id, efeito_codigo, payload, evento_id)
             SELECT $1, 'FOLEGO_EXTRA', '{}'::jsonb, (SELECT max(id) FROM evento WHERE ator_id=$1)`, [B.id]);
    await sleep(3500);
    const pend = await q(`SELECT dt_entrega FROM consequencia WHERE jogador_id=$1 AND efeito_codigo='FOLEGO_EXTRA'`, [B.id]);
    ok(pend[0].dt_entrega === null, 'consequência de quem está fora fica pendente');
    B.s = conectar(B);
    B.s.emit('entrar_sala', { avatar_codigo: 'A02', codigo });
    const dB = await esperar(B.s, 'destino', { timeout: 10000 });
    ok(dB.efeito === 'FOLEGO_EXTRA', 'ao voltar, Beto recebe a consequência que esperava');
    ok(viu(B.s, 'energia'), 'FOLEGO_EXTRA mexeu na energia da partida');

    // auditoria: todo roll gravado
    const semRoll = await q(`SELECT count(*)::int n FROM destino_lancamento WHERE roll IS NULL`);
    ok(semRoll[0].n === 0, 'todo lançamento tem o roll gravado');

    A.s.disconnect(); B.s.disconnect();
} finally {
    await q(`UPDATE regra_destino SET peso = -6 WHERE codigo = 'NEGAR_AJUDA'`);
    await param('destino_atraso_min_seg', 20);
    await param('destino_atraso_max_seg', 150);
}
const f = resumo('passo 1');
await pool.end();
process.exit(f ? 1 : 0);
