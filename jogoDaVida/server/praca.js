// A Praça: o que liga os jogos entre si.
//
//   - Cada porta resolvida devolve um RECURSO (enigma.recurso) "na mão".
//   - O jogador escolhe: GUARDAR (fica com ele, para usos pessoais na loja)
//     ou DAR À OBRA (a obra coletiva da Praça, que todos veem).
//   - Obra completa = desbloqueio para todos (um parâmetro muda, uma porta nova abre).
//
// Escassez (P01): o mesmo recurso serve para você OU para todos. A escolha
// vira fato para o destino (CONTRIBUIU_OBRA / GUARDOU_RECURSO).
// Custos, preços e desbloqueios vivem em tabela (obra, loja_item, parametro).

import { pool } from './db.js';
import * as destino from './destino.js';
import * as temporada from './temporada.js';

const PRACA = 'CENTRAL';

// fallback se o catálogo ganhou enigma sem `recurso` (import novo)
const SQL_RECURSO = `COALESCE(e.recurso, CASE e.tipo WHEN 'mundo' THEN 'material' WHEN 'jogo' THEN 'faisca'
                     WHEN 'revezamento' THEN 'faisca' ELSE 'chave' END)`;

// ── Ganho ao resolver uma porta ─────────────────────────────────────
// Idempotente por (sessão, jogador, porta): resolver de novo não dá outro.
// opts.pontos: no Mundo, a quantidade vem dos pontos levados.
// BOLSO_FURADO (carga do destino): o ganho vem pela metade — e, se zerar, escapa.
export async function criarGanho(sessaoId, jogadorId, enigmaId, porta, opts = {}) {
    const r = await pool.query(
        `SELECT ${SQL_RECURSO} AS recurso, e.tipo,
                param('recurso_qtd', e.id, $2) AS qtd,
                param('recurso_mundo_div', e.id, $2) AS div
           FROM enigma e WHERE e.id = $1`, [enigmaId, sessaoId]);
    const e = r.rows[0];
    if (!e) return null;
    let qtd = Number(e.qtd) || 1;
    if (e.tipo === 'mundo') qtd = Math.max(1, Math.floor((Number(opts.pontos) || 0) / (Number(e.div) || 10)));
    if (opts.qtd != null) qtd = Number(opts.qtd);

    // já existe ganho desta porta? (retry, resposta dupla) -> não cria outro
    const ja = await pool.query(
        `SELECT 1 FROM ganho WHERE sessao_id = $1 AND jogador_id = $2 AND porta = $3`, [sessaoId, jogadorId, porta]);
    if (ja.rowCount) return null;

    let furado = false;
    if (await destino.gastarCarga(jogadorId, 'BOLSO_FURADO')) {
        furado = true;
        qtd = Math.floor(qtd / 2);
    }
    const ins = await pool.query(
        `INSERT INTO ganho (jogador_id, sessao_id, enigma_id, porta, recurso, qtd, furado, destino, dt_destino)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT DO NOTHING
         RETURNING id, recurso, qtd, furado, destino`,
        [jogadorId, sessaoId, enigmaId, porta, e.recurso, qtd, furado,
         qtd === 0 ? 'escapou' : null, qtd === 0 ? new Date() : null]);
    return ins.rows[0] || null;
}

export async function ganhosPendentes(jogadorId) {
    const r = await pool.query(
        `SELECT g.id, g.recurso, g.qtd, g.furado, g.porta, g.dt, s.codigo AS sala
           FROM ganho g LEFT JOIN sessao s ON s.id = g.sessao_id
          WHERE g.jogador_id = $1 AND g.destino IS NULL
          ORDER BY g.dt`, [jogadorId]);
    return r.rows;
}

// ── Obra atual ──────────────────────────────────────────────────────
async function obraAtual(client = pool) {
    return (await client.query(
        `SELECT * FROM obra WHERE praca = $1 AND dt_concluida IS NULL ORDER BY ordem, id LIMIT 1`, [PRACA])).rows[0] || null;
}

async function progressoDe(obraId, client = pool) {
    const r = await client.query(
        `SELECT recurso, SUM(qtd)::int AS qtd FROM obra_contribuicao WHERE obra_id = $1 GROUP BY recurso`, [obraId]);
    return Object.fromEntries(r.rows.map(x => [x.recurso, x.qtd]));
}

// Estado público da Praça (o que todos veem): obra atual, progresso,
// quem mais deu, obras prontas e os recursos (nomes/ícones).
export async function estadoPraca() {
    const [ob, prontas, recursos] = await Promise.all([
        obraAtual(),
        pool.query(`SELECT codigo, nome, descricao, dt_concluida FROM obra WHERE praca = $1 AND dt_concluida IS NOT NULL ORDER BY dt_concluida`, [PRACA]),
        pool.query(`SELECT codigo, nome, plural, icone FROM recurso ORDER BY codigo`),
    ]);
    let obra = null;
    if (ob) {
        const prog = await progressoDe(ob.id);
        const doadores = (await pool.query(
            `SELECT apelido, SUM(qtd)::int AS qtd FROM obra_contribuicao WHERE obra_id = $1
              GROUP BY apelido ORDER BY 2 DESC, MIN(dt) LIMIT 6`, [ob.id])).rows;
        obra = { codigo: ob.codigo, nome: ob.nome, descricao: ob.descricao, custo: ob.custo, progresso: prog, doadores };
    }
    let temp = null;
    try { temp = await temporada.resumoPraca(); } catch (err) { console.warn('[praca] temporada:', err.message); }
    return { obra, prontas: prontas.rows, recursos: recursos.rows, temporada: temp };
}

export async function recursosDe(jogadorId) {
    const r = await pool.query(`SELECT recurso, qtd FROM jogador_recurso WHERE jogador_id = $1 AND qtd > 0`, [jogadorId]);
    return Object.fromEntries(r.rows.map(x => [x.recurso, x.qtd]));
}

export async function loja() {
    return (await pool.query(`SELECT codigo, nome, descricao, custo FROM loja_item WHERE ativo = 'S' ORDER BY ordem, codigo`)).rows;
}

// ── Destinar um ganho ───────────────────────────────────────────────
// destino 'guardar' -> estoque pessoal; 'obra' -> obra atual (só o que ela
// ainda precisa daquele recurso). Tudo numa transação com o ganho travado:
// dois cliques não destinam o mesmo ganho duas vezes.
// Devolve { ok, destino, obraConcluida? } ou { erro }.
export async function destinar(sessaoId, jogadorId, apelido, ganhoId, para) {
    if (para !== 'guardar' && para !== 'obra') return { erro: 'destino' };
    const client = await pool.connect();
    let res, evento = null, g = null;
    try {
        await client.query('BEGIN');
        g = (await client.query(
            `SELECT * FROM ganho WHERE id = $1 AND jogador_id = $2 AND destino IS NULL FOR UPDATE`,
            [ganhoId, jogadorId])).rows[0];
        if (!g) { await client.query('ROLLBACK'); return { erro: 'ganho' }; }

        if (para === 'guardar') {
            await client.query(
                `INSERT INTO jogador_recurso (jogador_id, recurso, qtd) VALUES ($1, $2, $3)
                 ON CONFLICT (jogador_id, recurso) DO UPDATE SET qtd = jogador_recurso.qtd + EXCLUDED.qtd`,
                [jogadorId, g.recurso, g.qtd]);
            await client.query(`UPDATE ganho SET destino = 'guardou', dt_destino = now() WHERE id = $1`, [g.id]);
            evento = { tipoEvento: 'GUARDOU_RECURSO', valor: g.qtd, contexto: { recurso: g.recurso, qtd: g.qtd, porta: g.porta } };
            res = { ok: true, destino: 'guardou' };
        } else {
            // trava a obra: duas doações simultâneas não passam do custo
            await client.query(`SELECT pg_advisory_xact_lock(hashtext('obra:' || $1))`, [PRACA]);
            const ob = await obraAtual(client);
            if (!ob) { await client.query('ROLLBACK'); return { erro: 'sem_obra' }; }
            const prog = await progressoDe(ob.id, client);
            const falta = Math.max(0, (Number(ob.custo[g.recurso]) || 0) - (prog[g.recurso] || 0));
            if (falta <= 0) { await client.query('ROLLBACK'); return { erro: 'obra_nao_precisa' }; }
            const vai = Math.min(falta, g.qtd);
            const sobra = g.qtd - vai;   // o que a obra não precisava volta para o estoque pessoal
            await client.query(
                `INSERT INTO obra_contribuicao (obra_id, jogador_id, apelido, sessao_id, recurso, qtd)
                 VALUES ($1, $2, $3, $4, $5, $6)`, [ob.id, jogadorId, apelido, g.sessao_id, g.recurso, vai]);
            if (sobra > 0) {
                await client.query(
                    `INSERT INTO jogador_recurso (jogador_id, recurso, qtd) VALUES ($1, $2, $3)
                     ON CONFLICT (jogador_id, recurso) DO UPDATE SET qtd = jogador_recurso.qtd + EXCLUDED.qtd`,
                    [jogadorId, g.recurso, sobra]);
            }
            await client.query(`UPDATE ganho SET destino = 'obra', obra_id = $2, dt_destino = now() WHERE id = $1`, [g.id, ob.id]);
            evento = { tipoEvento: 'CONTRIBUIU_OBRA', valor: vai, contexto: { recurso: g.recurso, qtd: vai, obra: ob.nome, porta: g.porta } };
            prog[g.recurso] = (prog[g.recurso] || 0) + vai;
            const completa = Object.entries(ob.custo).every(([rec, n]) => (prog[rec] || 0) >= Number(n));
            res = { ok: true, destino: 'obra', qtd: vai, sobra };
            if (completa) {
                await client.query(`UPDATE obra SET dt_concluida = now() WHERE id = $1`, [ob.id]);
                await aplicarDesbloqueio(client, ob.desbloqueio);
                res.obraConcluida = { codigo: ob.codigo, nome: ob.nome, descricao: ob.descricao };
            }
        }
        await client.query('COMMIT');
        // o ato acontece na sala onde ele escolheu (ou, sem sala, na do ganho)
        const onde = sessaoId || g.sessao_id;
        if (evento && onde) destino.registrar(onde, { ...evento, ator: jogadorId });
        return res;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

// Desbloqueio de obra pronta. Dado interpretado aqui — nunca um peso solto no código.
async function aplicarDesbloqueio(client, desb) {
    if (!desb) return;
    const [tipo, ...resto] = String(desb).split(':');
    if (tipo === 'PARAM' && resto.length >= 2) {
        const valor = Number(resto[resto.length - 1]);
        const chave = resto.slice(0, -1).join(':');
        await client.query(
            `INSERT INTO parametro (escopo, escopo_id, chave, valor) VALUES ('global', NULL, $1, $2)
             ON CONFLICT (escopo, COALESCE(escopo_id, 0), chave) DO UPDATE SET valor = EXCLUDED.valor`, [chave, valor]);
    } else if (tipo === 'ATIVAR' && resto.length) {
        await client.query(`UPDATE enigma SET ativo = 'S' WHERE origem = $1`, [resto.join(':')]);
    } else {
        console.warn('[praca] desbloqueio desconhecido:', desb);
    }
}

// ── Loja: usos pessoais do que se guardou ───────────────────────────
// Desconta tudo numa transação (ou nada). Devolve { ok, efeito } ou { erro }.
// Quem aplica o efeito é o chamador (index.js), que sabe da sala e do socket.
export async function comprar(jogadorId, codigo) {
    const item = (await pool.query(`SELECT * FROM loja_item WHERE codigo = $1 AND ativo = 'S'`, [codigo])).rows[0];
    if (!item) return { erro: 'item' };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        for (const [rec, n] of Object.entries(item.custo)) {
            const r = await client.query(
                `UPDATE jogador_recurso SET qtd = qtd - $3 WHERE jogador_id = $1 AND recurso = $2 AND qtd >= $3`,
                [jogadorId, rec, Number(n)]);
            if (!r.rowCount) { await client.query('ROLLBACK'); return { erro: 'sem_recurso', falta: rec }; }
        }
        await client.query('COMMIT');
        return { ok: true, efeito: item.efeito, nome: item.nome, custo: item.custo };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}
