// Revezamento: uma porta (tipo 'revezamento') em que a EQUIPE soma pontos.
//
//   - Um por vez com o BASTÃO. Pegar custa energia de quem vai correr.
//   - A volta termina quando o jogo (no navegador) manda a pontuação; o
//     servidor limita uma volta a `revezamento_teto_volta`.
//   - Total da sala >= meta (enigma.resposta): a porta abre para TODOS —
//     até quem não correu. Quem correu leva o recurso e o fato CARREGOU_EQUIPE.
//
// O total e as voltas ficam no banco (sobrevivem ao restart). O BASTÃO é
// estado vivo, em memória: se o processo reiniciar, ele fica livre de novo.
// ATENÇÃO (Node): duas pessoas podem clicar "pegar" no mesmo instante. O
// Map é consultado e alterado SEM await no meio (pegar() checa e grava na
// mesma volta do event loop), então não há corrida entre os dois cliques.

import { pool } from './db.js';
import * as destino from './destino.js';
import * as praca from './praca.js';

const bastoes = new Map();   // `${sessaoId}:${ordem}` -> { jogadorId, nome, desde }
const chave = (s, o) => `${s}:${o}`;

let cb = { aoExpirar() {} };
export function configurar(c) { cb = { ...cb, ...c }; }

async function paramS(chaveP, sessaoId, padrao) {
    const v = (await pool.query(`SELECT param($1, NULL, $2) AS v`, [chaveP, sessaoId])).rows[0].v;
    return v == null ? padrao : Number(v);
}

async function enigmaRevez(sessaoId, ordem) {
    const r = await pool.query(
        `SELECT e.id, e.resposta FROM sessao_enigma se JOIN enigma e ON e.id = se.enigma_id
          WHERE se.sessao_id = $1 AND se.ordem = $2 AND e.tipo = 'revezamento'`, [sessaoId, ordem]);
    return r.rows[0] || null;
}

export async function estado(sessaoId, ordem) {
    const en = await enigmaRevez(sessaoId, ordem);
    if (!en) return null;
    const [rv, voltas] = await Promise.all([
        pool.query(`SELECT total, dt_concluido FROM revezamento WHERE sessao_id = $1 AND ordem = $2`, [sessaoId, ordem]),
        pool.query(`SELECT apelido, pontos FROM revezamento_volta WHERE sessao_id = $1 AND ordem = $2 ORDER BY id`, [sessaoId, ordem]),
    ]);
    const b = bastoes.get(chave(sessaoId, ordem));
    return {
        ordem,
        meta: Number(en.resposta) || 0,
        total: rv.rows[0]?.total || 0,
        concluido: !!rv.rows[0]?.dt_concluido,
        voltas: voltas.rows,
        bastao: b ? { nome: b.nome, desde: b.desde } : null,
        custo: await paramS('revezamento_custo_volta', sessaoId, 5),
    };
}

export const concluido = async (sessaoId, ordem) => !!(await estado(sessaoId, ordem))?.concluido;
export const comBastao = (sessaoId, ordem, jogadorId) => bastoes.get(chave(sessaoId, ordem))?.jogadorId === jogadorId;

// Pega o bastão (se livre). O custo em energia é cobrado por quem chama
// (jogo.pagar) DEPOIS de reservar; se não puder pagar, solta de volta.
export function reservar(sessaoId, ordem, jogadorId, nome) {
    const k = chave(sessaoId, ordem);
    const b = bastoes.get(k);
    if (b && b.jogadorId !== jogadorId) return false;
    bastoes.set(k, { jogadorId, nome, desde: Date.now() });
    return true;
}

export function soltar(sessaoId, ordem, jogadorId) {
    const k = chave(sessaoId, ordem);
    if (bastoes.get(k)?.jogadorId === jogadorId) { bastoes.delete(k); return true; }
    return false;
}

// Solta qualquer bastão deste jogador nesta sessão (saiu, voltou ao hall).
export function soltarTudo(sessaoId, jogadorId) {
    const soltos = [];
    for (const [k, b] of bastoes) {
        if (b.jogadorId === jogadorId && k.startsWith(sessaoId + ':')) { bastoes.delete(k); soltos.push(Number(k.split(':')[1])); }
    }
    return soltos;
}

// Volta entregue. Só vale com o bastão na mão. Soma, solta o bastão e, se
// bateu a meta, conclui (uma vez só: o UPDATE com dt_concluido IS NULL é a trava).
// Devolve { aceita, pontos, total, meta, concluiuAgora, corredores }.
export async function entregarVolta(sessaoId, ordem, jogadorId, nome, pontosBrutos) {
    if (!comBastao(sessaoId, ordem, jogadorId)) return { erro: 'sem_bastao' };
    const en = await enigmaRevez(sessaoId, ordem);
    if (!en) return { erro: 'porta' };
    const teto = await paramS('revezamento_teto_volta', sessaoId, 250);
    const pontos = Math.max(0, Math.min(teto, Math.floor(Number(pontosBrutos) || 0)));
    soltar(sessaoId, ordem, jogadorId);
    await pool.query(
        `INSERT INTO revezamento_volta (sessao_id, ordem, jogador_id, apelido, pontos) VALUES ($1, $2, $3, $4, $5)`,
        [sessaoId, ordem, jogadorId, nome, pontos]);
    const meta = Number(en.resposta) || 0;
    const r = await pool.query(
        `INSERT INTO revezamento (sessao_id, ordem, total) VALUES ($1, $2, $3)
         ON CONFLICT (sessao_id, ordem) DO UPDATE SET total = revezamento.total + EXCLUDED.total
         RETURNING total, dt_concluido`, [sessaoId, ordem, pontos]);
    const total = r.rows[0].total;
    let concluiuAgora = false, corredores = [];
    if (total >= meta && !r.rows[0].dt_concluido) {
        const c = await pool.query(
            `UPDATE revezamento SET dt_concluido = now() WHERE sessao_id = $1 AND ordem = $2 AND dt_concluido IS NULL RETURNING 1`,
            [sessaoId, ordem]);
        if (c.rowCount) {
            concluiuAgora = true;
            corredores = (await pool.query(
                `SELECT jogador_id, SUM(pontos)::int AS pontos FROM revezamento_volta
                  WHERE sessao_id = $1 AND ordem = $2 AND jogador_id IS NOT NULL
                  GROUP BY jogador_id HAVING SUM(pontos) > 0`, [sessaoId, ordem])).rows;
            // quem correu leva o recurso e o fato; quem só foi carregado, não
            for (const k of corredores) {
                await praca.criarGanho(sessaoId, Number(k.jogador_id), en.id, ordem);
                destino.registrar(sessaoId, { tipoEvento: 'CARREGOU_EQUIPE', ator: Number(k.jogador_id), valor: k.pontos,
                    porta: ordem, contexto: { total, meta } });
            }
        }
    }
    return { aceita: true, pontos, total, meta, concluiuAgora, corredores: corredores.map(k => Number(k.jogador_id)) };
}

// Bastão esquecido (fechou a aba, foi tomar café): volta a ficar livre.
setInterval(async () => {
    for (const [k, b] of bastoes) {
        const [sessaoId, ordem] = k.split(':').map(Number);
        try {
            const max = await paramS('revezamento_bastao_seg', sessaoId, 240);
            if (Date.now() - b.desde > max * 1000 && bastoes.get(k) === b) {
                bastoes.delete(k);
                cb.aoExpirar(sessaoId, ordem, b);
            }
        } catch (err) { console.warn('[revez] expirar:', err.message); }
    }
}, 5000).unref();
