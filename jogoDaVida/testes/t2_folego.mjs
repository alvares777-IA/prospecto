// Passo 2: fôlego persistente, recarga, piso como empréstimo, anônimo.
import { conta, conectar, esperar, q, ok, resumo, salaComJogo, sleep, pool, BASE } from './lib.mjs';

console.log('== Passo 2: fôlego ==');
const energiaPartida = async (sid, jid) => Number((await q(
    `SELECT energia_atual(id) e FROM partida_jogador WHERE sessao_id=$1 AND jogador_id=$2`, [sid, jid]))[0]?.e);
const folego = async jid => Number((await q(`SELECT folego_atual($1) f`, [jid]))[0].f);
const guardado = async jid => Number((await q(`SELECT energia FROM jogador WHERE id=$1`, [jid]))[0].energia);

const A = await conta('Clara');
ok(Math.round(await folego(A.id)) === 100, 'conta nova começa com fôlego 100');

// 1. partida nasce do fôlego e a conta fica zerada enquanto joga
A.s = conectar(A);
let sala = await salaComJogo(A, []);
await esperar(A.s, 'hall');
ok(Math.round(await energiaPartida(sala.sessaoId, A.id)) === 100, 'partida nasce com o fôlego (100)');
ok(await guardado(A.id) === 0, 'fôlego da conta fica na partida (conta zerada)');

// 2. erra duas vezes e sai: o que sobrou volta para a conta
A.s.emit('prosseguir'); await esperar(A.s, 'meu_enigma');
A.s.emit('responder', { resposta: 'zzz errado' }); await esperar(A.s, 'resposta_errada');
A.s.emit('responder', { resposta: 'zzz errado 2' }); await esperar(A.s, 'resposta_errada');
const antesSair = await energiaPartida(sala.sessaoId, A.id);
A.s.disconnect(); await sleep(1200);
const devolvido = await guardado(A.id);
ok(Math.abs(devolvido - antesSair) < 1.5, `ao sair, a partida devolve ao fôlego (${antesSair.toFixed(1)} -> ${devolvido.toFixed(1)})`);

// 3. recarga: simula 1h fora (o guardado continua o mesmo, o relógio anda)
await q(`UPDATE jogador SET dt_energia = dt_energia - interval '1 hour' WHERE id = $1`, [A.id]);
const rec = await folego(A.id);
ok(Math.abs(rec - Math.min(100, devolvido + 10)) < 0.5, `recarga de 10%/h: ${devolvido.toFixed(1)} + 1h = ${rec.toFixed(1)}`);
const eu = await (await fetch(BASE + '/eu', { headers: { cookie: A.cookie } })).json();
ok(eu.folego && Math.abs(eu.folego.folego - rec) <= 1 && eu.folego.recargaHora === 10, '/eu mostra o fôlego e a recarga');

// 4. voltar para a MESMA sala: a recarga entra na partida
A.s = conectar(A);
A.s.emit('entrar_sala', { avatar_codigo: 'A01', codigo: sala.codigo });
await esperar(A.s, 'presenca_confirmada');
await sleep(800);
const voltou = await energiaPartida(sala.sessaoId, A.id);
ok(Math.abs(voltou - rec) < 1.5, `voltando à sala, a partida retoma com o fôlego recarregado (${voltou.toFixed(1)})`);
ok(await guardado(A.id) === 0, 'e a conta volta a ficar zerada');

// 5. reconexão rápida (corrida entre a gravação da saída e a volta): não perde energia
A.s.disconnect();
A.s = conectar(A);
A.s.emit('entrar_sala', { avatar_codigo: 'A01', codigo: sala.codigo });
await esperar(A.s, 'presenca_confirmada'); await sleep(1500);
const rapida = await energiaPartida(sala.sessaoId, A.id);
ok(rapida > rec - 2, `reconexão rápida preserva a energia (${rapida.toFixed(1)})`);
A.s.emit('sair_da_sala'); A.s.disconnect(); await sleep(1000);

// 6. piso como empréstimo: fôlego 5 -> partida 25, mas devolve só o que era seu
await q(`UPDATE jogador SET energia = 5, dt_energia = now() WHERE id = $1`, [A.id]);
A.s = conectar(A);
sala = await salaComJogo(A, []);
await esperar(A.s, 'hall');
const comPiso = await energiaPartida(sala.sessaoId, A.id);
const emp = Number((await q(`SELECT emprestimo FROM partida_jogador WHERE sessao_id=$1 AND jogador_id=$2`, [sala.sessaoId, A.id]))[0].emprestimo);
ok(Math.round(comPiso) === 25 && Math.round(emp) === 20, `com 5 de fôlego, partida nasce com o piso 25 (empréstimo ${emp})`);
A.s.disconnect(); await sleep(1200);
const aposEmp = await guardado(A.id);
ok(aposEmp > 3 && aposEmp < 6, `saindo logo, o empréstimo é descontado (fôlego ${aposEmp.toFixed(1)}, não 25)`);

// 7. anônimo: sempre energia_inicial, sem fôlego
const anon = { apelido: 'Anon', s: conectar(null) };
const sa = await salaComJogo(anon, []);
await esperar(anon.s, 'hall');
const anonId = Number((await q(`SELECT jogador_id FROM partida_jogador WHERE sessao_id=$1`, [sa.sessaoId]))[0].jogador_id);
ok(Math.round(await energiaPartida(sa.sessaoId, anonId)) === 100, 'anônimo entra com energia_inicial (100)');
anon.s.disconnect(); await sleep(800);
const sumiu = await q(`SELECT 1 FROM jogador WHERE id=$1`, [anonId]);
ok(sumiu.length === 0, 'anônimo é apagado ao sair (sem fôlego guardado)');

const f = resumo('passo 2');
await pool.end();
process.exit(f ? 1 : 0);
