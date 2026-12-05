// Cliente da Praça: ganhos "na mão" (guardar ou dar à obra), a obra coletiva,
// os recursos guardados e a loja de usos pessoais.
// Só desenha e manda intenção — quem decide quanto vale, quanto falta e se
// pode comprar é o servidor.

const Praca = (() => {
    let socket = null;
    let recursos = {};        // codigo -> { nome, plural, icone }
    let ultimo = null;        // último pacote 'praca'

    const ic = cod => recursos[cod]?.icone || '•';
    const nomeQtd = (cod, n) => `${n} ${n === 1 ? (recursos[cod]?.nome || cod) : (recursos[cod]?.plural || cod)}`;
    const custoTxt = custo => Object.entries(custo || {}).map(([r, n]) => `${ic(r)}${n}`).join(' ');

    function guardarRecursos(lista) {
        for (const r of lista || []) recursos[r.codigo] = r;
    }

    // Obra atual + obras prontas (usado na sala e na tela de escolha).
    function htmlObra($alvo, p, { compacto = false } = {}) {
        $alvo.empty();
        guardarRecursos(p.recursos);
        if (p.prontas?.length) {
            const $pr = $('<div class="praca-prontas small mb-2">').appendTo($alvo);
            $('<span class="text-secondary">').text('Já de pé: ').appendTo($pr);
            for (const o of p.prontas) $('<span class="badge text-bg-success me-1">').attr('title', o.descricao).text('🏛️ ' + o.nome).appendTo($pr);
        }
        if (p.temporada) {
            const t = p.temporada;
            const dias = Math.max(0, Math.ceil((new Date(t.fim) - Date.now()) / 86400000));
            const $t = $('<div class="small text-secondary mb-2">').appendTo($alvo);
            $t.text(`Temporada ${t.numero} do Mundo — mesmo mapa para todas as salas, por mais ${dias} dia(s).`
                + (t.legadoAgora ? ` Há ${t.legadoAgora} item(ns) deixados para a próxima equipe.` : ''));
            if (t.lembrados?.length) {
                $('<div class="small mb-2">').text(`Lembrados da temporada ${t.anterior}: `
                    + t.lembrados.map(x => `${x.apelido} (${x.qtd})`).join(', ') + ' — deixaram para quem viesse depois.').appendTo($alvo);
            }
        }
        if (!p.obra) {
            $('<p class="small mb-0">').text('Todas as obras da Praça estão de pé — por enquanto.').appendTo($alvo);
            return;
        }
        const o = p.obra;
        $('<div class="fw-semibold">').text(`🏗️ ${o.nome}`).appendTo($alvo);
        if (!compacto) $('<p class="small text-secondary mb-2">').text(o.descricao).appendTo($alvo);
        for (const [rec, n] of Object.entries(o.custo)) {
            const tem = o.progresso?.[rec] || 0;
            const pct = Math.min(100, Math.round(tem / Number(n) * 100));
            const $l = $('<div class="praca-linha small">').appendTo($alvo);
            $('<span class="praca-rot">').text(`${ic(rec)} ${tem}/${n}`).appendTo($l);
            $('<div class="progress flex-grow-1" style="height:7px">')
                .append($('<div class="progress-bar bg-info">').css('width', pct + '%')).appendTo($l);
        }
        if (o.doadores?.length) {
            $('<p class="small text-secondary mt-2 mb-0">')
                .text('Quem mais ajudou: ' + o.doadores.map(d => `${d.apelido} (${d.qtd})`).join(', ')).appendTo($alvo);
        }
    }

    function render(p) {
        ultimo = p;
        guardarRecursos(p.praca?.recursos);
        $('#praca-painel').removeClass('d-none');

        // na mão
        const $m = $('#praca-mao').empty();
        const pend = p.ganhos || [];
        $('#praca-mao-box').toggleClass('d-none', !pend.length);
        const precisa = rec => {
            const o = p.praca?.obra;
            return !!o && (Number(o.custo[rec]) || 0) > (o.progresso?.[rec] || 0);
        };
        for (const g of pend) {
            const $g = $('<div class="praca-ganho">').appendTo($m);
            $('<span class="me-2">').text(`${ic(g.recurso)} ${nomeQtd(g.recurso, g.qtd)}`
                + (g.furado ? ' (metade escapou)' : '') + (g.porta ? ` · porta ${g.porta}` : '')).appendTo($g);
            $('<button class="btn btn-sm btn-outline-light py-0 me-1" type="button">').text('Guardar para mim')
                .on('click', () => socket.emit('destinar_ganho', { id: g.id, destino: 'guardar' })).appendTo($g);
            const $o = $('<button class="btn btn-sm btn-outline-info py-0" type="button">').text('Dar à obra')
                .on('click', () => socket.emit('destinar_ganho', { id: g.id, destino: 'obra' })).appendTo($g);
            if (!precisa(g.recurso)) $o.prop('disabled', true).attr('title', 'A obra não precisa disto agora');
        }

        // obra
        htmlObra($('#praca-obra'), p.praca || {});

        // meus recursos
        const meus = Object.entries(p.recursos || {});
        $('#praca-meus').text(meus.length ? meus.map(([r, n]) => `${ic(r)} ${n}`).join('   ') : 'nada guardado ainda');

        // loja
        const $l = $('#praca-loja').empty();
        for (const it of p.loja || []) {
            const pode = Object.entries(it.custo).every(([r, n]) => (p.recursos?.[r] || 0) >= Number(n));
            $('<button class="btn btn-sm btn-outline-secondary me-1 mb-1" type="button">')
                .text(`${it.nome} (${custoTxt(it.custo)})`).attr('title', it.descricao).prop('disabled', !pode)
                .on('click', () => socket.emit('comprar', { codigo: it.codigo })).appendTo($l);
        }
    }

    function ligar(s) {
        socket = s;
        socket.on('praca', render);
        socket.on('praca_publica', estadoPraca => {
            if (!ultimo) return;
            render({ ...ultimo, praca: estadoPraca });
        });
        socket.on('praca_aviso', ({ erro, ok, texto, falta }) => {
            const msg = ok ? texto
                : erro === 'obra_nao_precisa' ? 'A obra já tem o bastante disto — guarde para você.'
                : erro === 'sem_obra' ? 'Não há obra em andamento.'
                : erro === 'sem_recurso' ? `Falta ${recursos[falta]?.plural || 'recurso'} para isso.`
                : 'Não deu agora.';
            $('#praca-aviso').toggleClass('text-danger', !ok).toggleClass('text-success', !!ok).text(msg);
            setTimeout(() => $('#praca-aviso').text(''), 4000);
        });
        socket.on('obra_concluida', ({ nome, descricao, ultimo: quem }) => {
            if (typeof feed === 'function') feed(`🏛️ A obra "${nome}" ficou pronta! (a última peça veio de ${quem})`);
            $('#praca-festa').removeClass('d-none').text(`🏛️ ${nome} ficou pronta — ${descricao}`);
            setTimeout(() => $('#praca-festa').addClass('d-none'), 12000);
            try { typeof somRecebido === 'function' && somRecebido(); } catch (err) { /* sem áudio */ }
        });
    }

    // Tela de escolha de sala: a Praça só para ver (sem socket ainda).
    async function carregarPublica() {
        try {
            const p = await (await fetch('/praca')).json();
            $('#praca-escolha').removeClass('d-none');
            htmlObra($('#praca-escolha-obra'), p, { compacto: false });
        } catch (err) { /* sem praça: a tela segue */ }
    }

    return { ligar, carregarPublica };
})();
