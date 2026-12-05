// Ponto de entrada do servidor.
// Passo 1: Express serve public/.        Passo 2: pool pg + GET /catalogo.
// Passo 4: Socket.IO (presença).         Passo 5: chat por sala.
// Passo 6: persistência.                 Entrega B: salas por código + link.

import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { pool, ping } from './db.js';
import * as sala from './sala.js';
import * as persistencia from './persistencia.js';
import * as jogo from './jogo.js';
import * as mundo from './mundo.js';
import * as destino from './destino.js';
import * as outbox from './outbox.js';
import * as praca from './praca.js';
import * as comunidade from './comunidade.js';
import * as revez from './revezamento.js';
import * as temporada from './temporada.js';
import { montarAuth, sessionMiddleware } from './auth.js';
import { montarAdmin } from './admin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: false }));   // forms do /admin
app.use(express.static(PUBLIC_DIR));
montarAuth(app);    // sessão + /eu /cadastro /login /sair /auth/google
montarAdmin(app, {
    aoPular: (sessaoId, codigo) => avisarPulo(sessaoId, codigo),
    aoCatastrofe: async (sessaoId, ordem, tipo) => {
        if (tipo === 'doenca_sala') {
            const codigo = codigoDe(sessaoId);
            return codigo ? passoDoencaSala(codigo, sessaoId, { forcar: true }) : false;
        }
        return mundo.provocarCatastrofe(sessaoId, ordem, tipo);
    },
});   // /admin — manutenção + ferramentas de teste

app.get('/health', async (_req, res) => {
    let db = 'ok';
    try { await ping(); } catch { db = 'sem conexão'; }
    res.json({ ok: true, servico: 'jogodavida', db, ts: new Date().toISOString() });
});

app.get('/catalogo', async (_req, res, next) => {
    try {
        const [avatares, eras] = await Promise.all([
            pool.query(`SELECT codigo, nome, arquivo FROM avatar WHERE ativo = 'S' ORDER BY codigo`),
            pool.query(`SELECT codigo, nome, descricao FROM era WHERE disponivel = 'S' ORDER BY codigo`),
        ]);
        res.json({ avatares: avatares.rows, eras: eras.rows });
    } catch (err) {
        next(err);
    }
});

// A Praça é pública: a tela de escolha de sala mostra a obra e quem ajudou.
app.get('/praca', async (_req, res, next) => {
    try { res.json(await praca.estadoPraca()); } catch (err) { next(err); }
});

// Desafio do dia: só para contas (o resultado fica na conta).
app.get('/desafio', async (req, res, next) => {
    if (!req.session?.jogadorId) return res.status(401).json({ erro: 'conta' });
    try { res.json(await comunidade.desafio(req.session.jogadorId)); } catch (err) { next(err); }
});
app.post('/desafio/responder', async (req, res, next) => {
    if (!req.session?.jogadorId) return res.status(401).json({ erro: 'conta' });
    try {
        const r = await comunidade.responderDesafio(req.session.jogadorId, req.body?.resposta);
        res.json({ ...r, desafio: await comunidade.desafio(req.session.jogadorId) });
    } catch (err) { next(err); }
});

app.get('/salas-recentes', async (_req, res, next) => {
    try {
        const salas = await persistencia.salasRecentes(10);
        res.json({ salas });
    } catch (err) {
        next(err);
    }
});

// O link de uma sala é servido pelo mesmo index.html; o cliente lê o código
// da URL e já entra pedindo nome + figura.
app.get('/sala/:codigo', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use((err, _req, res, _next) => {
    console.error('[http] erro não tratado:', err);
    res.status(500).json({ erro: 'interno' });
});

// ── Socket.IO ────────────────────────────────────────────────────────
const httpServer = http.createServer(app);
const io = new Server(httpServer);

// O socket enxerga a mesma sessão HTTP -> sabe se há conta logada.
io.engine.use(sessionMiddleware);

// Código de sala: 5 caracteres, sem 0/O/1/I/L para não confundir na fala.
const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function gerarCodigo() {
    let c = '';
    do {
        c = Array.from({ length: 5 }, () => ALFABETO[Math.floor(Math.random() * ALFABETO.length)]).join('');
    } while (sala.existe(c));
    return c;
}

// Quem é este socket: conta logada (via sessão) ou anônimo efêmero.
// O anônimo ganha um identificador 'anon:'<uuid> UMA vez por socket, para o
// retry ser idempotente e o disconnect saber o que apagar.
function identidade(socket, dados) {
    const avatar_codigo = String(dados?.avatar_codigo || '').slice(0, 30);
    if (!avatar_codigo) return null;

    const sess = socket.request?.session;
    if (sess?.jogadorId) {
        return {
            identificador: sess.identificador,
            apelido: sess.apelido,
            avatar_codigo,
            anonimo: false,
        };
    }
    const nome = String(dados?.nome || '').trim().slice(0, 64);
    if (!nome) return null;
    if (!socket.data.anonIdent) socket.data.anonIdent = 'anon:' + randomUUID();
    return {
        identificador: socket.data.anonIdent,
        apelido: nome,
        avatar_codigo,
        anonimo: true,
    };
}

async function avatarOk(codigo) {
    try {
        return (await persistencia.avataresValidos()).has(codigo);
    } catch (err) {
        console.warn('[persistencia] catálogo indisponível:', err.message);
        return false;
    }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Grava a entrada e FICA TENTANDO até conseguir (docs: "não pode ter falhas").
// A sala já respondeu ao vivo; isto só destrava o "Iniciar jogo".
async function gravarEntradaComRetry(socket, codigo, ident, criando, modo) {
    const espera = [1000, 2000, 4000, 8000];
    for (let i = 0; socket.connected; i++) {
        try {
            const r = await persistencia.registrarEntradaEmSala({ ...ident, salaCodigo: codigo, criando, modo });
            if (r.erro) { console.warn(`[persistencia] ${codigo}: ${r.erro}`); return; }
            sala.anotarGravacao(socket.id, { presencaId: r.presencaId, jogadorId: r.jogadorId, anonimo: r.anonimo });
            sala.anotarSala(codigo, { sessaoId: r.sessaoId, souCriador: r.souCriador, socketId: socket.id });
            sala.marcarEstado(codigo, r.estado);
            socket.emit('presenca_confirmada', { codigo, modo: r.modo, souCriador: r.souCriador, anonimo: r.anonimo });
            if (!r.anonimo) enviarEstadoDestino(socket, r.jogadorId);
            enviarPraca(socket, r.jogadorId);
            // entrou numa sala que já começou -> volta ao lugar onde estava (porta ou hall)
            if (r.estado === 'em_jogo') {
                await retomarLugar(socket, r.sessaoId, r.jogadorId);
                transmitirNiveis(codigo, r.sessaoId);
            }
            return;
        } catch (err) {
            console.warn(`[persistencia] ${codigo}: entrada não gravada (tentativa ${i + 1}), repetindo:`, err.message);
            await sleep(espera[Math.min(i, espera.length - 1)]);
        }
    }
}

// Coloca o socket na sala (estado vivo + broadcast) e grava atrás.
function ingressar(socket, codigo, ident, { criando, souCriador, estado, modo }) {
    const jogador = { nome: ident.apelido, avatar_codigo: ident.avatar_codigo };
    socket.join(codigo);
    sala.entrar(codigo, socket.id, jogador, estado);
    socket.emit('sala_pronta', {
        codigo,
        souCriador,
        estado,
        anonimo: ident.anonimo,
        voce: { socketId: socket.id, ...jogador },
        lista: sala.presentes(codigo),
    });
    io.to(codigo).emit('presentes', { codigo, lista: sala.presentes(codigo) });
    console.log(`[io] ${jogador.nome} ${criando ? 'criou' : 'entrou em'} ${codigo} (${sala.presentes(codigo).length})`);

    gravarEntradaComRetry(socket, codigo, ident, criando, modo);
}

// Pedidos de ajuda abertos: `${sessaoId}:${jogadorId do pedinte}` -> { socketId, porta }.
// Some quando o pedinte avança de porta, resolve, ou sai.
const pedidos = new Map();
const chavePedido = (sessaoId, jogadorId) => `${sessaoId}:${jogadorId}`;

function limparPedido(codigo, sessaoId, jogadorId, socketIdPedinte) {
    if (pedidos.delete(chavePedido(sessaoId, jogadorId))) {
        io.to(codigo).emit('ajuda_resolvida', { socketId: socketIdPedinte });
    }
}

// Pedidos de doação de energia abertos: mesma chave. Não fecham na 1ª doação
// (vários podem doar); somem quando o pedinte avança de porta, ou sai.
const doacoesPedidas = new Map();

// Foco numa fase: qual enigma do trecho cada jogador está com aberto agora.
// `${sessaoId}:${jogadorId}` -> rótulo curto ('enigma 2 da fase'). Some ao
// voltar ao tabuleiro, ao resolver, ao avançar da fase ou ao sair.
const focosFase = new Map();

// Quem está agora no hall (mesma chave). Entra ao receber 'hall'; sai ao prosseguir.
const noHall = new Set();

function limparDoacao(codigo, sessaoId, jogadorId, socketIdPedinte) {
    if (doacoesPedidas.delete(chavePedido(sessaoId, jogadorId))) {
        io.to(codigo).emit('doacao_resolvida', { socketId: socketIdPedinte });
    }
}

// Entrou (ou voltou) numa sala em jogo: o tempo fora não gasta energia, e ele
// cai onde estava — dentro da porta que tinha aberta, ou no hall/lista.
async function retomarLugar(socket, sessaoId, jogadorId) {
    try {
        await jogo.retomarEnergia(sessaoId, jogadorId);
        const st = await jogo.estado(sessaoId, jogadorId);
        if (st?.noEnigma && !st.terminou && !st.esgotado) {
            noHall.delete(chavePedido(sessaoId, jogadorId));
            return socket.emit('meu_enigma', st);
        }
    } catch (err) { console.warn('[jogo] retomarLugar:', err.message); }
    await entregarHall(socket, sessaoId, jogadorId);
}

// Garante a partida e coloca o jogador no HALL da porta atual (ele decide
// quando "prosseguir" para o enigma). No modo livre o "hall" é a LISTA de
// portas: ele escolhe qual abrir (evento 'escolher_porta').
async function entregarHall(socket, sessaoId, jogadorId) {
    try {
        const st = await jogo.garantirPartida(sessaoId, jogadorId);
        if (st.terminou) return socket.emit('jogo_terminado', { porta: st.total, energia: st.energia });
        noHall.add(chavePedido(sessaoId, jogadorId));
        jogo.marcarLocal(sessaoId, jogadorId, false).catch(() => {});
        if (st.modo === 'livre') return socket.emit('lista_livre', await jogo.listaLivre(sessaoId, jogadorId));
        socket.emit('hall', { porta: st.porta, total: st.total });
    } catch (err) {
        console.warn('[jogo] entregarHall:', err.message);
    }
}

// Game over da sala: ninguém vivo e nem todos concluíram. Encerra a sessão.
async function checarEEncerrar(codigo, sessaoId) {
    try {
        if (!(await jogo.checarDerrota(sessaoId))) return false;
        sala.marcarEstado(codigo, 'encerrada');
        await persistencia.encerrarSessao(sessaoId);
        io.to(codigo).emit('sala_derrota');
        return true;
    } catch (err) {
        console.warn('[jogo] checarDerrota:', err.message);
        return false;
    }
}

// Envia a todos da sala o nível (porta) de cada jogador presente.
async function transmitirNiveis(codigo, sessaoId) {
    try {
        const rows = await jogo.niveis(sessaoId);
        const porJid = new Map(rows.map(r => [String(r.jogador_id), r]));
        const lista = [...(io.sockets.adapter.rooms.get(codigo) || [])].map(sid => {
            const mb = sala.buscar(sid);
            if (!mb?.jogadorId) return null;
            const n = porJid.get(String(mb.jogadorId));
            const concluiu = !!n?.fim && Number(n.porta) > Number(n.total);
            return {
                socketId: sid, nome: mb.nome,
                porta: n?.porta ?? null,
                terminou: concluiu,                          // concluiu a sala de verdade
                travado: !!n?.fim && !concluiu,              // dt_fim por esgotamento (sem energia)
                naFase: !!n?.na_fase,
                noHall: noHall.has(chavePedido(sessaoId, mb.jogadorId)),
                foco: focosFase.get(chavePedido(sessaoId, mb.jogadorId)) || null,
                trancado: trancas.has(chavePedido(sessaoId, mb.jogadorId)),
                doente: doentes.has(chavePedido(sessaoId, mb.jogadorId)),
            };
        }).filter(Boolean);
        io.to(codigo).emit('niveis', { lista });
    } catch (err) {
        console.warn('[jogo] transmitirNiveis:', err.message);
    }
}

// Depois de uma resposta de porta solo (inclui o fim do mundo): avança ou
// pune, e avisa. `sock` pode ser null (jogador desconectado quando o tempo
// do mundo acabou) — o banco anda igual, e ele vê o resultado ao voltar.
async function aposRespostaSolo(codigo, sessaoId, jogadorId, nome, sock, r) {
    if (r.ganho && sock) enviarPraca(sock, jogadorId);
    // resolveu uma porta comum: pode deixar um recado nela para quem vier depois
    if (r.resolvida && sock && r.resolvida.tipo !== 'mundo') sock.emit('pode_recado', { ordem: r.resolvida.ordem });
    if (r.correta && r.livre) {
        // modo livre: resolveu a porta escolhida -> volta para a lista (ou concluiu tudo)
        limparPedido(codigo, sessaoId, jogadorId, sock?.id);
        io.to(codigo).emit('porta_resolvida_livre', { jogador: nome, socketId: sock?.id, porta: r.porta });
        if (r.terminou) {
            await jogo.finalizarPartida(sessaoId, jogadorId);
            sock?.emit('jogo_terminado', { porta: r.total, energia: r.energia });
        } else if (sock) {
            await entregarHall(sock, sessaoId, jogadorId);
        }
        transmitirNiveis(codigo, sessaoId);
    } else if (r.correta) {
        limparPedido(codigo, sessaoId, jogadorId, sock?.id);    // avançou -> pedido some
        limparDoacao(codigo, sessaoId, jogadorId, sock?.id);
        io.to(codigo).emit('porta_alcancada', { jogador: nome, socketId: sock?.id, porta: r.porta });
        if (r.terminou) {
            await jogo.finalizarPartida(sessaoId, jogadorId);   // grava a energia pessoal
            sock?.emit('jogo_terminado', { porta: r.porta - 1, energia: r.energia });
        } else {
            noHall.add(chavePedido(sessaoId, jogadorId));
            jogo.marcarLocal(sessaoId, jogadorId, false).catch(() => {});
            sock?.emit('hall', { porta: r.porta });   // hall antes da próxima porta
        }
        transmitirNiveis(codigo, sessaoId);
    } else {
        sock?.emit('resposta_errada', { energia: r.energia });
        if (r.energia != null && r.energia <= 0) {
            sock?.emit('sem_energia');
            await jogo.finalizarPartida(sessaoId, jogadorId);
            await checarEEncerrar(codigo, sessaoId);
        }
    }
}

// Admin de teste pulou a sala para outra porta: quem estava num mundo sai dele
// (sem contar como fim) e todo mundo vai para o hall da porta nova.
async function avisarPulo(sessaoId, codigo) {
    for (const sid of io.sockets.adapter.rooms.get(codigo) || []) {
        const sock = io.sockets.sockets.get(sid);
        const jid = sala.buscar(sid)?.jogadorId;
        if (!sock || !jid) continue;
        mundo.remover(sessaoId, jid);
        if (sock.data.mundo) { sock.leave(mundo.salaSocket(sessaoId, sock.data.mundo.ordem)); sock.data.mundo = null; }
        limparPedido(codigo, sessaoId, jid, sid);
        limparDoacao(codigo, sessaoId, jid, sid);
        focosFase.delete(chavePedido(sessaoId, jid));
        await entregarHall(sock, sessaoId, jid);
    }
    transmitirNiveis(codigo, sessaoId);
}

// ── Mundo: o loop de server/mundo.js avisa por estes callbacks ─────
const codigoDaSessao = new Map();   // sessaoId -> código da sala (preenchido no mundo_entrar)

// Ato do mundo -> banco. O evento vai pelo destino.registrar (uid já fixo,
// retry, anônimo fora do ledger); a marca de caráter, com retry próprio.
function gravarAto(sessaoId, ato) {
    if (ato.tipoEvento) destino.registrar(sessaoId, ato);
    if (ato.carater) marcarCaraterComRetry(sessaoId, ato);
}

async function marcarCaraterComRetry(sessaoId, ato) {
    const espera = [1000, 2000, 4000, 8000, 15000];
    for (let i = 0; i < 8; i++) {
        try {
            await jogo.marcarCarater(sessaoId, ato.ator, ato.carater.tipo, ato.carater.descricao, ato.porta);
            return;
        } catch (err) {
            console.warn(`[mundo] caráter (${ato.tipoEvento}) não gravado (tentativa ${i + 1}):`, err.message);
            await sleep(espera[Math.min(i, espera.length - 1)]);
        }
    }
}

// ── Revezamento ─────────────────────────────────────────────────────
function codigoDe(sessaoId) {
    return sala.comSessao().find(x => Number(x.sessaoId) === Number(sessaoId))?.codigo || null;
}

async function difundirRevez(codigo, sessaoId, ordem) {
    try {
        const e = await revez.estado(sessaoId, ordem);
        if (e && codigo) io.to(codigo).emit('revez_estado', e);
    } catch (err) { console.warn('[revez] difundir:', err.message); }
}

// A equipe bateu a meta: todo mundo da sala parado nesta porta passa junto.
// Quem chegar depois passa ao entrar (prosseguir/escolher_porta).
async function concluirRevez(codigo, sessaoId, ordem) {
    for (const sid of io.sockets.adapter.rooms.get(codigo) || []) {
        const sock = io.sockets.sockets.get(sid);
        const mb = sala.buscar(sid);
        if (!sock || !mb?.jogadorId) continue;
        try {
            enviarPraca(sock, mb.jogadorId);    // quem correu tem o recurso na mão
            const st = await jogo.estado(sessaoId, mb.jogadorId);
            if (st?.tipo !== 'revezamento' || st.porta !== ordem || st.terminou) continue;
            await passarPelaEquipe(codigo, sessaoId, mb.jogadorId, mb.nome, sock);
        } catch (err) { console.warn('[revez] concluir:', err.message); }
    }
}

async function passarPelaEquipe(codigo, sessaoId, jogadorId, nome, sock) {
    const r = await jogo.responder(sessaoId, jogadorId, '[equipe]', null, { equipe: true });
    if (r.erro) return console.warn('[revez] passar:', r.erro);
    await aposRespostaSolo(codigo, sessaoId, jogadorId, nome, sock, r);
}

revez.configurar({
    aoExpirar: (sessaoId, ordem, b) => {
        const codigo = codigoDe(sessaoId);
        if (codigo) io.to(codigo).emit('feed', { texto: `${b.nome} demorou demais com o bastão — ele está livre de novo` });
        difundirRevez(codigo, sessaoId, ordem);
    },
});

// ── Doença nas salas (catástrofe de um) ─────────────────────────────
// De tempos em tempos (parâmetros), um dado decide se alguém adoece. Só com
// pelo menos 2 jogadores vivos na sala: a doença existe para que OUTRO
// precise parar e cuidar. Doente perde energia mais rápido; uma doação de
// energia de outra pessoa cura. Alvo: parte acaso, parte destino (menor
// saldo) — o dado e o modo vão no evento SOFREU_CATASTROFE.
// ESTADO VIVO: quem está doente e até quando. Reiniciou o processo, sarou.
const doentes = new Map();      // `${sessaoId}:${jogadorId}` -> { ate }
const proxDoenca = new Map();   // sessaoId -> quando rola o próximo dado

async function passoDoencaSala(codigo, sessaoId, { forcar = false } = {}) {
    const agora = Date.now();
    for (const [k, d] of doentes) {
        if (!k.startsWith(sessaoId + ':') || agora < d.ate) continue;
        doentes.delete(k);
        for (const s of socketsDe(codigo, Number(k.split(':')[1]))) s.emit('melhorou');
        transmitirNiveis(codigo, sessaoId);
    }
    const seg = await jogo.paramSala('sala_doenca_seg', sessaoId, 300);
    if (!forcar) {
        if (!seg) return false;
        if (!proxDoenca.has(sessaoId)) { proxDoenca.set(sessaoId, agora + seg * 1000); return false; }
        if (agora < proxDoenca.get(sessaoId)) return false;
        proxDoenca.set(sessaoId, agora + seg * 1000);
    }
    const prob = await jogo.paramSala('sala_doenca_prob', sessaoId, 0.5);
    const rollVem = Math.random();
    if (!forcar && rollVem >= prob) return false;
    const rows = await jogo.niveis(sessaoId);
    const vivos = new Set(rows.filter(r => !r.fim).map(r => Number(r.jogador_id)));
    const cand = [...(io.sockets.adapter.rooms.get(codigo) || [])].map(sid => {
        const mb = sala.buscar(sid); const sock = io.sockets.sockets.get(sid);
        return mb?.jogadorId && sock ? { jid: Number(mb.jogadorId), nome: mb.nome, sock, anonimo: mb.anonimo } : null;
    }).filter(x => x && vivos.has(x.jid) && !x.sock.data.mundo && !doentes.has(chavePedido(sessaoId, x.jid)));
    if (cand.length < 2) return false;

    const pesoDestino = await jogo.paramSala('catastrofe_peso_destino', sessaoId, 0.5);
    const rollModo = Math.random();
    const modo = rollModo < pesoDestino ? 'destino' : 'acaso';
    let alvo;
    if (modo === 'destino') {
        const sd = await temporada.saldos(cand.filter(x => !x.anonimo).map(x => x.jid));
        const ordenados = [...cand].sort(() => Math.random() - 0.5).sort((a, b) => (sd.get(a.jid) || 0) - (sd.get(b.jid) || 0));
        alvo = ordenados[0];
    } else {
        alvo = cand[Math.floor(Math.random() * cand.length)];
    }
    const dur = await jogo.paramSala('sala_doenca_duracao_seg', sessaoId, 180);
    doentes.set(chavePedido(sessaoId, alvo.jid), { ate: agora + dur * 1000 });
    destino.registrar(sessaoId, { tipoEvento: 'SOFREU_CATASTROFE', ator: alvo.jid, semFrase: true,
        contexto: { tipo: 'doenca_sala', modo, roll_vem: +rollVem.toFixed(4), roll_modo: +rollModo.toFixed(4) } });
    alvo.sock.emit('adoeceu', { seg: dur });
    io.to(codigo).emit('feed', { texto: `🤒 ${alvo.nome} adoeceu — a energia está indo embora mais rápido. Uma doação de energia cura.` });
    transmitirNiveis(codigo, sessaoId);
    return true;
}

setInterval(async () => {
    for (const { codigo, sessaoId } of sala.emJogo()) {
        try { await passoDoencaSala(codigo, sessaoId); }
        catch (err) { console.warn('[doenca] passo:', err.message); }
    }
}, 5000).unref();

// ── Praça: ganhos na mão, recursos guardados, loja, obra ────────────
async function enviarPraca(socket, jogadorId) {
    if (!socket || !jogadorId) return;
    try {
        const [estadoPraca, recursos, ganhos, itens] = await Promise.all([
            praca.estadoPraca(), praca.recursosDe(jogadorId), praca.ganhosPendentes(jogadorId), praca.loja()]);
        socket.emit('praca', { praca: estadoPraca, recursos, ganhos, loja: itens });
    } catch (err) { console.warn('[praca] estado:', err.message); }
}

// A obra é de todos: qualquer contribuição atualiza a Praça de todo mundo conectado.
async function difundirPraca() {
    try { io.emit('praca_publica', await praca.estadoPraca()); }
    catch (err) { console.warn('[praca] difundir:', err.message); }
}

// ── Destino: estado (aura + cargas) e porta trancada ────────────────
async function enviarEstadoDestino(socket, jogadorId) {
    if (!socket || !jogadorId) return;
    try { socket.emit('destino_estado', await destino.estadoDe(jogadorId)); }
    catch (err) { console.warn('[destino] estado:', err.message); }
}

// Sockets de um jogador dentro de uma sala (normalmente um só).
function socketsDe(codigo, jogadorId) {
    return [...(io.sockets.adapter.rooms.get(codigo) || [])]
        .filter(sid => Number(sala.buscar(sid)?.jogadorId) === Number(jogadorId))
        .map(sid => io.sockets.sockets.get(sid)).filter(Boolean);
}

// PORTA_EM_DUPLA: com a carga, a próxima porta comum não abre sozinha.
// Outro jogador "segura a porta" (paga um pouco de energia), ou — sem
// ninguém disponível, ou depois de esperar — o próprio força (paga caro).
// ESTADO VIVO: quem está trancado e desde quando. Se o processo reiniciar,
// a carga continua no banco e a tranca volta no próximo clique na porta.
const trancas = new Map();      // `${sessaoId}:${jogadorId}` -> { porta, desde }
const liberadas = new Set();    // `${sessaoId}:${jogadorId}:${porta}` já destrancadas

async function podeForcar(codigo, sessaoId, jogadorId) {
    const t = trancas.get(chavePedido(sessaoId, jogadorId));
    if (!t) return { pode: false, esperaSeg: 0 };
    const espera = await jogo.paramSala('porta_espera_forcar_seg', sessaoId, 60);
    const passou = (Date.now() - t.desde) / 1000;
    const rows = await jogo.niveis(sessaoId);
    const vivos = new Set(rows.filter(r => !r.fim).map(r => Number(r.jogador_id)));
    const outros = [...(io.sockets.adapter.rooms.get(codigo) || [])]
        .map(sid => Number(sala.buscar(sid)?.jogadorId))
        .filter(j => j && j !== Number(jogadorId) && vivos.has(j));
    const pode = outros.length === 0 || passou >= espera;
    return { pode, esperaSeg: pode ? 0 : Math.ceil(espera - passou) };
}

// Confere a tranca antes de entrar numa porta. Devolve true se barrou.
async function barradoPelaTranca(socket, c, st) {
    if (!st || st.terminou || st.esgotado || !jogo.PORTA_COMUM.has(st.tipo)) return false;
    const k = chavePedido(c.sessaoId, c.eu.jogadorId);
    if (liberadas.has(`${k}:${st.porta}`)) return false;
    if (!(await destino.temCarga(c.eu.jogadorId, 'PORTA_EM_DUPLA'))) return false;
    const t = trancas.get(k);
    if (!t || t.porta !== st.porta) trancas.set(k, { porta: st.porta, desde: Date.now() });
    const f = await podeForcar(c.codigo, c.sessaoId, c.eu.jogadorId);
    const [custoForcar, custoSegurar] = await Promise.all([
        jogo.paramSala('custo_forcar_porta', c.sessaoId, 15), jogo.paramSala('custo_segurar_porta', c.sessaoId, 3)]);
    socket.emit('porta_trancada', { porta: st.porta, podeForcar: f.pode, esperaSeg: f.esperaSeg, custoForcar });
    io.to(c.codigo).emit('tranca', { socketId: socket.id, nome: c.eu.nome, trancado: true, custoSegurar });
    transmitirNiveis(c.codigo, c.sessaoId);
    return true;
}

function soltarTranca(codigo, sessaoId, jogadorId, socketId, porta) {
    const k = chavePedido(sessaoId, jogadorId);
    trancas.delete(k);
    if (porta != null) liberadas.add(`${k}:${porta}`);
    io.to(codigo).emit('tranca', { socketId, trancado: false });
}

// Entra na porta atual (já conferida): sai do hall, abre o enigma.
async function abrirPorta(socket, c, st) {
    noHall.delete(chavePedido(c.sessaoId, c.eu.jogadorId));
    jogo.marcarLocal(c.sessaoId, c.eu.jogadorId, true).catch(() => {});
    socket.emit('meu_enigma', st);
    transmitirNiveis(c.codigo, c.sessaoId);
}

// Legado: o mundo só é criado uma vez por (sala, porta); se dois entram ao
// mesmo tempo, os dois esperariam o banco e pegariam o legado duas vezes.
// ESTADO VIVO + Promise: o segundo espera a MESMA promessa do primeiro.
const legadoPendente = new Map();
function legadoUmaVez(sessaoId, ordem, temp, params) {
    const k = `${sessaoId}:${ordem}`;
    if (!legadoPendente.has(k)) {
        const limite = Math.floor((params.metaEquipe || 0) * (params.legadoMaxPct || 0) / 100);
        legadoPendente.set(k, temporada.consumirLegado(temp.id, limite, params.valores, sessaoId, ordem)
            .catch(err => { console.warn('[temporada] legado:', err.message); return null; }));
        setTimeout(() => legadoPendente.delete(k), 60_000).unref();
    }
    return legadoPendente.get(k);
}

mundo.configurar({
    aoLegado: async (sessaoId, l) => {
        try {
            const temp = await temporada.atual();
            await temporada.doarLegado(temp.id, { jogadorId: l.anonimo ? null : l.jogadorId, apelido: l.nome, sessaoId, item: l.item, qtd: l.qtd });
            gravarAto(sessaoId, { tipoEvento: 'DEIXOU_LEGADO', ator: l.jogadorId, valor: l.qtd, porta: l.porta,
                contexto: { item: l.item, qtd: l.qtd, temporada: temp.numero },
                carater: { tipo: 'positivo', descricao: `deixou ${l.qtd} ${l.item} para a próxima equipe` } });
        } catch (err) { console.warn('[temporada] doar legado:', err.message); }
    },
    emitirSala: (sala_, evento, dados) => io.to(sala_).emit(evento, dados),
    emitirPara: (socketId, evento, dados) => { if (socketId) io.to(socketId).emit(evento, dados); },
    aoAto: (sessaoId, ato) => { gravarAto(sessaoId, ato); },
    aoFim: async (sessaoId, ordem, j, res) => {
        const sock = j.socketId ? io.sockets.sockets.get(j.socketId) : null;
        sock?.leave(mundo.salaSocket(sessaoId, ordem));
        if (sock) sock.data.mundo = null;
        sock?.emit('mundo_fim', { pontos: res.pontos, equipeCompleta: res.equipeCompleta, bau: res.bau });
        const codigo = codigoDaSessao.get(sessaoId);
        try {
            const r = await jogo.responder(sessaoId, j.jogadorId, String(res.pontos), null,
                { servidor: true, equipeCompleta: res.equipeCompleta });
            if (r.erro) return console.warn('[mundo] fim:', r.erro);
            if (codigo) await aposRespostaSolo(codigo, sessaoId, j.jogadorId, j.nome, sock, r);
            // saiu pela porta sem passar: volta ao hall de espera (quem passou já foi para o hall)
            if (res.paraHall && !r.correta && sock && (r.energia == null || r.energia > 0)) {
                await entregarHall(sock, sessaoId, j.jogadorId);
                if (codigo) transmitirNiveis(codigo, sessaoId);
            }
        } catch (err) { console.warn('[mundo] fim:', err.message); }
    },
});

io.on('connection', (socket) => {
    console.log(`[io] conectou ${socket.id}`);

    // ── Mundo (porta tipo 'mundo') ──────────────────────────────────
    // Entrar valida no banco que a porta atual é mesmo um mundo; as demais
    // intenções usam o que ficou em socket.data.mundo (sem ir ao banco por tecla).
    socket.on('mundo_entrar', async () => {
        const c = ctxJogo();
        if (!c) return;
        try {
            const params = await jogo.parametrosMundo(c.sessaoId, c.eu.jogadorId);
            if (!params) return;
            codigoDaSessao.set(c.sessaoId, c.codigo);
            const ordem = params.porta;
            // temporada: mesmo mapa para todas as salas; mundo NOVO recebe o legado deixado antes
            const temp = await temporada.atual();
            params.semente = temp.semente;
            params.temporadaId = temp.id;
            if (!mundo.existe(c.sessaoId, ordem)) params.legado = await legadoUmaVez(c.sessaoId, ordem, temp, params);
            const saldo = c.eu.anonimo ? 0 : ((await temporada.saldos([c.eu.jogadorId])).get(Number(c.eu.jogadorId)) || 0);
            // provisão comprada na loja: entra (pela primeira vez neste mundo) com comida
            if (!mundo.jaEsta(c.sessaoId, ordem, c.eu.jogadorId)
                && await destino.gastarCarga(c.eu.jogadorId, 'PROVISAO')) {
                params.provisao = await jogo.paramSala('provisao_comida', c.sessaoId, 3);
                enviarEstadoDestino(socket, c.eu.jogadorId);
            }
            socket.data.mundo = { sessaoId: c.sessaoId, ordem, jogadorId: c.eu.jogadorId };
            socket.join(mundo.salaSocket(c.sessaoId, ordem));
            const pacote = mundo.entrar(c.sessaoId, ordem, params, {
                jogadorId: c.eu.jogadorId, socketId: socket.id, nome: c.eu.nome, anonimo: !!c.eu.anonimo, saldo,
            });
            socket.emit('mundo_mapa', pacote);
        } catch (err) { console.warn('[mundo] entrar:', err.message); }
    });
    const noMundo = fn => (dados) => {
        const w = socket.data.mundo;
        if (w) { try { fn(w, dados || {}); } catch (err) { console.warn('[mundo]', err.message); } }
    };
    socket.on('mundo_input',   noMundo((w, d) => mundo.input(w.sessaoId, w.ordem, w.jogadorId, d.dx, d.dy)));
    socket.on('mundo_minerar', noMundo((w, d) => mundo.minerar(w.sessaoId, w.ordem, w.jogadorId, d.alvo || null, d.item)));
    socket.on('mundo_usar',    noMundo((w, d) => mundo.usar(w.sessaoId, w.ordem, w.jogadorId, d)));
    socket.on('mundo_atacar',  noMundo((w, d) => mundo.atacar(w.sessaoId, w.ordem, w.jogadorId, d.id)));
    socket.on('mundo_comer',   noMundo(w => mundo.comer(w.sessaoId, w.ordem, w.jogadorId)));
    socket.on('mundo_comer_segurar', noMundo((w, d) => mundo.segurarComer(w.sessaoId, w.ordem, w.jogadorId, !!d.ativo)));
    socket.on('mundo_doar',    noMundo((w, d) => mundo.doar(w.sessaoId, w.ordem, w.jogadorId, d.para, d.item, d.modo)));
    socket.on('mundo_bau',     noMundo((w, d) => mundo.bau(w.sessaoId, w.ordem, w.jogadorId, d.operacao, d.item, d.modo)));
    socket.on('mundo_socorro', noMundo(w => mundo.pedirSocorro(w.sessaoId, w.ordem, w.jogadorId)));
    socket.on('mundo_socorro_resposta', noMundo((w, d) => mundo.responderSocorro(w.sessaoId, w.ordem, w.jogadorId, d.id, !!d.aceitar)));
    socket.on('mundo_sair',    noMundo((w, d) => mundo.sair(w.sessaoId, w.ordem, w.jogadorId, !!d?.hall)));
    socket.on('mundo_legar',   noMundo((w, d) => mundo.legar(w.sessaoId, w.ordem, w.jogadorId, d.item, d.modo)));

    socket.on('criar_sala', async (dados) => {
        const ident = identidade(socket, dados);
        if (!ident || !(await avatarOk(ident.avatar_codigo))) return;
        const modo = dados?.modo === 'livre' ? 'livre' : 'desafios';
        ingressar(socket, gerarCodigo(), ident, { criando: true, souCriador: true, estado: 'aguardando', modo });
    });

    // Retomar de onde parou: conta logada volta sozinha para a última sala, no
    // mesmo modo. O servidor decide a sala (o navegador não escolhe nada).
    socket.on('retomar_sala', async () => {
        if (sala.salaDe(socket.id)) return;
        const jid = socket.request?.session?.jogadorId;
        try {
            const info = jid ? await persistencia.salaParaRetomar(jid) : null;
            const ident = info && identidade(socket, { avatar_codigo: info.avatar_codigo });
            if (!info || !ident || !(await avatarOk(ident.avatar_codigo))) return socket.emit('retomar_falhou');
            ingressar(socket, info.codigo, ident, {
                criando: false, souCriador: info.souCriador, estado: sala.metaDe(info.codigo)?.estado ?? info.estado, modo: info.modo,
            });
        } catch (err) {
            console.warn('[io] retomar_sala:', err.message);
            socket.emit('retomar_falhou');
        }
    });

    // Sair de propósito: apaga o ponteiro, para não ser levado de volta a esta sala.
    socket.on('sair_da_sala', async (_dados, ack) => {
        const jid = sala.buscar(socket.id)?.jogadorId;
        try { await persistencia.limparSalaAtual(jid); } catch (err) { console.warn('[io] sair_da_sala:', err.message); }
        if (typeof ack === 'function') ack({ ok: true });
    });

    socket.on('entrar_sala', async (dados) => {
        const ident = identidade(socket, dados);
        if (!ident || !(await avatarOk(ident.avatar_codigo))) return;

        const codigo = String(dados?.codigo || '').trim().toUpperCase().slice(0, 12);
        if (!codigo) return socket.emit('erro_sala', { motivo: 'Digite o código da sala.' });

        // Aceita se a sala está viva na memória; senão confirma no banco.
        let estado = sala.metaDe(codigo)?.estado;
        if (estado === undefined) {
            const info = await persistencia.salaInfo(codigo);
            if (!info) return socket.emit('erro_sala', { motivo: 'Sala não encontrada.' });
            estado = info.estado;
        }
        if (estado === 'encerrada') {
            return socket.emit('erro_sala', { motivo: 'Essa sala já encerrou.' });
        }
        ingressar(socket, codigo, ident, { criando: false, souCriador: false, estado });
    });

    socket.on('iniciar_jogo', async () => {
        const codigo = sala.salaDe(socket.id);
        if (!codigo || !sala.ehCriador(socket.id)) return;          // só o criador
        if (sala.presencaDe(socket.id) == null) return;             // presença ainda não confirmada
        const m = sala.metaDe(codigo);
        if (!m || m.estado === 'em_jogo' || !m.sessaoId) return;

        try {
            await persistencia.iniciarJogo(m.sessaoId);
            await jogo.iniciarSala(m.sessaoId);   // gera a sequência (portas solo + trechos de fase)
        } catch (err) {
            console.warn('[jogo] iniciar falhou:', err.message);
            return socket.emit('erro_sala', { motivo: 'Não consegui iniciar agora. Tente de novo.' });
        }
        sala.marcarEstado(codigo, 'em_jogo');
        io.to(codigo).emit('jogo_iniciado', { codigo });
        console.log(`[io] jogo iniciado em ${codigo}`);

        // cada jogador presente e confirmado vai pro hall da porta 1
        for (const sid of io.sockets.adapter.rooms.get(codigo) || []) {
            const jid = sala.buscar(sid)?.jogadorId;
            if (jid) await entregarHall(io.sockets.sockets.get(sid), m.sessaoId, jid);
        }
        transmitirNiveis(codigo, m.sessaoId);
    });

    // contexto de jogo do socket, ou null
    function ctxJogo() {
        const codigo = sala.salaDe(socket.id);
        const eu = sala.buscar(socket.id);
        const m = sala.metaDe(codigo || '');
        if (!codigo || !eu?.jogadorId || m?.estado !== 'em_jogo') return null;
        return { codigo, eu, sessaoId: m.sessaoId };
    }

    socket.on('responder', async (dados) => {
        const c = ctxJogo();
        if (!c) return;
        const resposta = String(dados?.resposta ?? '').slice(0, 120);
        const ordem = Number.isInteger(Number(dados?.ordem)) ? Number(dados.ordem) : null;
        try {
            // revezamento: a "resposta" é a pontuação da volta de quem está com o bastão
            const st0 = await jogo.estado(c.sessaoId, c.eu.jogadorId);
            if (st0?.tipo === 'revezamento' && !st0.terminou) {
                const v = await revez.entregarVolta(c.sessaoId, st0.porta, c.eu.jogadorId, c.eu.nome, resposta);
                socket.emit('revez_volta', v);
                if (v.erro) return;
                io.to(c.codigo).emit('feed', { texto: `${c.eu.nome} correu: +${v.pontos} (equipe: ${v.total}/${v.meta})` });
                await difundirRevez(c.codigo, c.sessaoId, st0.porta);
                if (v.concluiuAgora) {
                    io.to(c.codigo).emit('feed', { texto: `🏁 a equipe bateu a meta do revezamento!` });
                    await concluirRevez(c.codigo, c.sessaoId, st0.porta);
                }
                return;
            }
            const r = await jogo.responder(c.sessaoId, c.eu.jogadorId, resposta, ordem);
            if (r.erro) return;

            if (r.fase) {
                if (r.correta && r.resolvido) {
                    if (r.ganho) enviarPraca(socket, c.eu.jogadorId);
                    focosFase.delete(chavePedido(c.sessaoId, c.eu.jogadorId));   // resolveu -> some o foco
                    io.to(c.codigo).emit('fase_resolvida', {
                        ordem: r.ordem, por: c.eu.nome, faseCompleta: r.faseCompleta,
                    });
                    socket.emit('energia', { energia: r.energia });
                } else if (r.correta && r.jaResolvido) {
                    socket.emit('meu_enigma', await jogo.estado(c.sessaoId, c.eu.jogadorId));   // resync
                } else if (!r.correta) {
                    socket.emit('resposta_errada', { energia: r.energia, fase: true });
                    if (r.energia != null && r.energia <= 0) {
                        socket.emit('sem_energia');
                        await jogo.finalizarPartida(c.sessaoId, c.eu.jogadorId);
                        await checarEEncerrar(c.codigo, c.sessaoId);
                    }
                }
                transmitirNiveis(c.codigo, c.sessaoId);
                return;
            }

            await aposRespostaSolo(c.codigo, c.sessaoId, c.eu.jogadorId, c.eu.nome, socket, r);
        } catch (err) { console.warn('[jogo] responder:', err.message); }
    });

    // Desistir de um enigma: -custo_desistir % e o jogo revela a resposta
    // (só para quem pediu). O jogador ainda precisa digitar e enviar.
    // Jogo arcade pediu uma ação de energia (tiro, grudar a bola, fruta).
    // Responde por ack: o jogo só age com ok. Limite de ritmo por motivo.
    socket.on('config_jogo', async (dados, ack) => {
        if (typeof ack !== 'function') return;
        const c = ctxJogo();
        if (!c) return ack({});
        try { ack(await jogo.configJogo(c.sessaoId, c.eu.jogadorId, dados?.ordem)); }
        catch (err) { console.warn('[jogo] config_jogo:', err.message); ack({}); }
    });

    // Snapshot do jogo em andamento (peças montadas, desafio aberto...). Opaco
    // para o servidor; volta no `config_jogo` quando a porta é reaberta.
    socket.on('salvar_estado', (dados) => {
        const c = ctxJogo();
        if (!c || c.eu.anonimo) return;
        // guarda só o ÚLTIMO snapshot e grava logo depois (não perde o final, não martela o banco)
        socket.data.estadoPend = { sessaoId: c.sessaoId, jogadorId: c.eu.jogadorId, ordem: dados?.ordem, estado: dados?.estado };
        if (socket.data.estadoTimer) return;
        socket.data.estadoTimer = setTimeout(async () => {
            const p = socket.data.estadoPend;
            socket.data.estadoPend = null; socket.data.estadoTimer = null;
            try { await jogo.salvarEstadoJogo(p.sessaoId, p.jogadorId, p.ordem, p.estado); }
            catch (err) { console.warn('[jogo] salvar_estado:', err.message); }
        }, 300);
    });

    // Modo livre: o jogo aberto (ex.: TIM) concluiu um nível interno -> marca no banco.
    socket.on('nivel_concluido', async (dados, ack) => {
        const responde = typeof ack === 'function' ? ack : () => {};
        const c = ctxJogo();
        if (!c) return responde({ erro: 'fora' });
        try { responde(await jogo.marcarNivel(c.sessaoId, c.eu.jogadorId, dados?.ordem, dados?.nivel)); }
        catch (err) { console.warn('[jogo] nivel_concluido:', err.message); responde({ erro: 'interno' }); }
    });

    const RITMO_MS = { tiro: 200, grudar: 500, fruta: 800, escudo: 1000 };
    socket.on('energia_jogo', async (dados, ack) => {
        const responde = typeof ack === 'function' ? ack : () => {};
        const motivo = String(dados?.motivo || '');
        const c = ctxJogo();
        if (!c || !RITMO_MS[motivo]) return responde({ erro: 'fora' });
        const agora = Date.now();
        socket.data.ultimaAcao = socket.data.ultimaAcao || {};
        if (agora - (socket.data.ultimaAcao[motivo] || 0) < RITMO_MS[motivo]) return responde({ erro: 'rapido' });
        socket.data.ultimaAcao[motivo] = agora;
        try {
            const r = await jogo.energiaJogo(c.sessaoId, c.eu.jogadorId, motivo, dados?.ordem);
            responde(r);
            if (!r.ok) return;
            socket.emit('energia', { energia: r.energia });
            if (r.energia <= 0) {
                socket.emit('sem_energia');
                await jogo.finalizarPartida(c.sessaoId, c.eu.jogadorId);
                await checarEEncerrar(c.codigo, c.sessaoId);
            }
        } catch (err) {
            console.warn('[jogo] energia_jogo:', err.message);
            responde({ erro: 'interno' });
        }
    });

    socket.on('desistir', async (dados) => {
        const c = ctxJogo();
        if (!c) return;
        const ordem = Number.isInteger(Number(dados?.ordem)) ? Number(dados.ordem) : null;
        try {
            // nivel: fase interna aberta no jogo (TIM) — vem a solução montada dela
            const nivel = Number.isInteger(Number(dados?.nivel)) ? Number(dados.nivel) : null;
            const r = await jogo.desistirEnigma(c.sessaoId, c.eu.jogadorId, ordem, nivel);
            if (r.erro) return socket.emit('desistir_negado', { motivo: r.erro });
            socket.emit('energia', { energia: r.energia });
            // ordem = null quando é porta solo; número quando é enigma de fase
            socket.emit('resposta_revelada', { ordem, resposta: r.resposta, custo: r.custo, solucao: r.solucao, nivel: r.nivel });
            io.to(c.codigo).emit('desistiu', { jogador: c.eu.nome });   // feed, sem a resposta
        } catch (err) { console.warn('[jogo] desistir:', err.message); }
    });

    // Foco na fase: o cliente avisa qual enigma do trecho abriu (ou null ao
    // voltar ao tabuleiro). Reflete no quadrante "Jogadores" de todos.
    socket.on('foco_fase', (dados) => {
        const c = ctxJogo();
        if (!c) return;
        const chave = chavePedido(c.sessaoId, c.eu.jogadorId);
        const ordem = Number(dados?.ordem);
        if (Number.isInteger(ordem)) {
            focosFase.set(chave, String(dados?.rotulo || `enigma da ordem ${ordem}`).slice(0, 40));
        } else {
            focosFase.delete(chave);
        }
        transmitirNiveis(c.codigo, c.sessaoId);
    });

    // Volta ao hall sem perder nada: o progresso fica no banco, "prosseguir" retoma.
    socket.on('voltar_hall', async () => {
        const c = ctxJogo();
        if (!c || socket.data.mundo) return;
        focosFase.delete(chavePedido(c.sessaoId, c.eu.jogadorId));
        for (const ordem of revez.soltarTudo(c.sessaoId, c.eu.jogadorId)) difundirRevez(c.codigo, c.sessaoId, ordem);
        await entregarHall(socket, c.sessaoId, c.eu.jogadorId);
        transmitirNiveis(c.codigo, c.sessaoId);
    });

    // Modo livre: abrir uma porta da lista. O banco confere se a sala é livre.
    socket.on('escolher_porta', async (dados) => {
        const c = ctxJogo();
        if (!c || socket.data.mundo) return;
        try {
            const st = await jogo.escolherPorta(c.sessaoId, c.eu.jogadorId, Number(dados?.ordem));
            if (!st || st.erro) return;
            limparPedido(c.codigo, c.sessaoId, c.eu.jogadorId, socket.id);   // pedido era da porta anterior
            if (st.tipo === 'revezamento' && await revez.concluido(c.sessaoId, st.porta)) {
                return passarPelaEquipe(c.codigo, c.sessaoId, c.eu.jogadorId, c.eu.nome, socket);
            }
            if (await barradoPelaTranca(socket, c, st)) return;
            await abrirPorta(socket, c, st);
        } catch (err) { console.warn('[jogo] escolher_porta:', err.message); }
    });

    socket.on('prosseguir', async () => {
        const c = ctxJogo();
        if (!c) return;
        try {
            const st = await jogo.estado(c.sessaoId, c.eu.jogadorId);
            if (st && st.tipo === 'fase' && st.faseCompleta) {
                focosFase.delete(chavePedido(c.sessaoId, c.eu.jogadorId));   // saiu da fase
                const depois = await jogo.prosseguirFase(c.sessaoId, c.eu.jogadorId);
                if (depois.terminou) {
                    socket.emit('jogo_terminado', { porta: depois.total, energia: depois.energia });
                } else {
                    noHall.add(chavePedido(c.sessaoId, c.eu.jogadorId));
                    jogo.marcarLocal(c.sessaoId, c.eu.jogadorId, false).catch(() => {});
                    socket.emit('hall', { porta: depois.porta, total: depois.total });
                }
                transmitirNiveis(c.codigo, c.sessaoId);
                return;
            }
            if (st?.tipo === 'revezamento' && !st.terminou && await revez.concluido(c.sessaoId, st.porta)) {
                return passarPelaEquipe(c.codigo, c.sessaoId, c.eu.jogadorId, c.eu.nome, socket);
            }
            if (await barradoPelaTranca(socket, c, st)) return;
            await abrirPorta(socket, c, st);
        } catch (err) { console.warn('[jogo] prosseguir:', err.message); }
    });

    // ── Praça: destinar o que está na mão, comprar na loja ──────────
    // Vale em qualquer sala (inclusive antes de o jogo começar).
    function ctxSala() {
        const codigo = sala.salaDe(socket.id);
        const eu = sala.buscar(socket.id);
        const m = sala.metaDe(codigo || '');
        if (!codigo || !eu?.jogadorId || !m?.sessaoId) return null;
        return { codigo, eu, sessaoId: m.sessaoId, emJogo: m.estado === 'em_jogo' };
    }

    socket.on('destinar_ganho', async (dados) => {
        const c = ctxSala();
        if (!c) return;
        try {
            const r = await praca.destinar(c.sessaoId, c.eu.jogadorId, c.eu.nome, Number(dados?.id), dados?.destino === 'obra' ? 'obra' : 'guardar');
            if (r.erro) {
                socket.emit('praca_aviso', { erro: r.erro });
            } else if (r.destino === 'obra') {
                io.to(c.codigo).emit('feed', { texto: `${c.eu.nome} deu ${r.qtd} à obra da Praça` });
                if (r.obraConcluida) {
                    io.emit('obra_concluida', { ...r.obraConcluida, ultimo: c.eu.nome });
                    console.log(`[praca] obra concluída: ${r.obraConcluida.codigo} (último: ${c.eu.nome})`);
                }
                difundirPraca();
            }
            await enviarPraca(socket, c.eu.jogadorId);
        } catch (err) { console.warn('[praca] destinar:', err.message); }
    });

    socket.on('comprar', async (dados) => {
        const c = ctxSala();
        if (!c) return;
        try {
            const r = await praca.comprar(c.eu.jogadorId, String(dados?.codigo || ''));
            if (r.erro) return socket.emit('praca_aviso', { erro: r.erro, falta: r.falta });
            const [tipo, arg] = String(r.efeito).split(':');
            if (tipo === 'CARGA') {
                await destino.darCarga(c.eu.jogadorId, arg);
                enviarEstadoDestino(socket, c.eu.jogadorId);
            } else if (tipo === 'FOLEGO') {
                const e = await jogo.aplicarFolego(c.sessaoId, c.eu.jogadorId, Number(arg) || 0);
                if (e != null) socket.emit('energia', { energia: e });
            }
            destino.registrar(c.sessaoId, { tipoEvento: 'COMPROU', ator: c.eu.jogadorId, semFrase: true,
                contexto: { item: dados?.codigo, custo: r.custo } });
            socket.emit('praca_aviso', { ok: true, texto: `${r.nome}: feito.` });
            await enviarPraca(socket, c.eu.jogadorId);
        } catch (err) { console.warn('[praca] comprar:', err.message); }
    });

    // ── Revezamento: estado e bastão ────────────────────────────────
    socket.on('revez_pedir', async () => {
        const c = ctxJogo();
        if (!c) return;
        try {
            const st = await jogo.estado(c.sessaoId, c.eu.jogadorId);
            if (st?.tipo === 'revezamento') socket.emit('revez_estado', await revez.estado(c.sessaoId, st.porta));
        } catch (err) { console.warn('[revez] pedir:', err.message); }
    });
    socket.on('revez_pegar', async () => {
        const c = ctxJogo();
        if (!c) return;
        try {
            const st = await jogo.estado(c.sessaoId, c.eu.jogadorId);
            if (st?.tipo !== 'revezamento' || st.terminou || st.esgotado) return;
            if (await revez.concluido(c.sessaoId, st.porta)) return;
            if (!revez.reservar(c.sessaoId, st.porta, c.eu.jogadorId, c.eu.nome)) {
                return socket.emit('revez_aviso', { erro: 'ocupado' });
            }
            const pg = await jogo.pagar(c.sessaoId, c.eu.jogadorId, 'revezamento_custo_volta');
            if (pg.erro) {
                revez.soltar(c.sessaoId, st.porta, c.eu.jogadorId);
                return socket.emit('revez_aviso', { erro: pg.erro });
            }
            socket.emit('energia', { energia: pg.energia });
            socket.emit('revez_bastao', { ordem: st.porta });
            io.to(c.codigo).emit('feed', { texto: `${c.eu.nome} pegou o bastão` });
            await difundirRevez(c.codigo, c.sessaoId, st.porta);
        } catch (err) { console.warn('[revez] pegar:', err.message); }
    });

    // ── Recados nas portas ──────────────────────────────────────────
    async function ordemOuAtual(c, dados) {
        const o = Number(dados?.ordem);
        if (Number.isInteger(o) && o > 0) return o;
        return (await jogo.estado(c.sessaoId, c.eu.jogadorId))?.porta ?? null;
    }
    socket.on('pedir_recados', async (dados) => {
        const c = ctxJogo();
        if (!c) return;
        try {
            const ordem = await ordemOuAtual(c, dados);
            if (ordem) socket.emit('recados', await comunidade.recadosDaPorta(c.sessaoId, c.eu.jogadorId, ordem));
        } catch (err) { console.warn('[recado] listar:', err.message); }
    });
    socket.on('deixar_recado', async (dados) => {
        const c = ctxJogo();
        if (!c) return;
        try {
            const ordem = await ordemOuAtual(c, dados);
            const r = await comunidade.deixarRecado(c.sessaoId, c.eu.jogadorId, c.eu.nome, ordem, dados?.texto);
            socket.emit('recado_resultado', { ...r, ordem });
        } catch (err) { console.warn('[recado] deixar:', err.message); }
    });
    socket.on('votar_recado', async (dados) => {
        const c = ctxJogo();
        if (!c) return;
        try {
            const r = await comunidade.votarRecado(c.sessaoId, c.eu.jogadorId, Number(dados?.id), Number(dados?.voto));
            socket.emit('voto_resultado', { id: Number(dados?.id), ...r });
        } catch (err) { console.warn('[recado] votar:', err.message); }
    });

    // ── Efeitos do destino usados pelo jogador ──────────────────────
    socket.on('usar_passagem', async () => {
        const c = ctxJogo();
        if (!c || socket.data.mundo) return;
        try {
            const r = await jogo.usarPassagem(c.sessaoId, c.eu.jogadorId);
            if (r.erro) return socket.emit('efeito_negado', { efeito: 'PASSAGEM_LIVRE', motivo: r.erro });
            enviarEstadoDestino(socket, c.eu.jogadorId);
            io.to(c.codigo).emit('feed', { texto: `${c.eu.nome} atravessou uma porta sem abri-la` });
            await aposRespostaSolo(c.codigo, c.sessaoId, c.eu.jogadorId, c.eu.nome, socket, r);
        } catch (err) { console.warn('[destino] usar_passagem:', err.message); }
    });

    socket.on('ouvir_eco', async (dados) => {
        const c = ctxJogo();
        if (!c) return;
        const ordem = Number.isInteger(Number(dados?.ordem)) ? Number(dados.ordem) : null;
        try {
            const r = await jogo.ouvirEco(c.sessaoId, c.eu.jogadorId, ordem);
            if (r.erro) return socket.emit('efeito_negado', { efeito: 'ECO', motivo: r.erro });
            socket.emit('eco', r);
            enviarEstadoDestino(socket, c.eu.jogadorId);
        } catch (err) { console.warn('[destino] ouvir_eco:', err.message); }
    });

    // Segurar a porta trancada de outro jogador: custa um pouco a quem segura.
    socket.on('segurar_porta', async (dados) => {
        const c = ctxJogo();
        if (!c) return;
        const alvoSocket = io.sockets.sockets.get(String(dados?.paraSocketId || ''));
        const alvo = sala.buscar(alvoSocket?.id || '');
        if (!alvo?.jogadorId || alvo.jogadorId === c.eu.jogadorId) return;
        const t = trancas.get(chavePedido(c.sessaoId, alvo.jogadorId));
        if (!t) return;
        try {
            const r = await jogo.pagar(c.sessaoId, c.eu.jogadorId, 'custo_segurar_porta');
            if (r.erro) return socket.emit('efeito_negado', { efeito: 'SEGURAR', motivo: r.erro });
            await destino.gastarCarga(alvo.jogadorId, 'PORTA_EM_DUPLA');
            soltarTranca(c.codigo, c.sessaoId, alvo.jogadorId, alvoSocket.id, t.porta);
            destino.registrar(c.sessaoId, { tipoEvento: 'SEGUROU_PORTA', ator: c.eu.jogadorId, alvo: alvo.jogadorId,
                valor: r.custo, porta: t.porta });
            jogo.marcarCarater(c.sessaoId, c.eu.jogadorId, 'positivo', `segurou a porta para ${alvo.nome}`, t.porta).catch(() => {});
            socket.emit('energia', { energia: r.energia });
            alvoSocket.emit('porta_liberada', { por: c.eu.nome });
            enviarEstadoDestino(alvoSocket, alvo.jogadorId);
            io.to(c.codigo).emit('feed', { texto: `${c.eu.nome} segurou a porta para ${alvo.nome}` });
            transmitirNiveis(c.codigo, c.sessaoId);
        } catch (err) { console.warn('[destino] segurar_porta:', err.message); }
    });

    // Forçar sozinho a própria porta trancada (sem ninguém, ou depois de esperar).
    socket.on('forcar_porta', async () => {
        const c = ctxJogo();
        if (!c) return;
        const t = trancas.get(chavePedido(c.sessaoId, c.eu.jogadorId));
        if (!t) return;
        try {
            const f = await podeForcar(c.codigo, c.sessaoId, c.eu.jogadorId);
            if (!f.pode) return socket.emit('porta_trancada', { porta: t.porta, podeForcar: false, esperaSeg: f.esperaSeg,
                custoForcar: await jogo.paramSala('custo_forcar_porta', c.sessaoId, 15) });
            const r = await jogo.pagar(c.sessaoId, c.eu.jogadorId, 'custo_forcar_porta');
            if (r.erro) return socket.emit('efeito_negado', { efeito: 'FORCAR', motivo: r.erro });
            await destino.gastarCarga(c.eu.jogadorId, 'PORTA_EM_DUPLA');
            soltarTranca(c.codigo, c.sessaoId, c.eu.jogadorId, socket.id, t.porta);
            destino.registrar(c.sessaoId, { tipoEvento: 'FORCOU_PORTA', ator: c.eu.jogadorId, valor: r.custo, porta: t.porta, semFrase: true });
            socket.emit('energia', { energia: r.energia });
            enviarEstadoDestino(socket, c.eu.jogadorId);
            const st = await jogo.estado(c.sessaoId, c.eu.jogadorId);
            if (st && st.porta === t.porta) await abrirPorta(socket, c, st);
        } catch (err) { console.warn('[destino] forcar_porta:', err.message); }
    });

    socket.on('pedir_ajuda', async () => {
        const c = ctxJogo();
        if (!c) return;
        try {
            const r = await jogo.pedirAjuda(c.sessaoId, c.eu.jogadorId);
            if (r.erro) return;
            pedidos.set(chavePedido(c.sessaoId, c.eu.jogadorId), { socketId: socket.id, porta: r.porta });
            socket.emit('energia', { energia: r.energia });
            io.to(c.codigo).emit('pediu_ajuda', { jogador: c.eu.nome, socketId: socket.id, porta: r.porta });
        } catch (err) { console.warn('[jogo] pedir_ajuda:', err.message); }
    });

    // Pedir doação de energia. Sem custo; só sinaliza. Clicar de novo cancela.
    // Vale na porta, no hall e na fase.
    socket.on('pedir_doacao', async () => {
        const c = ctxJogo();
        if (!c) return;
        const chave = chavePedido(c.sessaoId, c.eu.jogadorId);
        if (doacoesPedidas.has(chave)) {   // toggle: cancela
            limparDoacao(c.codigo, c.sessaoId, c.eu.jogadorId, socket.id);
            return;
        }
        try {
            const st = await jogo.estado(c.sessaoId, c.eu.jogadorId);
            if (!st || st.terminou) return;
            doacoesPedidas.set(chave, { socketId: socket.id, porta: st.porta });
            io.to(c.codigo).emit('pediu_doacao', { jogador: c.eu.nome, socketId: socket.id, porta: st.porta });
        } catch (err) { console.warn('[jogo] pedir_doacao:', err.message); }
    });

    // Doar energia a outro jogador. Qualquer um pode; vários podem.
    socket.on('doar_energia', async (dados) => {
        const c = ctxJogo();
        if (!c) return;
        const alvoSocket = io.sockets.sockets.get(String(dados?.paraSocketId || ''));
        const alvo = sala.buscar(alvoSocket?.id || '');
        if (!alvo?.jogadorId || alvo.jogadorId === c.eu.jogadorId) return;
        try {
            const r = await jogo.doarEnergia(c.sessaoId, c.eu.jogadorId, alvo.jogadorId,
                { cuidar: doentes.has(chavePedido(c.sessaoId, alvo.jogadorId)) });
            if (r.erro) return;
            socket.emit('energia', { energia: r.energiaDe });
            alvoSocket?.emit('energia', { energia: r.energiaPara });
            alvoSocket?.emit('doacao_recebida', { de: c.eu.nome, valor: r.valor, revivido: r.revivido });
            // doação cura quem adoeceu na sala
            if (doentes.delete(chavePedido(c.sessaoId, alvo.jogadorId))) {
                alvoSocket?.emit('curou', { por: c.eu.nome });
                io.to(c.codigo).emit('feed', { texto: `${c.eu.nome} cuidou de ${alvo.nome}, que tinha adoecido` });
                destino.registrar(c.sessaoId, { tipoEvento: 'CUIDOU_DOENTE', ator: c.eu.jogadorId, alvo: alvo.jogadorId,
                    valor: r.valor, porta: r.porta, contexto: { situacao: 'doença' } });
                jogo.marcarCarater(c.sessaoId, c.eu.jogadorId, 'positivo', `cuidou de ${alvo.nome}, que tinha adoecido`, null).catch(() => {});
            }
            io.to(c.codigo).emit('doou_energia', {
                de: c.eu.nome, para: alvo.nome, socketId: socket.id, alvoSocketId: alvoSocket?.id, valor: r.valor,
            });
            transmitirNiveis(c.codigo, c.sessaoId);
        } catch (err) { console.warn('[jogo] doar_energia:', err.message); }
    });

    // Alvo de uma ação de ajuda: valida que ele tem um pedido aberto.
    function alvoComPedido(sessaoId, paraSocketId) {
        const s = io.sockets.sockets.get(String(paraSocketId || ''));
        const a = sala.buscar(s?.id || '');
        if (!a?.jogadorId) return null;
        if (!pedidos.has(chavePedido(sessaoId, a.jogadorId))) return null;
        return { socket: s, jogadorId: a.jogadorId, nome: a.nome };
    }

    socket.on('dar_ajuda', async (dados) => {
        const c = ctxJogo();
        const alvoSocket = io.sockets.sockets.get(String(dados?.paraSocketId || ''));
        const alvo = sala.buscar(alvoSocket?.id || '');
        if (!c || !alvo?.jogadorId || alvo.jogadorId === c.eu.jogadorId) return;
        try {
            const r = await jogo.darAjuda(c.sessaoId, c.eu.jogadorId, alvo.jogadorId);
            if (r.erro) return;
            socket.emit('energia', { energia: r.energiaDe });
            // a resposta vai SÓ para quem pediu (não abre o chat da sala)
            alvoSocket.emit('ajuda_recebida', { de: c.eu.nome, porta: r.portaPara, resposta: r.resposta });
            io.to(c.codigo).emit('ajudou', { de: c.eu.nome, para: alvo.nome });   // feed: sem a resposta
        } catch (err) { console.warn('[jogo] dar_ajuda:', err.message); }
    });

    socket.on('oferecer_ajuda', async (dados) => {
        const c = ctxJogo();
        if (!c) return;
        const alvo = alvoComPedido(c.sessaoId, dados?.paraSocketId);
        if (!alvo || alvo.jogadorId === c.eu.jogadorId) return;
        try {
            const r = await jogo.oferecerAjuda(c.sessaoId, c.eu.jogadorId, alvo.jogadorId);
            if (r.erro) return;
            // chat abre só para os dois envolvidos na ajuda, não para a sala toda
            socket.emit('chat_liberado', { codigo: c.codigo });
            alvo.socket.emit('chat_liberado', { codigo: c.codigo });
            io.to(c.codigo).emit('ofereceu_ajuda', { de: c.eu.nome, para: alvo.nome, socketId: socket.id });
        } catch (err) { console.warn('[jogo] oferecer_ajuda:', err.message); }
    });

    socket.on('nao_ajudar', async (dados) => {
        const c = ctxJogo();
        if (!c) return;
        const alvo = alvoComPedido(c.sessaoId, dados?.paraSocketId);
        if (!alvo || alvo.jogadorId === c.eu.jogadorId) return;
        try {
            const r = await jogo.recusarAjuda(c.sessaoId, c.eu.jogadorId, alvo.jogadorId);
            if (r.erro) return;
            socket.emit('energia', { energia: r.energia });
            io.to(c.codigo).emit('recusou_ajuda', {
                de: c.eu.nome, para: alvo.nome, socketId: socket.id, alvoSocketId: alvo.socket.id,
            });
        } catch (err) { console.warn('[jogo] nao_ajudar:', err.message); }
    });

    socket.on('mensagem', async (dados) => {
        const codigo = sala.salaDe(socket.id);
        const jogador = sala.buscar(socket.id);
        if (!codigo || !jogador) return;
        const texto = String(dados?.texto || '').trim().slice(0, 500);
        if (!texto) return;
        destino.anotarFrase(jogador.jogadorId, texto);   // pode voltar no recibo (só para quem escreveu)
        io.to(codigo).emit('mensagem', {
            de: jogador.nome,
            avatar_codigo: jogador.avatar_codigo,
            texto,
            ts: Date.now(),
        });

        // Resposta no chat -> desconto de TODOS os jogadores da sala. Dentro de
        // uma fase (co-op) o chat é colaborativo: sem penalidade de spoiler.
        const m = sala.metaDe(codigo);
        if (m?.estado !== 'em_jogo') return;
        try {
            const meu = jogador.jogadorId ? await jogo.estado(m.sessaoId, jogador.jogadorId) : null;
            if (meu?.tipo === 'fase') return;
            const r = await jogo.penalizarSpoiler(m.sessaoId, texto, jogador.jogadorId);
            if (!r.acertou) return;
            io.to(codigo).emit('spoiler_chat', { jogador: jogador.nome, penalidade: r.penalidade });
            for (const { jogadorId, energia } of r.jogadores) {
                if (energia == null) continue;
                const sid = [...(io.sockets.adapter.rooms.get(codigo) || [])]
                    .find(s => sala.buscar(s)?.jogadorId === jogadorId);
                const s = sid && io.sockets.sockets.get(sid);
                s?.emit('energia', { energia: Math.round(energia * 10) / 10 });
                if (energia <= 0) s?.emit('sem_energia');
            }
        } catch (err) { console.warn('[jogo] spoiler:', err.message); }
    });

    socket.on('disconnect', () => {
        // lê a meta ANTES de sair: se era o último da sala, sala.sair() apaga a meta
        // junto, e a energia de quem saiu por último nunca seria gravada
        const meta = sala.metaDe(sala.salaDe(socket.id) || '');
        const saiu = sala.sair(socket.id);
        if (saiu) {
            io.to(saiu.codigo).emit('presentes', { codigo: saiu.codigo, lista: sala.presentes(saiu.codigo) });
            const m = saiu.membro;
            if (m.jogadorId) mundo.desconectou(m.jogadorId);   // fica "ausente"; volta se reconectar a tempo
            if (meta?.sessaoId && m.jogadorId) {
                limparPedido(saiu.codigo, meta.sessaoId, m.jogadorId, socket.id);
                limparDoacao(saiu.codigo, meta.sessaoId, m.jogadorId, socket.id);
                focosFase.delete(`${meta.sessaoId}:${m.jogadorId}`);
                noHall.delete(`${meta.sessaoId}:${m.jogadorId}`);
                trancas.delete(`${meta.sessaoId}:${m.jogadorId}`);
                doentes.delete(`${meta.sessaoId}:${m.jogadorId}`);
                for (const ordem of revez.soltarTudo(meta.sessaoId, m.jogadorId)) difundirRevez(saiu.codigo, meta.sessaoId, ordem);
            }
            if (m.anonimo) {
                // anônimo "perde tudo ao sair"
                persistencia.apagarAnonimo(m.jogadorId);
            } else {
                // grava a energia pessoal de volta antes de carimbar a saída
                if (meta?.sessaoId && m.jogadorId && meta.estado === 'em_jogo') {
                    jogo.tique(meta.sessaoId, m.jogadorId)   // fixa a energia: fora da sala ela não decai
                        .then(() => jogo.finalizarPartida(meta.sessaoId, m.jogadorId))
                        .then(() => checarEEncerrar(saiu.codigo, meta.sessaoId))
                        .catch(err => console.warn('[jogo] energia pessoal não gravada:', err.message));
                }
                persistencia.registrarSaida(m.presencaId)
                    .catch(err => console.warn('[persistencia] saída não gravada:', err.message));
            }
        }
        console.log(`[io] desconectou ${socket.id}`);
    });
});

const PORT = process.env.PORT || 3004;
httpServer.listen(PORT, async () => {
    console.log(`jogoDaVida — servidor no ar em http://localhost:${PORT}`);
    // presenças que ficaram abertas porque o processo anterior caiu: o estado
    // vivo morreu com ele, então ninguém está de fato nelas
    try { await persistencia.fecharPresencasOrfas(); }
    catch (err) { console.warn('[persistencia] presenças órfãs:', err.message); }
});

// Outbox do destino: entrega as consequências maduras a quem está na sala.
outbox.iniciar({
    salasAbertas: () => sala.comSessao(),
    socketsDe,
    aplicarFolego: (sessaoId, jogadorId) => jogo.aplicarFolego(sessaoId, jogadorId),
});

// Relógio de energia: a cada 20s aplica o decaimento e avisa cada jogador em
// jogo. Quem zera recebe `sem_energia` (o settle já marca dt_fim).
setInterval(async () => {
    for (const { codigo, sessaoId } of sala.emJogo()) {
        let alguemZerou = false;
        for (const sid of io.sockets.adapter.rooms.get(codigo) || []) {
            const jid = sala.buscar(sid)?.jogadorId;
            if (!jid) continue;
            try {
                let energia = await jogo.tique(sessaoId, jid);
                // doente: perde mais (decaimento extra por minuto, aplicado a cada tique de 20s)
                if (energia !== null && doentes.has(chavePedido(sessaoId, jid))) {
                    const extra = await jogo.paramSala('sala_doenca_decaimento', sessaoId, 2);
                    energia = await jogo.drenar(sessaoId, jid, extra / 3);
                }
                if (energia === null) continue;
                const s = io.sockets.sockets.get(sid);
                s?.emit('energia', { energia: Math.round(energia * 10) / 10 });
                if (energia <= 0) {
                    s?.emit('sem_energia');
                    await jogo.finalizarPartida(sessaoId, jid);   // grava a energia pessoal (0)
                    alguemZerou = true;
                }
            } catch (err) {
                console.warn('[jogo] tique:', err.message);
            }
        }
        if (alguemZerou) await checarEEncerrar(codigo, sessaoId);
    }
}, 20000);

// Shutdown limpo: fecha as sessões abertas deste processo. Dispara no
// `docker stop` (SIGTERM); não no reload do nodemon (SIGUSR2) — a sessão
// sobrevive ao hot-reload, que é o que queremos.
for (const sinal of ['SIGTERM', 'SIGINT']) {
    process.on(sinal, async () => {
        try { await persistencia.encerrarSessoes(); }
        catch (err) { console.warn('[persistencia] não encerrou sessões:', err.message); }
        process.exit(0);
    });
}
