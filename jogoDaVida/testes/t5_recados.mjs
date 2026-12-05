// Passo 5: recados nas portas (entre salas) e desafio do dia.
import { conta, conectar, esperar, viu, q, ok, resumo, salaComJogo, sleep, pool, BASE } from './lib.mjs';

console.log('== Passo 5: recados e desafio do dia ==');
const resp = async (sid, ordem) => (await q(
    `SELECT e.id, e.resposta FROM sessao_enigma se JOIN enigma e ON e.id = se.enigma_id WHERE se.sessao_id=$1 AND se.ordem=$2`, [sid, ordem]))[0];

// recados de testes anteriores na porta 1 atrapalhariam a contagem
const en1 = Number((await q(`SELECT id FROM enigma WHERE ativo='S' AND (fase IS NULL OR tipo='mundo') ORDER BY ordem NULLS LAST, id LIMIT 1`))[0].id);
await q(`DELETE FROM recado WHERE enigma_id = $1`, [en1]);

const A = await conta('Fabi'), B = await conta('Gil'), C = await conta('Hugo');
A.s = conectar(A);
const sa = await salaComJogo(A, []);
await esperar(A.s, 'hall');
A.s.emit('prosseguir'); await esperar(A.s, 'meu_enigma');
const r1 = await resp(sa.sessaoId, 1);
ok(r1.id == en1, 'porta 1 é o mesmo enigma em toda sala (sequência pelo catálogo)');
A.s.emit('responder', { resposta: r1.resposta });
const pr = await esperar(A.s, 'pode_recado');
ok(pr.ordem === 1, 'resolver a porta 1 convida a deixar recado nela');
A.s.emit('deixar_recado', { ordem: 1, texto: `é ${r1.resposta}, fácil` });
let rr = await esperar(A.s, 'recado_resultado');
ok(rr.erro === 'tem_resposta', 'recado com a resposta dentro é recusado');
A.s.emit('mensagem', { texto: 'isso aqui ninguém lê' });   // frase do mural NÃO deve ir no recibo do recado
A.s.emit('deixar_recado', { ordem: 1, texto: 'pense no que fica embaixo da terra' });
rr = await esperar(A.s, 'recado_resultado');
ok(rr.ok === true, 'recado com pista foi aceito');
A.s.emit('deixar_recado', { ordem: 1, texto: 'outro recado' });
rr = await esperar(A.s, 'recado_resultado');
ok(rr.erro === 'ja_deixou', 'só um recado por pessoa por porta');

// Gil, em OUTRA sala, abre a porta 1 e lê o recado da Fabi
B.s = conectar(B);
const sb = await salaComJogo(B, []);
await esperar(B.s, 'hall');
B.s.emit('prosseguir'); await esperar(B.s, 'meu_enigma');
B.s.emit('pedir_recados', {});   // o navegador pede ao abrir a porta
const lista = await esperar(B.s, 'recados');
const meuRec = lista.recados.find(x => x.apelido === 'Fabi');
ok(!!meuRec && meuRec.texto === 'pense no que fica embaixo da terra', 'Gil, em outra sala, lê o recado da Fabi');
B.s.emit('votar_recado', { id: meuRec.id, voto: 1 });
let vr = await esperar(B.s, 'voto_resultado');
ok(vr.erro === 'nao_jogou', 'só vota quem já tentou a porta');
B.s.emit('responder', { resposta: 'chute errado' }); await esperar(B.s, 'resposta_errada');
B.s.emit('votar_recado', { id: meuRec.id, voto: 1 });
vr = await esperar(B.s, 'voto_resultado');
ok(vr.ok && vr.ajudou === 1, 'Gil marcou que o recado ajudou');
B.s.emit('votar_recado', { id: meuRec.id, voto: -1 });
vr = await esperar(B.s, 'voto_resultado');
ok(vr.erro === 'ja_votou', 'um voto por pessoa');
await sleep(800);
const ev = await q(`SELECT contexto->>'frase' frase, alvo_id FROM evento WHERE tipo_evento='RECADO_AJUDOU' AND ator_id=$1`, [A.id]);
ok(ev.length === 1 && ev[0].frase === 'pense no que fica embaixo da terra' && Number(ev[0].alvo_id) === B.id,
   'o voto vira fato no destino de QUEM ESCREVEU, com as palavras do recado');

// passagem livre não conta como "resolveu" para recado
C.s = conectar(C);
const sc = await salaComJogo(C, []);
await esperar(C.s, 'hall');
C.s.emit('prosseguir'); await esperar(C.s, 'meu_enigma');
await q(`INSERT INTO jogador_efeito (jogador_id, efeito_codigo, cargas) VALUES ($1,'PASSAGEM_LIVRE',1)
         ON CONFLICT (jogador_id, efeito_codigo) DO UPDATE SET cargas = 1`, [C.id]);
C.s.emit('usar_passagem');
await esperar(C.s, 'hall', { filtro: d => d.porta === 2 });
await sleep(300);
ok(!viu(C.s, 'pode_recado'), 'passagem livre não convida a deixar recado');
C.s.emit('deixar_recado', { ordem: 1, texto: 'uma pista qualquer' });
rr = await esperar(C.s, 'recado_resultado');
ok(rr.erro === 'nao_resolveu', 'quem atravessou pela passagem não pode deixar recado');

// recado que engana demais some (3 "enganou" > "ajudou")
const rid = Number((await q(`INSERT INTO recado (enigma_id, apelido, texto) VALUES ($1,'(teste)','vá pela esquerda') RETURNING id`, [en1]))[0].id);
const votantes = [B, C];
const D = await conta('Ivo'); D.s = conectar(D);
const sd = await salaComJogo(D, []); await esperar(D.s, 'hall');
D.s.emit('prosseguir'); await esperar(D.s, 'meu_enigma');
D.s.emit('responder', { resposta: 'errado' }); await esperar(D.s, 'resposta_errada');
votantes.push(D);
for (const V of votantes) {
    V.s.emit('votar_recado', { id: rid, voto: -1 });
    await esperar(V.s, 'voto_resultado', { filtro: d => d.id === rid });
}
const oc = (await q(`SELECT oculto, enganou FROM recado WHERE id=$1`, [rid]))[0];
ok(oc.oculto === true && oc.enganou === 3, 'recado com 3 "enganou" fica oculto');
D.s.emit('pedir_recados', { ordem: 1 });
const l2 = await esperar(D.s, 'recados');
ok(!l2.recados.some(x => x.id === rid), 'recado oculto não aparece mais');

// desafio do dia
const hdr = c => ({ cookie: c.cookie, 'Content-Type': 'application/json' });
const d0 = await (await fetch(BASE + '/desafio', { headers: hdr(A) })).json();
ok(d0.pergunta && d0.tentativas === 0 && d0.maxTentativas === 5, 'GET /desafio devolve o enigma do dia');
const d1 = await (await fetch(BASE + '/desafio', { headers: hdr(B) })).json();
ok(d1.pergunta === d0.pergunta, 'o desafio é o mesmo para todos hoje');
const correta = (await q(`SELECT e.resposta FROM desafio_dia d JOIN enigma e ON e.id=d.enigma_id WHERE d.dia=current_date`))[0].resposta;
let x = await (await fetch(BASE + '/desafio/responder', { method: 'POST', headers: hdr(A), body: JSON.stringify({ resposta: 'nada a ver' }) })).json();
ok(x.correta === false && x.tentativas === 1, 'resposta errada conta tentativa');
x = await (await fetch(BASE + '/desafio/responder', { method: 'POST', headers: hdr(A), body: JSON.stringify({ resposta: correta }) })).json();
ok(x.correta === true && x.desafio.acertou && x.desafio.ranking[0]?.apelido === 'Fabi', 'acertou e entrou na lista do dia');
const gd = await q(`SELECT qtd FROM ganho WHERE jogador_id=$1 AND sessao_id IS NULL AND destino IS NULL`, [A.id]);
ok(gd.length === 1 && gd[0].qtd === 1, 'acertar o desafio deixa 1 chave na mão');
x = await (await fetch(BASE + '/desafio/responder', { method: 'POST', headers: hdr(A), body: JSON.stringify({ resposta: correta }) })).json();
ok(x.erro === 'esgotou', 'depois de acertar, não responde de novo (não farma chave)');
for (let i = 0; i < 5; i++) await fetch(BASE + '/desafio/responder', { method: 'POST', headers: hdr(B), body: JSON.stringify({ resposta: 'x' + i }) });
x = await (await fetch(BASE + '/desafio/responder', { method: 'POST', headers: hdr(B), body: JSON.stringify({ resposta: correta }) })).json();
ok(x.erro === 'esgotou', '5 tentativas erradas esgotam o dia');
const anon = await fetch(BASE + '/desafio');
ok(anon.status === 401, 'sem conta, o desafio pede login');

for (const P of [A, B, C, D]) P.s.disconnect();
const f = resumo('passo 5');
await pool.end();
process.exit(f ? 1 : 0);
