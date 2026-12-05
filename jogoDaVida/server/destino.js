// Ponte entre o jogo e o motor de destino (db/schema_pg.sql).
//
//   registrar()      ato do jogo -> registrar_evento (idempotente, com retry)
//   anotarFrase()    guarda o que cada um escreveu no mural (só em memória)
//   aplicar()        consequência que o banco decidiu -> efeito no jogo + recibo
//   aura()/cargas()  o estado de destino que o cliente precisa desenhar
//
// Nada aqui decide PESO, LIMIAR, JANELA ou PROBABILIDADE — isso vive em
// regra_destino/limiar. Aqui só se sabe o que cada código de efeito FAZ.

import { randomUUID } from 'node:crypto';
import { pool } from './db.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Efeitos que são ESTADO (o ambiente fica diferente enquanto o limiar durar)
// e efeitos que são CARGA (uma vez, gasta quando usa).
export const EFEITOS_ESTADO = new Set(['LUZ_QUENTE', 'LUZ_FRIA']);
export const EFEITOS_CARGA = new Set(['PASSAGEM_LIVRE', 'ECO', 'FOLEGO_EXTRA', 'PORTA_EM_DUPLA', 'BOLSO_FURADO']);

// ── Quem é anônimo ──────────────────────────────────────────────────
// Anônimo não entra no ledger: ele é apagado ao sair e `evento` é imutável
// (a FK impediria apagar). Como ator, o ato vira só marca de caráter; como
// alvo, o evento fica sem alvo. O flag nunca muda para um id -> cache.
const anonCache = new Map();
async function anonimos(ids) {
    const falta = ids.filter(id => id != null && !anonCache.has(Number(id)));
    if (falta.length) {
        const r = await pool.query(`SELECT id, anonimo FROM jogador WHERE id = ANY($1::bigint[])`, [falta]);
        for (const x of r.rows) anonCache.set(Number(x.id), x.anonimo === 'S');
    }
    return id => id == null || anonCache.get(Number(id)) !== false;   // desconhecido = trata como anônimo
}

// ── Frases do mural ─────────────────────────────────────────────────
// "Espera aí que eu volto" é um dado. Guardamos as últimas frases de cada
// jogador por alguns minutos; quando ele age, a frase mais recente vai no
// `contexto` do evento — e pode voltar no recibo, só para ele.
// ESTADO VIVO: some quando o processo reinicia (aceitável: é só enfeite do recibo).
const frases = new Map();   // jogadorId -> [{ texto, ts }]
const FRASES_MAX = 5;

export function anotarFrase(jogadorId, texto) {
    if (!jogadorId || !texto) return;
    const l = frases.get(jogadorId) || [];
    l.push({ texto: String(texto).slice(0, 200), ts: Date.now() });
    while (l.length > FRASES_MAX) l.shift();
    frases.set(jogadorId, l);
}

function fraseRecente(jogadorId, janelaSeg) {
    const l = frases.get(jogadorId);
    if (!l?.length) return null;
    const ult = l[l.length - 1];
    return Date.now() - ult.ts <= janelaSeg * 1000 ? ult.texto : null;
}

let janelaFraseSeg = 300;
async function lerJanelaFrase() {
    try {
        const v = (await pool.query(`SELECT param('frase_recibo_seg', NULL, NULL) AS v`)).rows[0].v;
        if (v != null) janelaFraseSeg = Number(v);
    } catch { /* fica o último valor lido */ }
}
lerJanelaFrase();
setInterval(lerJanelaFrase, 60_000).unref();

// ── Registrar um ato ────────────────────────────────────────────────
// ato = { tipoEvento, ator, alvo?, valor?, contexto?, porta?, semFrase? }
// O UID é gerado AQUI, uma vez, antes da 1ª tentativa: retry não duplica
// (regra 6). Não bloqueia quem chamou: a gravação segue atrás e fica tentando.
export function registrar(sessaoId, ato) {
    const uid = ato.uid || randomUUID();
    const dt = ato.dt || new Date();
    const contexto = { ...(ato.contexto || {}) };
    if (!ato.semFrase && contexto.frase === undefined) {
        const f = fraseRecente(ato.ator, janelaFraseSeg);
        if (f) contexto.frase = f;
    }
    if (ato.porta != null && contexto.porta === undefined) contexto.porta = ato.porta;
    return gravarComRetry(sessaoId, { ...ato, uid, dt, contexto });
}

async function gravarComRetry(sessaoId, ato) {
    const espera = [1000, 2000, 4000, 8000, 15000];
    for (let i = 0; i < 8; i++) {
        try {
            const anon = await anonimos([ato.ator, ato.alvo]);
            if (anon(ato.ator)) return null;                 // anônimo: fora do ledger
            const alvo = ato.alvo != null && !anon(ato.alvo) ? ato.alvo : null;
            const r = await pool.query(
                `SELECT registrar_evento($1::uuid, $2, $3, $4, $5, $6, $7::jsonb, $8) AS id`,
                [ato.uid, sessaoId, ato.tipoEvento, ato.ator, alvo,
                 ato.valor ?? null, JSON.stringify(ato.contexto || {}), ato.dt],
            );
            return r.rows[0].id;
        } catch (err) {
            console.warn(`[destino] ${ato.tipoEvento} não gravado (tentativa ${i + 1}):`, err.message);
            await sleep(espera[Math.min(i, espera.length - 1)]);
        }
    }
    console.error(`[destino] DESISTI de gravar ${ato.tipoEvento} uid=${ato.uid}`);
    return null;
}

// ── Estado de destino do jogador ────────────────────────────────────
// Aura: os efeitos de ESTADO dos patamares em que o jogador está agora
// (incluindo os patamares abaixo, no mesmo sentido: quem está no 2º patamar
// de solidariedade continua com a luz do 1º).
export async function aura(jogadorId) {
    const r = await pool.query(
        `SELECT DISTINCT m.efeito_codigo
           FROM estado_limiar el
           JOIN limiar l ON l.id = el.limiar_id
           JOIN limiar m ON m.eixo = l.eixo AND m.direcao = l.direcao AND m.ordem <= l.ordem
          WHERE el.jogador_id = $1`,
        [jogadorId]);
    return r.rows.map(x => x.efeito_codigo).filter(c => EFEITOS_ESTADO.has(c));
}

export async function cargas(jogadorId) {
    const r = await pool.query(
        `SELECT efeito_codigo, cargas FROM jogador_efeito WHERE jogador_id = $1 AND cargas > 0`, [jogadorId]);
    return Object.fromEntries(r.rows.map(x => [x.efeito_codigo, x.cargas]));
}

export async function estadoDe(jogadorId) {
    const [a, c] = await Promise.all([aura(jogadorId), cargas(jogadorId)]);
    return { aura: a, cargas: c };
}

export async function darCarga(jogadorId, codigo, n = 1) {
    await pool.query(
        `INSERT INTO jogador_efeito (jogador_id, efeito_codigo, cargas) VALUES ($1, $2, $3)
         ON CONFLICT (jogador_id, efeito_codigo) DO UPDATE SET cargas = jogador_efeito.cargas + EXCLUDED.cargas, dt = now()`,
        [jogadorId, codigo, n]);
}

// Gasta uma carga. Atômico: dois cliques ao mesmo tempo não gastam a mesma.
export async function gastarCarga(jogadorId, codigo) {
    const r = await pool.query(
        `UPDATE jogador_efeito SET cargas = cargas - 1, dt = now()
          WHERE jogador_id = $1 AND efeito_codigo = $2 AND cargas > 0
        RETURNING cargas`, [jogadorId, codigo]);
    return r.rowCount > 0;
}

export async function temCarga(jogadorId, codigo) {
    const r = await pool.query(
        `SELECT cargas FROM jogador_efeito WHERE jogador_id = $1 AND efeito_codigo = $2`, [jogadorId, codigo]);
    return (r.rows[0]?.cargas || 0) > 0;
}

// ── O recibo ────────────────────────────────────────────────────────
// Reconstruído do `contexto` dos eventos (nunca guardado pronto). Mostra o
// ato que fez cruzar o limiar e, antes dele, os outros atos do mesmo
// sentido que somaram para isso. NUNCA leva peso, eixo, saldo ou limiar.
const CAMPOS_RECIBO = ['porta', 'frase', 'item', 'qtd', 'situacao', 'adversario', 'como', 'recurso', 'obra', 'enigma'];

function atoDoRecibo(row) {
    const ctx = row.contexto || {};
    const det = {};
    for (const k of CAMPOS_RECIBO) if (ctx[k] !== undefined) det[k] = ctx[k];
    return {
        tipo: row.tipo_evento,
        alvo: row.alvo_nome || ctx.alvo_nome || null,
        dt: row.dt_evento,
        ...det,
    };
}

export async function recibo(eventoId, jogadorId, payload) {
    if (!eventoId) return null;
    const ev = (await pool.query(
        `SELECT e.id, e.tipo_evento, e.dt_evento, e.contexto, ja.apelido AS alvo_nome
           FROM evento e LEFT JOIN jogador ja ON ja.id = e.alvo_id
          WHERE e.id = $1 AND e.ator_id = $2`, [eventoId, jogadorId])).rows[0];
    if (!ev) return null;

    // atos anteriores que empurraram no MESMO sentido, no mesmo eixo do limiar
    let antes = [];
    if (payload?.limiar) {
        antes = (await pool.query(
            `SELECT e.id, e.tipo_evento, e.dt_evento, e.contexto, ja.apelido AS alvo_nome
               FROM limiar l
               JOIN destino_lancamento dl ON dl.eixo = l.eixo AND dl.jogador_id = $1
                                         AND sign(dl.pontos) = l.direcao
               JOIN evento e ON e.id = dl.evento_id
               LEFT JOIN jogador ja ON ja.id = e.alvo_id
              WHERE l.codigo = $2 AND e.id <> $3 AND e.dt_evento <= $4
              ORDER BY e.dt_evento DESC
              LIMIT 2`, [jogadorId, payload.limiar, eventoId, ev.dt_evento])).rows;
    }
    return { ato: atoDoRecibo(ev), antes: antes.map(atoDoRecibo) };
}
