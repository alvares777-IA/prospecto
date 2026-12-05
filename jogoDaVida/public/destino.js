// Cliente do destino: recibo, aura e cargas.
// O servidor manda CÓDIGOS opacos (LUZ_FRIA, ECO...) e FATOS (tipo do ato,
// com quem, quando, a frase dita). Aqui só se decide como isso APARECE.
// Nenhuma regra, peso ou limiar passa por este arquivo.

const Destino = (() => {
    let socket = null;
    let cargas = {};
    let aura = [];
    let trancado = null;          // { porta, podeForcar, esperaSeg, custoForcar } quando a MINHA porta está trancada
    const trancados = {};         // socketId -> { nome, custoSegurar } (outros jogadores trancados)

    // Como cada efeito aparece para quem o recebe.
    const EFEITOS = {
        LUZ_QUENTE:     { icone: '☀️', texto: 'A luz em volta de você ficou mais quente.' },
        LUZ_FRIA:       { icone: '❄️', texto: 'O ambiente em volta de você esfriou.' },
        PASSAGEM_LIVRE: { icone: '✨', texto: 'Uma porta vai se abrir para você sem pedir nada em troca. Use quando quiser: "Atravessar", dentro de uma porta.' },
        ECO:            { icone: '🔔', texto: 'Você vai ouvir um eco: uma pista de um enigma. Use quando quiser: "Ouvir o eco", dentro de um enigma.' },
        FOLEGO_EXTRA:   { icone: '🌬️', texto: 'Seu fôlego voltou um pouco.' },
        PORTA_EM_DUPLA: { icone: '🚪', texto: 'A próxima porta não vai abrir só com você.' },
        BOLSO_FURADO:   { icone: '🕳️', texto: 'O próximo ganho que você receber vai escapar pela metade.' },
    };

    // Como cada ato é contado de volta (a frase é sempre na 2ª pessoa: o
    // recibo só aparece para quem agiu).
    const quem = a => a.alvo || 'alguém';
    const ATOS = {
        DEU_RESPOSTA:     a => `você deu a resposta a ${quem(a)}`,
        OFERECEU_AJUDA:   a => `você ofereceu ajuda a ${quem(a)}`,
        NEGOU_AJUDA:      a => `você negou ajuda a ${quem(a)} e ficou com a energia que ${quem(a)} gastou pedindo`,
        DOOU_ENERGIA:     a => `você doou energia a ${quem(a)}`,
        AJUDA_REERGUER:   a => a.como === 'energia' ? `você trouxe ${quem(a)} de volta quando estava sem energia` : `você tirou ${quem(a)} de um buraco`,
        DESISTIU_ORGULHO: () => 'você pagou ao jogo pela resposta, com alguém à frente a quem podia perguntar',
        SPOILER_CHAT:     () => 'você pôs a resposta de um enigma no mural',
        SEGUROU_PORTA:    a => `você segurou a porta para ${quem(a)}`,
        DOOU_ITEM:        a => `você deu ${a.qtd ?? ''} ${a.item ?? 'itens'} a ${quem(a)}`,
        ALIMENTOU:        a => `você alimentou ${quem(a)}, que tinha desmaiado`,
        DEPOSITOU_BAU:    () => 'você guardou o que era seu no baú da equipe',
        SAQUEOU_BAU:      () => 'você tirou do baú da equipe mais do que tinha posto',
        ROUBOU_BLOCO:     a => `você levou o bloco que ${quem(a)} estava minerando`,
        RECUSOU:          a => `você recusou o socorro que ${quem(a)} pediu`,
        IGNOROU:          a => `você deixou sem resposta o socorro que ${quem(a)} pediu`,
        CUMPRIU_PACTO:    a => `você prometeu socorro a ${quem(a)} e foi`,
        TENTOU_CUMPRIR:   a => `você correu para socorrer ${quem(a)}`,
        ROMPEU_PACTO:     a => `você prometeu socorro a ${quem(a)} e não foi`,
        PROTEGEU_ALIADO:  a => `você defendeu ${quem(a)} de um ${a.adversario || 'adversário'}`,
        CONTRIBUIU_OBRA:  a => `você entregou ${a.qtd ?? ''} ${a.recurso ?? ''} à obra da Praça`,
        GUARDOU_RECURSO:  a => `você guardou para si ${a.qtd ?? ''} ${a.recurso ?? ''}`,
        RECADO_AJUDOU:    a => `um recado seu numa porta ajudou ${quem(a)}`,
        RECADO_ENGANOU:   a => `um recado seu numa porta enganou ${quem(a)}`,
        CARREGOU_EQUIPE:  () => 'você correu pela equipe no revezamento',
        CUIDOU_DOENTE:    a => `você cuidou de ${quem(a)}, que tinha adoecido`,
        DEIXOU_LEGADO:    a => `você deixou ${a.qtd ?? ''} ${a.item ?? 'itens'} para quem viesse depois`,
    };

    function ha(dt) {
        const s = Math.max(0, Math.round((Date.now() - new Date(dt).getTime()) / 1000));
        if (s < 60) return 'agora há pouco';
        const m = Math.round(s / 60);
        if (m < 60) return `há ${m} min`;
        const h = Math.round(m / 60);
        if (h < 48) return `há ${h} h`;
        return `há ${Math.round(h / 24)} dias`;
    }

    function linhaAto(a) {
        const f = ATOS[a.tipo];
        const $li = $('<li class="mb-2">');
        $('<span class="text-secondary">').text(ha(a.dt) + (a.porta ? `, na porta ${a.porta}` : '') + ', ').appendTo($li);
        $('<span>').text(f ? f(a) : 'você fez algo').appendTo($li);
        if (a.frase) {
            $('<div class="recibo-frase">').text(`você tinha escrito: “${a.frase}”`).appendTo($li);
        }
        return $li;
    }

    function mostrarRecibo({ efeito, recibo }) {
        const e = EFEITOS[efeito] || { icone: '•', texto: 'Algo mudou.' };
        const $c = $('#recibo-corpo').empty();
        $('<p class="recibo-efeito">').text(`${e.icone} ${e.texto}`).appendTo($c);
        if (recibo?.ato) {
            $('<p class="mb-1 text-secondary small">').text('Por causa disto:').appendTo($c);
            $('<ul class="list-unstyled mb-2">').append(linhaAto(recibo.ato)).appendTo($c);
            if (recibo.antes?.length) {
                $('<p class="mb-1 text-secondary small">').text('E antes disso:').appendTo($c);
                const $ul = $('<ul class="list-unstyled small mb-0">').appendTo($c);
                // atos iguais (mesmo tipo, mesma pessoa, mesma porta) viram uma linha "N vezes"
                const grupos = [];
                for (const a of recibo.antes) {
                    const g = grupos.find(x => x.a.tipo === a.tipo && x.a.alvo === a.alvo && x.a.porta === a.porta && !a.frase && !x.a.frase);
                    if (g) g.n++; else grupos.push({ a, n: 1 });
                }
                for (const g of grupos) {
                    const $li = linhaAto(g.a);
                    if (g.n > 1) $('<span class="text-secondary">').text(` (${g.n} vezes)`).appendTo($li);
                    $ul.append($li);
                }
            }
        }
        $('#recibo').removeClass('d-none');
        try { typeof somRecebido === 'function' && somRecebido(); } catch (err) { /* sem áudio */ }
    }

    function aplicarAura(lista) {
        aura = lista || [];
        document.body.classList.toggle('aura-quente', aura.includes('LUZ_QUENTE'));
        document.body.classList.toggle('aura-fria', aura.includes('LUZ_FRIA'));
    }

    function aplicarCargas(c) {
        cargas = c || {};
        const p = cargas.PASSAGEM_LIVRE || 0, e = cargas.ECO || 0;
        $('#jogo-passagem').toggleClass('d-none', !p).text(`✨ Atravessar sem o enigma (${p})`);
        $('.btn-eco').toggleClass('d-none', !e).text(`🔔 Ouvir o eco (${e})`);
        const chips = [];
        if (p) chips.push(`✨×${p}`);
        if (e) chips.push(`🔔×${e}`);
        if (cargas.PORTA_EM_DUPLA) chips.push('🚪');
        if (cargas.BOLSO_FURADO) chips.push('🕳️');
        $('#destino-cargas').text(chips.join(' ')).toggleClass('d-none', !chips.length);
    }

    function aplicarEstado(d) {
        if (!d) return;
        if (d.aura) aplicarAura(d.aura);
        if (d.cargas) aplicarCargas(d.cargas);
    }

    function mostrarTranca() {
        const $t = $('#hall-tranca');
        if (!trancado) { $t.addClass('d-none'); return; }
        $t.removeClass('d-none');
        $('#hall-tranca-texto').text(`A porta ${trancado.porta} não abre só com você. Alguém da sala pode segurá-la.`);
        const $b = $('#hall-forcar').text(`Forçar sozinho (-${Math.round(trancado.custoForcar || 0)}%)`);
        if (trancado.podeForcar) {
            $b.prop('disabled', false).attr('title', '');
        } else {
            $b.prop('disabled', true).attr('title', `espere ${trancado.esperaSeg}s — talvez alguém segure`);
            $b.text(`Forçar sozinho (em ${trancado.esperaSeg}s)`);
            clearTimeout(mostrarTranca._t);
            mostrarTranca._t = setTimeout(() => {
                if (trancado && !trancado.podeForcar) { trancado.esperaSeg = Math.max(0, trancado.esperaSeg - 1); if (!trancado.esperaSeg) trancado.podeForcar = true; mostrarTranca(); }
            }, 1000);
        }
    }

    function ligar(s) {
        socket = s;
        socket.on('destino_estado', aplicarEstado);
        socket.on('destino', d => { aplicarEstado(d); mostrarRecibo(d); });
        socket.on('eco', ({ pista }) => {
            const $alvo = $('#jogo-fase').hasClass('d-none') ? $('#jogo-aviso') : $('#jogo-fase-aviso');
            $alvo.removeClass('text-danger').addClass('text-info').text(`🔔 Um eco: “${pista}”`);
        });
        socket.on('efeito_negado', ({ efeito, motivo }) => {
            const msg = motivo === 'sem_energia' ? 'Energia insuficiente para isso.'
                : motivo === 'nao_cabe' ? 'Isso não serve nesta porta.'
                : motivo === 'sem_carga' ? 'Você não tem mais isso.' : 'Agora não dá.';
            const $alvo = $('#jogo-fase').hasClass('d-none') ? $('#jogo-aviso') : $('#jogo-fase-aviso');
            $alvo.removeClass('text-success text-info').addClass('text-danger').text(msg);
            if (efeito === 'FORCAR' || efeito === 'SEGURAR') $('#hall-tranca-aviso').text(msg);
        });
        socket.on('porta_trancada', d => { trancado = d; mostrarTranca(); });
        socket.on('porta_liberada', ({ por }) => {
            trancado = null; mostrarTranca();
            if (typeof feed === 'function') feed(por ? `${por} segurou a porta para você` : 'a porta cedeu');
            try { typeof somRecebido === 'function' && somRecebido(); } catch (err) { /* sem áudio */ }
        });
        socket.on('tranca', ({ socketId, nome, trancado: t, custoSegurar }) => {
            if (socketId === socket.id) { if (!t) { trancado = null; mostrarTranca(); } return; }
            if (t) trancados[socketId] = { nome, custoSegurar }; else delete trancados[socketId];
            if (typeof renderRosters === 'function') renderRosters();
        });
        socket.on('feed', ({ texto }) => typeof feed === 'function' && feed(texto));
        socket.on('hall', () => { /* voltou ao hall: a tranca continua até alguém segurar */ mostrarTranca(); });

        $('#jogo-passagem').on('click', () => socket.emit('usar_passagem'));
        $(document).on('click', '.btn-eco', () => {
            const fase = !$('#jogo-fase').hasClass('d-none');
            socket.emit('ouvir_eco', fase ? { ordem: estado.jogo.fase.ordemAberta } : {});
        });
        $('#hall-forcar').on('click', () => socket.emit('forcar_porta'));
        $('#recibo-fechar').on('click', () => $('#recibo').addClass('d-none'));
    }

    return {
        ligar,
        // para o hall (app.js): quem está trancado e quanto custa segurar
        trancadoInfo: socketId => trancados[socketId] || null,
        segurar: socketId => socket && socket.emit('segurar_porta', { paraSocketId: socketId }),
    };
})();
