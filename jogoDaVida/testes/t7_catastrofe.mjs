// Passo 7: temporada (mesmo mapa), legado entre equipes, catástrofes, sino, doença na sala.
import { conta, conectar, esperar, viu, q, ok, resumo, salaComJogo, sleep, pool, param, BASE } from './lib.mjs';

console.log('== Passo 7: catástrofes e temporadas ==');
await param('mundo_catastrofe_seg', 0);           // nada automático: o teste provoca
await param('catastrofe_aviso_seg', 0);
await param('catastrofe_peso_destino', 1);        // alvo sempre pelo destino (menor saldo)
await param('sala_doenca_seg', 0);
await q(`UPDATE mundo_temporada SET legado = '{}'::jsonb`);

// admin (para provocar catástrofes)
const r = await fetch(BASE + '/admin/entrar', { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `usuario=admin&senha=${encodeURIComponent(process.env.JV_TESTE_ADMIN_SENHA || 'teste')}` });
const adminCookie = r.headers.get('set-cookie').split(';')[0];
const provocar = (sessao, ordem, tipo) => fetch(BASE + '/admin/catastrofe', { method: 'POST', redirect: 'manual',
    headers: { cookie: adminCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `sessao=${sessao}&ordem=${ordem}&tipo=${tipo}` });

const portaMundo = async sid => Number((await q(`SELECT se.ordem FROM sessao_enigma se JOIN enigma e ON e.id=se.enigma_id WHERE se.sessao_id=$1 AND e.tipo='mundo'`, [sid]))[0].ordem);
async function irAoMundo(P, sid, ordem) {
    await q(`UPDATE partida_jogador SET porta=$3 WHERE sessao_id=$1 AND jogador_id=$2`, [sid, P.id, ordem]);
    const t = Date.now();
    P.s.emit('prosseguir');
    const st = await esperar(P.s, 'meu_enigma', { desde: t });
    P.s.emit('mundo_entrar');
    return { st, mapa: await esperar(P.s, 'mundo_mapa', { desde: t }) };
}
const ultimoEstado = s => [...s.log].reverse().find(x => x.ev === 'mundo_estado')?.d;
const posDe = (s, id) => ultimoEstado(s)?.jogadores.find(j => Number(j.id) === Number(id));

const A = await conta('Nina'), B = await conta('Otto'), C = await conta('Pia'), D = await conta('Rui');
for (const P of [A, B, C, D]) P.s = conectar(P);
// Otto com destino bem negativo: é o alvo "pelo destino"
await q(`INSERT INTO destino_saldo (jogador_id, eixo, pontos) VALUES ($1,'SOLIDARIEDADE',-100)
         ON CONFLICT (jogador_id, eixo) DO UPDATE SET pontos = -100`, [B.id]);
// Nina entra com provisão (3 comidas)
await q(`INSERT INTO jogador_efeito (jogador_id, efeito_codigo, cargas) VALUES ($1,'PROVISAO',1)
         ON CONFLICT (jogador_id, efeito_codigo) DO UPDATE SET cargas = 1`, [A.id]);

const s1 = await salaComJogo(A, [B]);
const s2 = await salaComJogo(C, []);
for (const P of [A, B, C]) await esperar(P.s, 'hall');
const pm1 = await portaMundo(s1.sessaoId), pm2 = await portaMundo(s2.sessaoId);
const mA = await irAoMundo(A, s1.sessaoId, pm1);
const mB = await irAoMundo(B, s1.sessaoId, pm1);
const mC = await irAoMundo(C, s2.sessaoId, pm2);
ok(mA.st.tipo === 'mundo', `Nina e Otto no Mundo (porta ${pm1})`);
ok(pm1 === pm2 && mA.mapa.mapa.blocos === mC.mapa.mapa.blocos, 'temporada: salas diferentes jogam o MESMO mapa');
ok(mA.mapa.eu.inv.comida === 3, 'provisão comprada: Nina entrou com 3 comidas');
const praca = await (await fetch(BASE + '/praca')).json();
ok(praca.temporada?.numero >= 1, `Praça mostra a temporada ${praca.temporada?.numero}`);

// ── legado: Nina deixa 2 comidas para a próxima equipe ──
const bau = mA.mapa.mapa.bau;
A.s.emit('mundo_minerar', { alvo: { x: bau.x + 1, y: bau.y + 1 } });   // anda para perto do baú
await sleep(2500);
A.s.emit('mundo_minerar', { alvo: null });
A.s.emit('mundo_legar', { item: 'comida', modo: 'um' });
A.s.emit('mundo_legar', { item: 'comida', modo: 'um' });
await sleep(1200);
const leg = (await q(`SELECT legado FROM mundo_temporada WHERE now() >= inicio AND now() < fim`))[0].legado;
ok(leg.comida === 2, `legado da temporada: ${JSON.stringify(leg)}`);
const evL = await q(`SELECT count(*)::int n FROM evento WHERE tipo_evento='DEIXOU_LEGADO' AND ator_id=$1`, [A.id]);
ok(evL[0].n === 2, 'DEIXOU_LEGADO gravado');

// Rui, numa sala nova, abre um mundo novo: o baú já vem com o legado
const s3 = await salaComJogo(D, []);
await esperar(D.s, 'hall');
const pm3 = await portaMundo(s3.sessaoId);
await irAoMundo(D, s3.sessaoId, pm3);
const avD = await esperar(D.s, 'mundo_aviso', { filtro: d => /deixou/.test(d.texto), timeout: 5000 });
ok(/Nina/.test(avD.texto) && /2 comida/.test(avD.texto), `Rui é avisado: "${avD.texto}"`);
await sleep(300);
ok(ultimoEstado(D.s)?.bau.inv.comida === 2, 'o baú do mundo novo começou com as 2 comidas');
const leg2 = (await q(`SELECT legado FROM mundo_temporada WHERE now() >= inicio AND now() < fim`))[0].legado;
ok((leg2.comida || 0) === 0, 'o legado foi consumido (só uma equipe o recebe)');

// ── doença no Mundo: alvo pelo destino (Otto); não minera; Nina cura com comida ──
let t0 = Date.now();
await provocar(s1.sessaoId, pm1, 'doenca');
const cat = await esperar(A.s, 'mundo_catastrofe', { desde: t0 });
ok(cat.tipo === 'doenca' && cat.alvos.length === 1 && cat.alvos[0] === 'Otto', `doença pegou ${cat.alvos} (menor saldo de destino)`);
await sleep(300);
ok(posDe(A.s, B.id)?.doente === true, 'todos veem Otto doente');
const evC = await q(`SELECT contexto FROM evento WHERE tipo_evento='SOFREU_CATASTROFE' AND ator_id=$1 ORDER BY id DESC LIMIT 1`, [B.id]);
ok(evC[0]?.contexto.modo === 'destino' && evC[0].contexto.roll_modo != null, 'o sorteio e o modo (destino) ficaram gravados no evento');
const pB = posDe(B.s, B.id);
// Nina vai até Otto e cuida
A.s.emit('mundo_minerar', { alvo: { x: pB.x, y: pB.y } });
let perto = false;
for (let i = 0; i < 40 && !perto; i++) {
    await sleep(250);
    const a = posDe(A.s, A.id), b = posDe(A.s, B.id);
    perto = a && b && Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;
}
ok(perto, 'Nina chegou perto do Otto');
const b2 = posDe(A.s, B.id);
t0 = Date.now();
A.s.emit('mundo_usar', { x: b2.x, y: b2.y, item: 'comida' });
const cur = await esperar(B.s, 'mundo_aviso', { filtro: d => /cuidou de você/.test(d.texto), desde: t0 });
ok(!!cur, 'Otto: "Nina cuidou de você"');
await sleep(400);
ok(posDe(A.s, B.id)?.doente === false, 'Otto não está mais doente');
await sleep(600);
const evCu = await q(`SELECT count(*)::int n FROM evento WHERE tipo_evento='CUIDOU_DOENTE' AND ator_id=$1 AND alvo_id=$2`, [A.id, B.id]);
ok(evCu[0].n === 1, 'CUIDOU_DOENTE gravado (Nina -> Otto)');

// ── terremoto: todos espalhados ──
const antesA = posDe(A.s, A.id), antesB = posDe(A.s, B.id);
t0 = Date.now();
await provocar(s1.sessaoId, pm1, 'terremoto');
const ter = await esperar(B.s, 'mundo_catastrofe', { desde: t0 });
await sleep(400);
const depA = posDe(A.s, A.id), depB = posDe(A.s, B.id);
ok(ter.tipo === 'terremoto' && (depA.x !== antesA.x || depA.y !== antesA.y || depB.x !== antesB.x || depB.y !== antesB.y), 'terremoto moveu os jogadores');
ok(Math.hypot(depA.x - depB.x, depA.y - depB.y) >= 4, `e os separou (distância ${Math.hypot(depA.x - depB.x, depA.y - depB.y).toFixed(1)})`);

// ── sino da Torre: avisa antes, e o aviso é do que vem ──
await param('catastrofe_aviso_seg', 2);
await param('mundo_catastrofe_seg', 4);
await param('mundo_catastrofe_prob', 1);
t0 = Date.now();
A.s.emit('mundo_entrar');                         // reentrada atualiza os parâmetros do mundo
const sino = await esperar(B.s, 'mundo_sino', { desde: t0, timeout: 8000 });
const veio = await esperar(B.s, 'mundo_catastrofe', { desde: t0, timeout: 8000 });
ok(sino.tipo === veio.tipo, `o sino avisou "${sino.tipo}" ${sino.em}s antes, e veio "${veio.tipo}"`);
await param('mundo_catastrofe_seg', 0); await param('catastrofe_aviso_seg', 0); await param('mundo_catastrofe_prob', 0.7);
A.s.emit('mundo_entrar'); await sleep(300);

// ── doença na sala: alguém adoece; doação de energia de outro cura ──
const E = await conta('Sol'); E.s = conectar(E);
C.s.emit('mundo_sair', { hall: true });
await esperar(C.s, 'hall', { timeout: 8000 }).catch(() => {});
E.s.emit('entrar_sala', { avatar_codigo: 'A03', codigo: s2.codigo });
await esperar(E.s, 'hall');
await q(`UPDATE partida_jogador SET porta = 1 WHERE sessao_id=$1`, [s2.sessaoId]);
await q(`UPDATE partida_jogador SET energia = 100, dt_energia = now(), dt_fim = NULL WHERE sessao_id=$1`, [s2.sessaoId]);   // doente CHEIO também é curável
t0 = Date.now();
await provocar(s2.sessaoId, 0, 'doenca_sala');
const quemAdoeceu = await Promise.race([
    esperar(C.s, 'adoeceu', { desde: t0 }).then(() => C), esperar(E.s, 'adoeceu', { desde: t0 }).then(() => E)]);
const cuidador = quemAdoeceu === C ? E : C;
ok(!!quemAdoeceu, `${quemAdoeceu.apelido} adoeceu na sala`);
const niv = await esperar(cuidador.s, 'niveis', { filtro: d => d.lista.some(x => x.doente), desde: t0 });
ok(niv.lista.find(x => x.doente)?.nome === quemAdoeceu.apelido, 'a sala vê quem está doente');
t0 = Date.now();
cuidador.s.emit('doar_energia', { paraSocketId: quemAdoeceu.s.id });
const cu = await esperar(quemAdoeceu.s, 'curou', { desde: t0 });
ok(cu.por === cuidador.apelido, `${cuidador.apelido} curou com uma doação de energia`);
await sleep(800);
const evS = await q(`SELECT count(*)::int n FROM evento WHERE tipo_evento='CUIDOU_DOENTE' AND ator_id=$1`, [cuidador.id]);
ok(evS[0].n === 1, 'CUIDOU_DOENTE (sala) gravado');

for (const P of [A, B, C, D, E]) P.s.disconnect();
await param('catastrofe_peso_destino', 0.5);
await param('mundo_catastrofe_seg', 60);
await param('sala_doenca_seg', 300);
await q(`DELETE FROM destino_saldo WHERE jogador_id = $1`, [B.id]);
const f = resumo('passo 7');
await pool.end();
process.exit(f ? 1 : 0);
