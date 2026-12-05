// Outbox do destino: consome `consequencia` e entrega ao socket certo.
//
// O banco NUNCA chama o jogo. A cada poucos segundos, para cada sala aberta
// neste processo, o servidor pede ao banco as consequências já maduras
// (dt_elegivel <= agora) de quem está presente nela — `consumir_consequencias`
// devolve E marca como entregues numa tacada só (SKIP LOCKED: dois
// processos não pegam a mesma).
//
// Se o dono não está com o socket nesta sala (saiu no meio do caminho), a
// consequência volta para a fila e chega na próxima sala em que ele entrar.
//
// ATENÇÃO (Node): o setInterval dispara um ciclo a cada PERIODO_MS mesmo que
// o anterior ainda esteja esperando o banco. A flag `rodando` evita dois
// ciclos sobrepostos — sem ela, a mesma sala seria consultada duas vezes ao
// mesmo tempo quando o banco estiver lento.

import { pool } from './db.js';
import * as destino from './destino.js';

const PERIODO_MS = 2500;

// cfg = {
//   salasAbertas(): [{ codigo, sessaoId }]
//   socketsDe(codigo, jogadorId): [socket]
//   aplicarFolego(sessaoId, jogadorId): Promise<energia | null>  (null = foi para o fôlego da conta)
// }
let cfg = null;
let rodando = false;

export function iniciar(config) {
    cfg = config;
    setInterval(ciclo, PERIODO_MS).unref();
}

async function ciclo() {
    if (rodando || !cfg) return;
    rodando = true;
    try {
        for (const s of cfg.salasAbertas()) {
            try { await consumir(s); }
            catch (err) { console.warn(`[outbox] sala ${s.codigo}:`, err.message); }
        }
    } finally {
        rodando = false;
    }
}

async function consumir({ codigo, sessaoId }) {
    const rows = (await pool.query(`SELECT * FROM consumir_consequencias($1)`, [sessaoId])).rows;
    for (const c of rows) {
        const jid = Number(c.jogador_id);
        const socks = cfg.socketsDe(codigo, jid);
        if (!socks.length) { await devolver(c.id); continue; }
        try {
            await entregar(sessaoId, c, jid, socks);
        } catch (err) {
            console.warn(`[outbox] consequência ${c.id} não entregue:`, err.message);
            await devolver(c.id);
        }
    }
}

// Volta para a fila (não foi entregue de verdade).
async function devolver(id) {
    try {
        await pool.query(`UPDATE consequencia SET dt_entrega = NULL WHERE id = $1`, [id]);
    } catch (err) {
        console.warn(`[outbox] não devolvi ${id}:`, err.message);
    }
}

async function entregar(sessaoId, c, jid, socks) {
    const efeito = c.efeito_codigo;

    // AURA: recuou de patamar. Sem recibo, sem efeito novo — só o ambiente muda.
    if (c.silenciosa) {
        const est = await destino.estadoDe(jid);
        for (const s of socks) s.emit('destino_estado', est);
        return;
    }

    // Efeito de carga: aplica ANTES de avisar. É um único comando no banco;
    // se falhar, nada foi aplicado e a consequência volta para a fila.
    let energia = null;
    if (efeito === 'FOLEGO_EXTRA') {
        // com partida viva entra nela; sem, vai para o fôlego guardado da conta
        energia = await cfg.aplicarFolego(sessaoId, jid);
    } else if (destino.EFEITOS_CARGA.has(efeito)) {
        await destino.darCarga(jid, efeito);
    }

    const [rec, est] = await Promise.all([
        destino.recibo(c.evento_id, jid, c.payload),
        destino.estadoDe(jid),
    ]);
    for (const s of socks) {
        // o recibo vai SÓ para os sockets do jogador afetado
        s.emit('destino', { efeito, recibo: rec, ...est });
        if (energia != null) s.emit('energia', { energia });
    }
    console.log(`[outbox] ${efeito} entregue ao jogador ${jid} (sessão ${sessaoId})`);
}
