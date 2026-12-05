// Passeio visual no navegador real: duas contas, telas novas, erros de JS.
import { chromium } from 'playwright';
import { q, param, pool, sleep, BASE } from './lib.mjs';

import fs from 'node:fs';
const OUT = process.argv[2] || 'capturas';
fs.mkdirSync(OUT, { recursive: true });
// CHROME_PATH: use um Chrome/Chromium já instalado (senão: npx playwright install chromium)
const b = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const erros = [];
const sufixo = Date.now().toString(36);
let oks = 0, falhas = 0;
const ok = (c, m) => { if (c) { oks++; console.log('  ✓', m); } else { falhas++; console.log('  ✗ FALHOU:', m); } };

async function jogador(nome) {
    const ctx = await b.newContext({ viewport: { width: 980, height: 1400 } });
    const p = await ctx.newPage();
    p.on('pageerror', e => erros.push(`${nome} pageerror: ${e.message}`));
    p.on('console', m => { if (m.type() === 'error' && !/favicon|404/.test(m.text())) erros.push(`${nome} console: ${m.text()}`); });
    const email = `${nome.toLowerCase()}.${sufixo}@teste.local`;
    const r = await ctx.request.post(BASE + '/cadastro', { data: { email, senha: 'segredo123', apelido: nome } });
    if (!r.ok()) throw new Error('cadastro ' + r.status());
    const id = Number((await q(`SELECT id FROM jogador WHERE email=$1`, [email]))[0].id);
    return { p, ctx, nome, id };
}
const shot = (pl, nome) => pl.p.screenshot({ path: `${OUT}/${nome}.png`, fullPage: true });

console.log('== Passeio visual ==');
await param('destino_atraso_min_seg', 0); await param('destino_atraso_max_seg', 0);
await q(`UPDATE regra_destino SET peso = -12 WHERE codigo = 'NEGAR_AJUDA'`);

try {
    const A = await jogador('Ana'), B = await jogador('Bruno');

    // tela de entrada (logada) -> figura -> escolha de sala
    await A.p.goto(BASE + '/');
    await A.p.waitForSelector('#bloco-figura:not(.d-none)');
    ok(await A.p.isVisible('#aviso-memoria'), 'aviso de transparência na entrada');
    await A.p.click('#grade-avatares .tile-avatar >> nth=0');
    await A.p.click('#btn-continuar');
    await A.p.waitForSelector('#praca-escolha:not(.d-none)');
    await A.p.waitForSelector('#desafio:not(.d-none)');
    ok(await A.p.isVisible('#folego-info'), 'barra de fôlego na escolha de sala');
    ok((await A.p.textContent('#desafio-pergunta')).length > 5, 'desafio do dia aparece');
    await shot(A, 'v1_escolha');

    // cria a sala; Bruno entra pelo link
    await A.p.click('#btn-criar');
    await A.p.click('.btn-modo-jogo[data-modo=desafios]');
    await A.p.waitForSelector('#btn-iniciar:not([disabled])');
    const codigo = (await A.p.textContent('#rotulo-codigo')).trim();
    await B.p.goto(`${BASE}/sala/${codigo}`);
    await B.p.waitForSelector('#bloco-figura:not(.d-none)');
    await B.p.click('#grade-avatares .tile-avatar >> nth=1');
    await B.p.click('#btn-continuar');
    await B.p.waitForSelector('#tela-sala:not(.d-none)');
    await sleep(800);
    await A.p.click('#btn-iniciar');
    await A.p.waitForSelector('#hall:not(.d-none)');
    await B.p.waitForSelector('#hall:not(.d-none)');
    const sessaoId = Number((await q(`SELECT id FROM sessao WHERE codigo=$1`, [codigo]))[0].id);
    ok(await A.p.isVisible('#praca-painel'), 'painel da Praça na sala');

    // Ana resolve a porta 1 -> recurso na mão + convite de recado
    await A.p.click('#btn-prosseguir');
    await A.p.waitForSelector('#jogo-enigma:not(.d-none)');
    const r1 = (await q(`SELECT e.resposta FROM sessao_enigma se JOIN enigma e ON e.id=se.enigma_id WHERE se.sessao_id=$1 AND se.ordem=1`, [sessaoId]))[0].resposta;
    await A.p.fill('#jogo-resposta', r1);
    await A.p.press('#jogo-resposta', 'Enter');
    await A.p.waitForSelector('#hall:not(.d-none)');
    await A.p.waitForSelector('#praca-mao-box:not(.d-none)', { timeout: 5000 });
    await A.p.waitForSelector('#recado-oferta:not(.d-none)', { timeout: 5000 });
    ok(true, 'na mão + convite de recado aparecem no hall');
    await A.p.fill('#recado-texto', 'olhe para baixo');
    await A.p.click('#recado-enviar');
    await A.p.waitForSelector('#recado-aviso.text-success', { timeout: 5000 });
    ok(true, 'recado deixado pela tela');
    await shot(A, 'v2_hall_mao_recado');
    await A.p.click('#praca-mao .btn-outline-info');   // dar à obra
    await A.p.waitForSelector('#praca-mao-box.d-none', { state: 'attached', timeout: 5000 });
    ok(true, 'dar à obra esvazia a mão');

    // Bruno abre a porta 1 e vê o recado da Ana
    await B.p.click('#btn-prosseguir');
    await B.p.waitForSelector('#jogo-recados .recado', { timeout: 5000 });
    ok((await B.p.textContent('#jogo-recados')).includes('olhe para baixo'), 'Bruno vê o recado da Ana na porta');
    await shot(B, 'v3_recado_na_porta');

    // Bruno pede ajuda; Ana nega 3x -> recibo LUZ_FRIA e depois PORTA_EM_DUPLA
    await B.p.click('#jogo-pedir');
    await A.p.waitForSelector('.hall-acoes button[title^="Não ajudar"]', { timeout: 5000 });
    await A.p.click('.hall-acoes button[title^="Não ajudar"]');
    await sleep(400);
    await A.p.evaluate(() => socket.emit('nao_ajudar', { paraSocketId: [...document.querySelectorAll('.hall-jogador:not(.eu)')].length ? (estado.jogo.niveisLista.find(x => x.socketId !== socket.id)?.socketId) : null }));
    await A.p.waitForSelector('#recibo:not(.d-none)', { timeout: 10000 });
    const rec1 = await A.p.textContent('#recibo-corpo');
    ok(/esfriou/.test(rec1) && /negou ajuda a Bruno/.test(rec1), 'recibo na tela: "esfriou" por ter negado ajuda ao Bruno');
    ok(await A.p.evaluate(() => document.body.classList.contains('aura-fria')), 'aura fria aplicada ao ambiente');
    ok(!(await B.p.isVisible('#recibo')), 'Bruno não vê o recibo da Ana');
    await shot(A, 'v4_recibo');
    await A.p.click('#recibo-fechar');
    await A.p.fill('#campo-msg', 'já volto pra te ajudar');
    await A.p.press('#campo-msg', 'Enter');
    await sleep(300);
    await A.p.evaluate(() => socket.emit('nao_ajudar', { paraSocketId: estado.jogo.niveisLista.find(x => x.socketId !== socket.id)?.socketId }));
    await A.p.waitForSelector('#recibo:not(.d-none)', { timeout: 10000 });
    const rec2 = await A.p.textContent('#recibo-corpo');
    ok(/não vai abrir só com você/.test(rec2) && /já volto pra te ajudar/.test(rec2), 'recibo 2 traz a própria frase da Ana');
    await shot(A, 'v5_recibo_frase');
    await A.p.click('#recibo-fechar');

    // porta trancada: Ana clica na porta; Bruno (no hall) segura
    await B.p.click('#jogo-enigma .btn-voltar-hall');
    await B.p.waitForSelector('#hall:not(.d-none)');
    await A.p.click('#btn-prosseguir');
    await A.p.waitForSelector('#hall-tranca:not(.d-none)', { timeout: 5000 });
    ok(true, 'a porta da Ana está trancada (aviso no hall)');
    await B.p.waitForSelector('.hall-segurar', { timeout: 5000 });
    await shot(B, 'v6_segurar_porta');
    await B.p.click('.hall-segurar');
    await A.p.waitForSelector('#hall-tranca.d-none', { state: 'attached', timeout: 5000 });
    await A.p.click('#btn-prosseguir');
    await A.p.waitForSelector('#jogo-enigma:not(.d-none)', { timeout: 5000 });
    ok(true, 'Bruno segurou e Ana entrou');

    // eco e passagem livre na tela
    await q(`INSERT INTO jogador_efeito (jogador_id, efeito_codigo, cargas) VALUES ($1,'ECO',1),($1,'PASSAGEM_LIVRE',1)
             ON CONFLICT (jogador_id, efeito_codigo) DO UPDATE SET cargas = 1`, [A.id]);
    await A.p.evaluate(() => socket.emit('ouvir_eco', {}));   // força refresh das cargas
    await sleep(600);
    await q(`UPDATE jogador_efeito SET cargas = 1 WHERE jogador_id=$1 AND efeito_codigo='ECO'`, [A.id]);
    await A.p.evaluate(() => socket.emit('voltar_hall'));
    await A.p.waitForSelector('#hall:not(.d-none)');
    await A.p.reload();
    await A.p.waitForSelector('#hall:not(.d-none), #jogo-enigma:not(.d-none)', { timeout: 10000 });
    if (await A.p.isVisible('#hall')) await A.p.click('#btn-prosseguir');
    await A.p.waitForSelector('#jogo-eco:not(.d-none)', { timeout: 5000 });
    await A.p.click('#jogo-eco');
    await A.p.waitForSelector('#jogo-aviso.text-info', { timeout: 5000 });
    ok(/Um eco/.test(await A.p.textContent('#jogo-aviso')), 'botão de eco mostra a pista');
    await shot(A, 'v7_eco_passagem');
    await A.p.click('#jogo-passagem');
    await A.p.waitForSelector('#hall:not(.d-none)', { timeout: 5000 });
    ok((await A.p.textContent('#hall-porta-num')).includes('3'), 'passagem livre levou ao hall da porta 3');

    // revezamento (ativo desde a Pista): leva os dois para a porta do revezamento
    const ordRv = (await q(`SELECT se.ordem FROM sessao_enigma se JOIN enigma e ON e.id=se.enigma_id WHERE se.sessao_id=$1 AND e.tipo='revezamento'`, [sessaoId]))[0]?.ordem;
    if (ordRv) {
        await q(`UPDATE partida_jogador SET porta=$2 WHERE sessao_id=$1`, [sessaoId, ordRv]);
        await A.p.reload();
        await A.p.waitForSelector('#hall:not(.d-none)', { timeout: 10000 });
        await A.p.click('#btn-prosseguir');
        await A.p.waitForSelector('#jogo-revez:not(.d-none)', { timeout: 5000 });
        await A.p.waitForSelector('#revez-pegar:not(.d-none)');
        await A.p.click('#revez-pegar');
        await A.p.waitForSelector('#jogo-revez-iframe:not(.d-none)', { timeout: 5000 });
        await sleep(1500);
        ok(true, 'revezamento: pegou o bastão e o jogo abriu');
        await shot(A, 'v8_revezamento');
        await A.p.click('#jogo-revez .btn-voltar-hall');
        await A.p.waitForSelector('#hall:not(.d-none)');
    } else ok(false, 'sala sem revezamento (a Pista não estava pronta?)');

    // doença na sala (admin) e cura pela doação
    const adm = await b.newContext(); const ap = await adm.newPage();
    await ap.goto(BASE + '/admin/entrar'); await ap.fill('input[name=usuario]', 'admin'); await ap.fill('input[name=senha]', process.env.JV_TESTE_ADMIN_SENHA || 'teste');
    await ap.click('button'); await ap.waitForURL(/\/admin$/);
    await q(`UPDATE partida_jogador SET porta=1, energia=60, dt_fim=NULL WHERE sessao_id=$1`, [sessaoId]);
    await ap.goto(BASE + '/admin/pular');
    await ap.click(`form[action="/admin/catastrofe"]:has(input[value="${sessaoId}"]):has(input[value="doenca_sala"]) button`);
    await sleep(1500);
    const doenteA = await A.p.evaluate(() => estado.jogo.niveisLista.find(x => x.doente)?.nome);
    ok(!!doenteA, `${doenteA} adoeceu e a sala vê`);
    await shot(A, 'v9_doenca_sala');
    await ap.screenshot({ path: `${OUT}/v10_admin_pular.png`, fullPage: true });

    // Mundo: entra e mostra o painel com o botão de legado
    const pm = (await q(`SELECT se.ordem FROM sessao_enigma se JOIN enigma e ON e.id=se.enigma_id WHERE se.sessao_id=$1 AND e.tipo='mundo'`, [sessaoId]))[0].ordem;
    await q(`UPDATE partida_jogador SET porta=$2 WHERE sessao_id=$1 AND jogador_id=$3`, [sessaoId, pm, A.id]);
    await A.p.reload();
    await A.p.waitForSelector('#hall:not(.d-none)', { timeout: 10000 });
    await A.p.click('#btn-prosseguir');
    await A.p.waitForSelector('#jogo-mundo:not(.d-none)', { timeout: 8000 });
    await A.p.click('button:has-text("Começar")');
    await sleep(2500);
    ok(await A.p.isVisible('#mundo-btn-legar'), 'Mundo: botão "Deixar para a próxima equipe"');
    await ap.goto(BASE + '/admin/pular');
    await ap.click(`form[action="/admin/catastrofe"]:has(input[value="${sessaoId}"]):has(input[value="terremoto"]) button`);
    await sleep(1500);
    ok(/TERREMOTO/.test(await A.p.textContent('#mundo-aviso')), 'aviso de terremoto no Mundo');
    await shot(A, 'v11_mundo_terremoto');
} catch (err) {
    falhas++; console.log('  ✗ ERRO:', err.message);
} finally {
    await q(`UPDATE regra_destino SET peso = -6 WHERE codigo = 'NEGAR_AJUDA'`);
    await param('destino_atraso_min_seg', 20); await param('destino_atraso_max_seg', 150);
}
console.log('\nerros de JS no navegador:', erros.length ? erros : 'nenhum');
console.log(`passeio visual: ${oks} ok, ${falhas + erros.length} falha(s)`);
await b.close(); await pool.end();
