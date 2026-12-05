// Utilitários de teste: contas, sockets, espera de eventos, banco.
// Os testes MEXEM no banco (parâmetros, obras, pesos): só rodam contra um
// banco de TESTE. Veja testes/README.md.
import { io } from 'socket.io-client';
import pg from 'pg';

export const BASE = process.env.JV_TESTE_URL || 'http://localhost:3014';
const DB = process.env.JV_TESTE_DB || 'postgresql://teste:teste@localhost:5440/jogodavida';
if (!/localhost|127\.0\.0\.1/.test(DB) || !/teste/.test(DB)) {
    if (process.env.JV_TESTE_FORCAR !== '1') {
        console.error('Recusado: JV_TESTE_DB não parece um banco de teste local. Os testes alteram dados.');
        process.exit(2);
    }
}
export const pool = new pg.Pool({ connectionString: DB });
export const q = async (sql, args = []) => (await pool.query(sql, args)).rows;
export const sleep = ms => new Promise(r => setTimeout(r, ms));

let falhas = 0, oks = 0;
export function ok(cond, msg) {
    if (cond) { oks++; console.log('  ✓', msg); }
    else { falhas++; console.log('  ✗ FALHOU:', msg); }
}
export function resumo(nome) {
    console.log(`\n${nome}: ${oks} ok, ${falhas} falha(s)`);
    return falhas;
}

const sufixo = Date.now().toString(36);
export async function conta(apelido) {
    const email = `${apelido.toLowerCase()}.${sufixo}.${Math.random().toString(36).slice(2, 6)}@teste.local`;
    const r = await fetch(BASE + '/cadastro', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, senha: 'segredo123', apelido }),
    });
    if (!r.ok) throw new Error('cadastro falhou: ' + r.status + ' ' + await r.text());
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const id = (await q(`SELECT id FROM jogador WHERE email = $1`, [email]))[0].id;
    return { apelido, email, cookie, id: Number(id) };
}

// Um jogador conectado: guarda TODOS os eventos recebidos, em ordem.
export function conectar(c) {
    const s = io(BASE, { extraHeaders: c?.cookie ? { cookie: c.cookie } : {}, transports: ['websocket', 'polling'], forceNew: true });
    s.log = [];
    s.onAny((ev, ...args) => s.log.push({ ev, d: args[0], t: Date.now() }));
    return s;
}

// Espera o próximo evento `ev` (depois de `desde`, se dado) que passe no filtro.
export function esperar(s, ev, { timeout = 8000, filtro = () => true, desde = 0 } = {}) {
    return new Promise((resolve, reject) => {
        const t0 = Date.now();
        const tick = () => {
            const hit = s.log.find(x => x.ev === ev && x.t >= desde && filtro(x.d));
            if (hit) { hit.t = -1; return resolve(hit.d); }   // consome
            if (Date.now() - t0 > timeout) return reject(new Error(`timeout esperando ${ev}`));
            setTimeout(tick, 40);
        };
        tick();
    });
}
export const viu = (s, ev, filtro = () => true) => s.log.some(x => x.ev === ev && filtro(x.d));
export const limpar = s => { s.log.length = 0; };

export function emitirAck(s, ev, dados, timeout = 5000) {
    return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('ack timeout ' + ev)), timeout);
        s.emit(ev, dados, r => { clearTimeout(t); resolve(r); });
    });
}

// Cria uma sala com o anfitrião e põe os outros dentro; inicia o jogo.
export async function salaComJogo(anfitriao, outros = [], { modo = 'desafios', iniciar = true } = {}) {
    anfitriao.s.emit('criar_sala', { avatar_codigo: 'A01', nome: anfitriao.apelido, modo });
    const pronta = await esperar(anfitriao.s, 'sala_pronta');
    await esperar(anfitriao.s, 'presenca_confirmada');
    const codigo = pronta.codigo;
    for (const o of outros) {
        o.s.emit('entrar_sala', { avatar_codigo: 'A02', nome: o.apelido, codigo });
        await esperar(o.s, 'presenca_confirmada');
    }
    const sessaoId = Number((await q(`SELECT id FROM sessao WHERE codigo = $1 AND dt_encerramento IS NULL`, [codigo]))[0].id);
    if (iniciar) {
        anfitriao.s.emit('iniciar_jogo');
        await esperar(anfitriao.s, 'jogo_iniciado');
        for (const o of outros) await esperar(o.s, 'jogo_iniciado');
    }
    return { codigo, sessaoId };
}

export async function param(chave, valor) {
    await q(`INSERT INTO parametro (escopo, escopo_id, chave, valor) VALUES ('global', NULL, $1, $2)
             ON CONFLICT (escopo, COALESCE(escopo_id, 0), chave) DO UPDATE SET valor = EXCLUDED.valor`, [chave, valor]);
}
