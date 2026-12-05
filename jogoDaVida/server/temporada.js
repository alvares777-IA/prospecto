// Temporadas do Mundo e o legado entre equipes.
//
//   - Uma temporada dura `temporada_dias`. Nela, TODAS as salas jogam o
//     mesmo mapa (a semente é da temporada): quem já jogou sabe onde está o
//     minério — e pode contar ou não aos outros.
//   - LEGADO: itens que alguém deixa no Mundo para quem vier depois. A
//     primeira equipe que abrir um mundo novo nesta temporada encontra
//     isso no baú (até `mundo_legado_max_pct` da meta). Quem deixou é
//     lembrado — e, na temporada seguinte, aparece na Praça.
//
// Também aqui: o saldo de destino somado, usado para escolher o alvo de uma
// catástrofe "pelo destino". Ele NUNCA vai para o cliente.

import { randomUUID } from 'node:crypto';
import { pool } from './db.js';

// Temporada vigente; cria a próxima quando a anterior venceu.
export async function atual() {
    const r = await pool.query(`SELECT * FROM mundo_temporada WHERE now() >= inicio AND now() < fim ORDER BY numero DESC LIMIT 1`);
    if (r.rows[0]) return r.rows[0];
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('temporada'))`);
        const de_novo = await client.query(`SELECT * FROM mundo_temporada WHERE now() >= inicio AND now() < fim ORDER BY numero DESC LIMIT 1`);
        if (de_novo.rows[0]) { await client.query('COMMIT'); return de_novo.rows[0]; }
        const n = Number((await client.query(`SELECT COALESCE(MAX(numero), 0) + 1 AS n FROM mundo_temporada`)).rows[0].n);
        const ins = await client.query(
            `INSERT INTO mundo_temporada (numero, semente, fim)
             VALUES ($1, $2, now() + make_interval(days => COALESCE(param('temporada_dias', NULL, NULL), 7)::int))
             RETURNING *`, [n, randomUUID().slice(0, 12)]);
        await client.query('COMMIT');
        console.log(`[temporada] começou a temporada ${n}`);
        return ins.rows[0];
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

// Pega do legado o que couber (até `limitePontos`, os itens mais valiosos
// primeiro) e grava a entrega. Transação com a temporada travada: dois
// mundos abrindo juntos não pegam o mesmo legado.
// Devolve { itens: {item: qtd}, doadores: [apelidos] } ou null se vazio.
export async function consumirLegado(temporadaId, limitePontos, valores, sessaoId, ordem) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const t = (await client.query(`SELECT legado FROM mundo_temporada WHERE id = $1 FOR UPDATE`, [temporadaId])).rows[0];
        const legado = { ...(t?.legado || {}) };
        const itens = {};
        let pontos = 0;
        const ordemItens = Object.keys(legado).sort((a, b) => (valores[b] || 0) - (valores[a] || 0));
        for (const it of ordemItens) {
            const v = valores[it] || 0;
            while ((legado[it] || 0) > 0 && v > 0 && pontos + v <= limitePontos) {
                legado[it]--; itens[it] = (itens[it] || 0) + 1; pontos += v;
            }
        }
        if (!pontos) { await client.query('ROLLBACK'); return null; }
        await client.query(`UPDATE mundo_temporada SET legado = $2 WHERE id = $1`, [temporadaId, JSON.stringify(legado)]);
        await client.query(
            `INSERT INTO mundo_legado_entrega (temporada_id, sessao_id, ordem, itens) VALUES ($1, $2, $3, $4)`,
            [temporadaId, sessaoId, ordem, JSON.stringify(itens)]);
        const doadores = (await client.query(
            `SELECT apelido FROM mundo_legado_doacao WHERE temporada_id = $1
              GROUP BY apelido ORDER BY MAX(dt) DESC LIMIT 4`, [temporadaId])).rows.map(x => x.apelido);
        await client.query('COMMIT');
        return { itens, doadores, pontos };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

export async function doarLegado(temporadaId, { jogadorId, apelido, sessaoId, item, qtd }) {
    await pool.query(
        `INSERT INTO mundo_legado_doacao (temporada_id, jogador_id, apelido, sessao_id, item, qtd)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [temporadaId, jogadorId, apelido, sessaoId, item, qtd]);
    await pool.query(
        `UPDATE mundo_temporada
            SET legado = jsonb_set(legado, ARRAY[$2::text], to_jsonb(COALESCE((legado->>$2)::int, 0) + $3))
          WHERE id = $1`, [temporadaId, item, qtd]);
}

// Para a Praça: a temporada vigente e quem deixou legado na anterior.
export async function resumoPraca() {
    const t = await atual();
    const anterior = (await pool.query(`SELECT id, numero FROM mundo_temporada WHERE numero < $1 ORDER BY numero DESC LIMIT 1`, [t.numero])).rows[0];
    const lembrados = anterior ? (await pool.query(
        `SELECT apelido, SUM(qtd)::int AS qtd FROM mundo_legado_doacao WHERE temporada_id = $1
          GROUP BY apelido ORDER BY 2 DESC LIMIT 6`, [anterior.id])).rows : [];
    const legadoAgora = Object.values(t.legado || {}).reduce((s, n) => s + Number(n || 0), 0);
    return { numero: t.numero, fim: t.fim, legadoAgora, lembrados, anterior: anterior?.numero || null };
}

// Saldo de destino somado de cada jogador (para o alvo "pelo destino").
export async function saldos(jogadorIds) {
    if (!jogadorIds.length) return new Map();
    const r = await pool.query(
        `SELECT jogador_id, SUM(pontos)::int AS s FROM destino_saldo WHERE jogador_id = ANY($1::bigint[]) GROUP BY jogador_id`,
        [jogadorIds]);
    return new Map(r.rows.map(x => [Number(x.jogador_id), x.s]));
}
