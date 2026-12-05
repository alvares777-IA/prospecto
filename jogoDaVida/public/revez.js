// Cliente do revezamento: mostra o placar da equipe, quem está com o bastão,
// e abre o jogo só para quem pegou o bastão. A pontuação sai do jogo (no
// iframe) pelo mesmo caminho de sempre ('responder'); o servidor soma,
// limita e decide se a equipe passou.

const Revez = (() => {
    let socket = null;
    let ativo = false;
    let comBastao = false;

    function render(e) {
        if (!ativo || !e) return;
        const pct = e.meta ? Math.min(100, Math.round(e.total / e.meta * 100)) : 0;
        $('#revez-barra').css('width', pct + '%');
        $('#revez-total').text(`${e.total}/${e.meta}`);
        const $v = $('#revez-voltas').empty();
        if (!e.voltas.length) $('<li class="text-secondary">').text('Ninguém correu ainda.').appendTo($v);
        for (const x of e.voltas) $('<li>').text(`${x.apelido}: +${x.pontos}`).appendTo($v);
        if (e.concluido) {
            $('#revez-bastao').text('🏁 A equipe bateu a meta!');
            $('#revez-pegar').addClass('d-none');
        } else if (e.bastao) {
            const s = Math.round((Date.now() - e.bastao.desde) / 1000);
            $('#revez-bastao').text(`🏃 Com o bastão: ${e.bastao.nome} (há ${s}s)`);
            $('#revez-pegar').toggleClass('d-none', comBastao).prop('disabled', true);
        } else {
            $('#revez-bastao').text('O bastão está livre.');
            $('#revez-pegar').removeClass('d-none').prop('disabled', false).text(`Pegar o bastão (-${e.custo}%)`);
        }
    }

    function entrar(st) {
        ativo = true;
        comBastao = false;
        $('#jogo-enigma, #jogo-fase, #jogo-mundo, #jogo-fim, #hall, #btn-jogar-de-novo').addClass('d-none');
        $('#jogo-revez').removeClass('d-none');
        $('#jogo-revez-iframe').addClass('d-none').attr('src', 'about:blank');
        $('#revez-porta').text(`Porta ${st.porta} de ${st.total} · Revezamento`);
        $('#revez-aviso').text('');
        socket.emit('revez_pedir');
    }

    function sair() {
        ativo = false;
        comBastao = false;
        $('#jogo-revez').addClass('d-none');
        $('#jogo-revez-iframe').attr('src', 'about:blank');
    }

    function ligar(s) {
        socket = s;
        socket.on('revez_estado', render);
        socket.on('revez_bastao', () => {
            comBastao = true;
            $('#revez-pegar').addClass('d-none');
            $('#revez-aviso').removeClass('text-danger').text('Sua vez! Faça o máximo de pontos e envie.');
            $('#jogo-revez-iframe').attr('src', '/enigmas/enigma-103.html?t=' + Date.now()).removeClass('d-none');
        });
        socket.on('revez_aviso', ({ erro }) => {
            $('#revez-aviso').addClass('text-danger').text(
                erro === 'ocupado' ? 'Alguém pegou o bastão antes.' :
                erro === 'sem_energia' ? 'Energia insuficiente para correr.' : 'Agora não dá.');
        });
        socket.on('revez_volta', v => {
            if (typeof estado !== 'undefined') estado.jogo._htmlPendente = false;   // a volta não é "resposta" de porta
            const w = document.getElementById('jogo-revez-iframe')?.contentWindow;
            try { w && w.postMessage({ tipo: 'resultado', correto: !!v.aceita }, location.origin); } catch (err) { /* iframe já saiu */ }
            comBastao = false;
            if (v.aceita) $('#revez-aviso').removeClass('text-danger').text(`Sua volta: +${v.pontos}. Equipe: ${v.total}/${v.meta}.`);
            setTimeout(() => { if (!comBastao) $('#jogo-revez-iframe').addClass('d-none').attr('src', 'about:blank'); }, 1600);
        });
        $('#revez-pegar').on('click', () => socket.emit('revez_pegar'));
    }

    return { ligar, entrar, sair, ativo: () => ativo };
})();
