// Cliente do "solo que ainda é social": recados nas portas e desafio do dia.
// Só desenha e manda intenção. Quem decide se pode deixar recado, se ele
// tem a resposta dentro, se o voto vale e se o desafio acertou é o servidor.

const Comunidade = (() => {
    let socket = null;
    let ofertaOrdem = null;   // porta resolvida agora, que aceita recado

    function alvoRecados() {
        return $('#jogo-fase').hasClass('d-none') ? $('#jogo-recados') : $('#jogo-fase-recados');
    }

    function renderRecados({ recados }) {
        const $r = alvoRecados().empty();
        if (!recados?.length) return;
        $('<div class="painel-titulo">').text('Recados de quem passou por esta porta').appendTo($r);
        for (const x of recados) {
            const $l = $('<div class="recado">').attr('data-id', x.id).appendTo($r);
            $('<span class="recado-texto">').text(`“${x.texto}”`).appendTo($l);
            $('<span class="text-secondary small ms-1">').text(`— ${x.apelido} · 👍${x.ajudou} 👎${x.enganou}`).appendTo($l);
            const $v = $('<span class="ms-2">').appendTo($l);
            const votou = x.meu_voto != null;
            $('<button class="btn btn-sm btn-outline-success py-0 me-1" type="button">').text('ajudou')
                .prop('disabled', votou).toggleClass('active', x.meu_voto === 1)
                .on('click', () => socket.emit('votar_recado', { id: x.id, voto: 1 })).appendTo($v);
            $('<button class="btn btn-sm btn-outline-danger py-0" type="button">').text('enganou')
                .prop('disabled', votou).toggleClass('active', x.meu_voto === -1)
                .on('click', () => socket.emit('votar_recado', { id: x.id, voto: -1 })).appendTo($v);
        }
    }

    function pedirRecados(ordem) {
        alvoRecados().empty();
        if (socket) socket.emit('pedir_recados', ordem != null ? { ordem } : {});
    }

    function ligar(s) {
        socket = s;
        socket.on('recados', renderRecados);
        // porta comum aberta: busca os recados de quem passou antes
        socket.on('meu_enigma', st => {
            $('#recado-oferta').addClass('d-none');
            if (st && !st.terminou && st.tipo !== 'fase' && st.tipo !== 'mundo' && st.tipo !== 'revezamento') pedirRecados(null);
        });
        socket.on('voto_resultado', r => {
            if (r.erro) return;
            alvoRecados().find(`.recado[data-id="${r.id}"] button`).prop('disabled', true);
        });

        // acabou de resolver uma porta: convite para deixar um recado nela
        socket.on('pode_recado', ({ ordem }) => {
            ofertaOrdem = ordem;
            $('#recado-oferta-porta').text(ordem);
            $('#recado-oferta').removeClass('d-none');
            $('#recado-texto').val('');
            $('#recado-aviso').text('');
        });
        socket.on('recado_resultado', r => {
            const msg = r.ok ? 'Recado deixado. Quem vier depois vai ler.'
                : r.erro === 'tem_resposta' ? 'O recado não pode ter a resposta — deixe uma pista.'
                : r.erro === 'ja_deixou' ? 'Você já deixou um recado nesta porta.'
                : r.erro === 'curto' ? 'Escreva um pouco mais.'
                : 'Não dá para deixar recado aqui.';
            $('#recado-aviso').toggleClass('text-danger', !r.ok).toggleClass('text-success', !!r.ok).text(msg);
            if (r.ok || r.erro === 'ja_deixou' || r.erro === 'porta') setTimeout(() => $('#recado-oferta').addClass('d-none'), 1800);
        });
        $('#recado-enviar').on('click', () => {
            const t = $('#recado-texto').val().trim();
            if (t && ofertaOrdem) socket.emit('deixar_recado', { ordem: ofertaOrdem, texto: t });
        });
        $('#recado-pular').on('click', () => $('#recado-oferta').addClass('d-none'));
    }

    // ── Desafio do dia (tela de escolha de sala, contas) ───────────────
    function renderDesafio(d) {
        if (!d) return;
        $('#desafio').removeClass('d-none');
        $('#desafio-pergunta').text(d.pergunta);
        $('#desafio-nivel').text(d.nivel ? `· ${d.nivel}` : '');
        const resta = d.maxTentativas - d.tentativas;
        if (d.acertou) {
            $('#desafio-form').addClass('d-none');
            $('#desafio-status').removeClass('text-danger').addClass('text-success')
                .text(`Você resolveu hoje em ${d.tentativas} tentativa(s). Uma chave te espera na mão, na próxima sala.`);
        } else if (resta <= 0) {
            $('#desafio-form').addClass('d-none');
            $('#desafio-status').addClass('text-danger').text('Suas tentativas de hoje acabaram. Amanhã tem outro.');
        } else {
            $('#desafio-form').removeClass('d-none');
            $('#desafio-status').removeClass('text-success').text(`${resta} tentativa(s) hoje.`);
        }
        const $r = $('#desafio-ranking').empty();
        $('<div class="text-secondary small">').text(`${d.acertaram} de ${d.tentaram} já resolveram hoje.`).appendTo($r);
        d.ranking.forEach((x, i) => $('<div class="small">').text(`${i + 1}. ${x.apelido} — ${x.tentativas} tentativa(s)`).appendTo($r));
    }

    async function carregarDesafio(logado) {
        if (!logado) {
            $('#desafio').removeClass('d-none');
            $('#desafio-pergunta').text('Entre com uma conta para jogar o desafio do dia — o mesmo enigma para todos, hoje.');
            $('#desafio-form').addClass('d-none');
            return;
        }
        try {
            const r = await fetch('/desafio');
            if (r.ok) renderDesafio(await r.json());
        } catch (err) { /* sem desafio: a tela segue */ }
    }

    async function responderDesafio() {
        const resposta = $('#desafio-resposta').val().trim();
        if (!resposta) return;
        const r = await (await fetch('/desafio/responder', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resposta }),
        })).json();
        renderDesafio(r.desafio);
        if (r.correta === false) $('#desafio-status').addClass('text-danger').text(`Não é isso. ${r.maxTentativas - r.tentativas} tentativa(s) hoje.`);
        $('#desafio-resposta').val('');
    }

    $(function () {
        $('#desafio-enviar').on('click', responderDesafio);
        $('#desafio-resposta').on('keydown', e => { if (e.key === 'Enter') responderDesafio(); });
    });

    return { ligar, pedirRecados, carregarDesafio };
})();
