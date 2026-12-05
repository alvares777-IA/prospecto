// O solo que ainda é social:
//   - RECADOS NAS PORTAS: quem já passou por uma porta deixa um recado para
//     quem vier depois — de qualquer sala, em qualquer dia. Quem lê marca
//     "ajudou" ou "enganou", e isso vai para o destino de QUEM ESCREVEU.
//   - DESAFIO DO DIA: o mesmo enigma para todos hoje; quem acerta ganha uma
//     chave "na mão" e entra na lista do dia.
// Quantos recados aparecem, quando um some, quantas tentativas: `parametro`.

import { pool } from './db.js';
import * as destino from './destino.js';
import { confere, contemResposta } from './jogo.js';

const paramG = async (chave, padrao) => {
    const v = (await pool.query(`SELECT param($1, NULL, NULL) AS v`, [chave])).rows[0].v;
    return v == null ? padrao : Number(v);
};

async function enigmaDaPorta(sessaoId, ordem) {
    const r = await pool.query(
        `SELECT e.id, e.tipo, e.resposta FROM sessao_enigma se JOIN enigma e ON e.id = se.enigma_id
          WHERE se.sessao_id = $1 AND se.ordem = $2`, [sessaoId, ordem]);
    return r.rows[0] || null;
}

// Já tentou este enigma alguma vez (em qualquer sala)? Só quem jogou vota.
async function tentou(jogadorId, enigmaId, soCerta = false) {
    const r = await pool.query(
        `SELECT 1 FROM tentativa WHERE jogador_id = $1 AND enigma_id = $2
            ${soCerta ? `AND correta AND resposta IS DISTINCT FROM '[passagem]'` : ''} LIMIT 1`,
        [jogadorId, enigmaId]);
    return r.rowCount > 0;
}

// ── Recados ─────────────────────────────────────────────────────────
export async function recadosDaPorta(sessaoId, jogadorId, ordem) {
    const en = await enigmaDaPorta(sessaoId, ordem);
    if (!en || en.tipo === 'mundo') return { ordem, recados: [] };
    const max = await paramG('recado_max_visiveis', 3);
    const r = await pool.query(
        `SELECT r.id, r.apelido, r.texto, r.ajudou, r.enganou, v.voto AS meu_voto
           FROM recado r
           LEFT JOIN recado_voto v ON v.recado_id = r.id AND v.jogador_id = $2
          WHERE r.enigma_id = $1 AND NOT r.oculto AND r.jogador_id IS DISTINCT FROM $2
          ORDER BY (r.ajudou - r.enganou) DESC, r.dt DESC
          LIMIT $3`, [en.id, jogadorId, max]);
    const meu = (await pool.query(`SELECT texto FROM recado WHERE enigma_id = $1 AND jogador_id = $2`, [en.id, jogadorId])).rows[0];
    return { ordem, recados: r.rows, meu: meu?.texto || null };
}

// Deixa um recado numa porta já RESOLVIDA por quem escreve. Sem a resposta
// dentro (o recado é pista, não gabarito). Um por pessoa por porta.
export async function deixarRecado(sessaoId, jogadorId, apelido, ordem, texto) {
    const t = String(texto || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    if (t.length < 3) return { erro: 'curto' };
    const en = await enigmaDaPorta(sessaoId, ordem);
    if (!en || en.tipo === 'mundo') return { erro: 'porta' };
    if (!(await tentou(jogadorId, en.id, true))) return { erro: 'nao_resolveu' };
    if (en.tipo !== 'jogo' && contemResposta(t, en.resposta)) return { erro: 'tem_resposta' };
    const r = await pool.query(
        `INSERT INTO recado (enigma_id, jogador_id, apelido, texto, sessao_id) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT DO NOTHING RETURNING id`, [en.id, jogadorId, apelido, t, sessaoId]);
    if (!r.rowCount) return { erro: 'ja_deixou' };
    destino.registrar(sessaoId, { tipoEvento: 'DEIXOU_RECADO', ator: jogadorId, semFrase: true,
        contexto: { porta: ordem, frase: t } });
    return { ok: true, id: r.rows[0].id };
}

// Voto de quem leu. Vai para o destino de QUEM ESCREVEU (ator = autor),
// com as palavras dele no recibo. Recado que engana demais some.
export async function votarRecado(sessaoId, jogadorId, recadoId, voto) {
    const v = voto > 0 ? 1 : -1;
    const rec = (await pool.query(`SELECT * FROM recado WHERE id = $1`, [recadoId])).rows[0];
    if (!rec || rec.oculto) return { erro: 'recado' };
    if (rec.jogador_id && Number(rec.jogador_id) === Number(jogadorId)) return { erro: 'proprio' };
    if (!(await tentou(jogadorId, rec.enigma_id))) return { erro: 'nao_jogou' };
    const ins = await pool.query(
        `INSERT INTO recado_voto (recado_id, jogador_id, voto) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [recadoId, jogadorId, v]);
    if (!ins.rowCount) return { erro: 'ja_votou' };
    const limite = await paramG('recado_ocultar_enganou', 3);
    const up = await pool.query(
        `UPDATE recado SET ajudou = ajudou + $2, enganou = enganou + $3,
                oculto = (enganou + $3) >= $4 AND (enganou + $3) > (ajudou + $2)
          WHERE id = $1 RETURNING ajudou, enganou, oculto`,
        [recadoId, v > 0 ? 1 : 0, v < 0 ? 1 : 0, limite]);
    if (rec.jogador_id) {
        destino.registrar(sessaoId, {
            tipoEvento: v > 0 ? 'RECADO_AJUDOU' : 'RECADO_ENGANOU',
            ator: Number(rec.jogador_id), alvo: jogadorId, semFrase: true,
            contexto: { frase: rec.texto },
        });
    }
    return { ok: true, ...up.rows[0] };
}

// ── Desafio do dia ──────────────────────────────────────────────────
async function desafioDeHoje() {
    await pool.query(
        `INSERT INTO desafio_dia (dia, enigma_id)
         SELECT current_date, id FROM enigma
          WHERE ativo = 'S' AND tipo = 'texto'
          ORDER BY md5(id::text || current_date::text) LIMIT 1
         ON CONFLICT (dia) DO NOTHING`);
    const r = await pool.query(
        `SELECT d.dia, e.id AS enigma_id, e.pergunta, e.nivel, e.resposta, e.tipo
           FROM desafio_dia d JOIN enigma e ON e.id = d.enigma_id WHERE d.dia = current_date`);
    return r.rows[0] || null;
}

export async function desafio(jogadorId) {
    const d = await desafioDeHoje();
    if (!d) return null;
    const [meu, ranking, total, max] = await Promise.all([
        pool.query(`SELECT tentativas, dt_acerto FROM desafio_tentativa WHERE dia = $1 AND jogador_id = $2`, [d.dia, jogadorId]),
        pool.query(
            `SELECT j.apelido, t.tentativas, t.dt_acerto FROM desafio_tentativa t JOIN jogador j ON j.id = t.jogador_id
              WHERE t.dia = $1 AND t.dt_acerto IS NOT NULL ORDER BY t.dt_acerto LIMIT 10`, [d.dia]),
        pool.query(`SELECT count(*) FILTER (WHERE dt_acerto IS NOT NULL)::int AS acertaram, count(*)::int AS tentaram
                      FROM desafio_tentativa WHERE dia = $1`, [d.dia]),
        paramG('desafio_max_tentativas', 5),
    ]);
    const m = meu.rows[0];
    return {
        dia: d.dia, pergunta: d.pergunta, nivel: d.nivel,
        tentativas: m?.tentativas || 0, maxTentativas: max, acertou: !!m?.dt_acerto,
        ranking: ranking.rows.map(x => ({ apelido: x.apelido, tentativas: x.tentativas, hora: x.dt_acerto })),
        ...total.rows[0],
    };
}

export async function responderDesafio(jogadorId, resposta) {
    const d = await desafioDeHoje();
    if (!d) return { erro: 'sem_desafio' };
    const max = await paramG('desafio_max_tentativas', 5);
    // conta a tentativa de forma atômica e só se ainda pode (e ainda não acertou)
    const t = await pool.query(
        `INSERT INTO desafio_tentativa (dia, jogador_id, tentativas) VALUES ($1, $2, 1)
         ON CONFLICT (dia, jogador_id) DO UPDATE SET tentativas = desafio_tentativa.tentativas + 1
          WHERE desafio_tentativa.dt_acerto IS NULL AND desafio_tentativa.tentativas < $3
         RETURNING tentativas`, [d.dia, jogadorId, max]);
    if (!t.rowCount) return { erro: 'esgotou' };
    const acertou = confere(d.tipo, String(resposta || '').slice(0, 120), d.resposta);
    if (!acertou) return { correta: false, tentativas: t.rows[0].tentativas, maxTentativas: max };
    const marcou = await pool.query(
        `UPDATE desafio_tentativa SET dt_acerto = now() WHERE dia = $1 AND jogador_id = $2 AND dt_acerto IS NULL`,
        [d.dia, jogadorId]);
    if (marcou.rowCount) {
        const qtd = await paramG('desafio_recompensa', 1);
        await pool.query(
            `INSERT INTO ganho (jogador_id, enigma_id, recurso, qtd) VALUES ($1, $2, 'chave', $3)`,
            [jogadorId, d.enigma_id, qtd]);
    }
    return { correta: true, tentativas: t.rows[0].tentativas };
}
