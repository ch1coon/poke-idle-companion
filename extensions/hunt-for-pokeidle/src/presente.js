// O presente dos 20 mil (1.0.25). Ao abrir o painel do /hunt pela primeira vez com esta versão, uma caixa de presente
// cobre o painel, com luzes em volta dele e o fundo escurecido; o clique na caixa abre o recado do Liang.
//
// Fica só dentro do painel, por cima do ranking: o jogo continua livre, e quem fecha o painel sem abrir a caixa a
// encontra de novo na próxima vez. Rever é pelo 💛 do painel (ui.js), que traz a mensagem já aberta, sem a caixa.
(function (root) {
  'use strict';
  const PIH = (root.__pokeidleHunt ??= {});

  // Cada marco tem a sua chave: o próximo recado aparece de novo até para quem já abriu este. O `:painel` é porque
  // a primeira versão deste presente, que cobria a tela inteira e não saiu para as lojas, usou a chave sem ele.
  const CHAVE = 'pokeidle-hunt:presente:20mil:painel';
  // A 1.0.24 marcava aqui o recado do painel. O presente vale também para quem o viu, então a marca só ocupa espaço.
  try { localStorage.removeItem('pokeidle-hunt:recado:20mil'); } catch { /* sem armazenamento */ }

  const CORES_LUZ = ['#ffd35a', '#ff5a6e', '#5ad1ff', '#7dff8a', '#ff9f43', '#c38bff'];
  const CORES_CONFETE = ['#ffd35a', '#ffe9a8', '#d09a17', '#ff5a6e', '#ffffff', '#5ad1ff', '#c38bff'];
  const ESPACO_LUZ = 42;
  const MARGEM_FIO = 12;
  const CAIDA_FIO = 8;
  const CONFETES = 70;
  // O lado da caixa, em fração do menor lado do painel, com teto para telas grandes.
  const CAIXA_FRACAO = 0.46;
  const CAIXA_MAX = 280;

  const semMovimento = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  // Sem armazenamento, a caixa voltaria a cada abertura do painel; é melhor não mostrar do que insistir.
  const visto = () => { try { return localStorage.getItem(CHAVE) === 'true'; } catch { return true; } };
  const marcarVisto = () => { try { localStorage.setItem(CHAVE, 'true'); } catch { /* sem armazenamento */ } };

  let tela = null;
  let dono = null; // o painel onde o presente está
  let aoMudar = null; // o painel se reposiciona quando o presente muda a altura dele
  let focoAntes = null;
  let observador = null;
  let redesenho = 0;

  const cartao = () => `<div class="pih-cartao" role="document" aria-labelledby="pih-cartao-titulo" hidden>
      <button type="button" class="pih-fechar pih-cartao-x" data-acao="presente-ok" title="Fechar">×</button>
      <span class="pih-btn pih-cartao-selo" aria-hidden="true">/hunt</span>
      <h2 id="pih-cartao-titulo">🎉 Já somos <em>mais de 20 mil</em> usando o /hunt. Obrigado!</h2>
      <p>O /hunt é uma ferramenta da comunidade e nunca terá versão paga. Feito por um player, para todos os outros.</p>
      <p class="pih-cartao-assina">— Liang</p>
      <div class="pih-cartao-pe"><button type="button" class="pih-btn pih-cartao-ok" data-acao="presente-ok">Valeu!</button></div>
    </div>`;

  /** `jaAberto`: o 💛 do painel, que mostra a mensagem direto, sem a caixa para abrir. */
  function abrir(painel, { jaAberto = false, reposicionar = null } = {}) {
    if (tela || !painel?.isConnected) return;
    dono = painel;
    aoMudar = reposicionar;
    focoAntes = document.activeElement;
    // A caixa pede altura, e o painel cresce quando o cálculo termina: com a altura presa, a caixa não pula.
    // A mensagem do 💛 cabe em menos e não encolhe um painel que já está aberto.
    dono.classList.add(jaAberto ? 'pih-com-recado' : 'pih-com-presente');
    // O ranking fica atrás do presente: sem o inert, o Tab e o leitor de tela o alcançariam por baixo.
    for (const filho of dono.children) filho.inert = true;
    tela = document.createElement('div');
    tela.className = 'pih-presente';
    tela.setAttribute('role', 'dialog');
    tela.setAttribute('aria-label', 'Presente do /hunt');
    // O foco entra na camada, e não na caixa: na caixa, o anel do teclado desenharia uma moldura em volta da arte.
    tela.tabIndex = -1;
    tela.style.setProperty('--pih-arte', `url("${PIH.presenteArte ?? ''}")`);
    tela.innerHTML = `
      <div class="pih-luzes" aria-hidden="true"></div>
      <div class="pih-palco">
        <div class="pih-raios" aria-hidden="true"></div>
        <div class="pih-clarao" aria-hidden="true"></div>
        <div class="pih-flutua">
          <button type="button" class="pih-caixa" aria-label="Abrir o presente">
            <span class="pih-caixa-base"></span><span class="pih-caixa-tampa"></span>
          </button>
          <p class="pih-abrir-dica" aria-hidden="true">Clique no presente para abrir</p>
        </div>
        ${cartao()}
      </div>`;
    dono.append(tela);
    aoMudar?.();
    medir();
    observador = root.ResizeObserver ? new ResizeObserver(aoRedimensionar) : null;
    observador?.observe(tela);
    tela.querySelector('.pih-caixa').addEventListener('click', abrirCaixa, { once: true });
    for (const b of tela.querySelectorAll('[data-acao="presente-ok"]')) b.addEventListener('click', fechar);
    addEventListener('keydown', aoTeclar, true);
    if (jaAberto) {
      mostrarCartao(true);
      requestAnimationFrame(() => confeteDoCentro());
    } else {
      tela.focus({ preventScroll: true });
    }
  }

  function abrirCaixa() {
    if (!tela) return;
    if (semMovimento()) return mostrarCartao(false);
    tela.classList.add('pih-abrindo');
    // A tampa voa e o confete sai da boca da caixa; o cartão entra quando a base já está sumindo.
    setTimeout(confeteDoCentro, 160);
    setTimeout(() => mostrarCartao(true), 620);
  }

  function mostrarCartao(comEntrada) {
    if (!tela) return;
    // Quem leu a mensagem já recebeu o presente, mesmo que feche o painel em vez de clicar no Valeu!.
    marcarVisto();
    tela.classList.add('pih-aberto');
    const c = tela.querySelector('.pih-cartao');
    c.hidden = false;
    if (comEntrada && !semMovimento()) c.classList.add('pih-entra');
    tela.querySelector('.pih-cartao-ok')?.focus({ preventScroll: true });
  }

  /** O presente some e o painel volta a ser usável. Esc na caixa fechada também conta como visto. */
  function fechar() {
    if (!tela) return;
    marcarVisto();
    const saindo = tela;
    const painel = dono;
    const mudar = aoMudar;
    for (const filho of painel.children) if (filho !== saindo) filho.inert = false;
    const volta = focoAntes?.isConnected && !focoAntes.closest('[inert]') ? focoAntes : painel.querySelector('[data-acao="recado"]');
    soltar();
    volta?.focus?.({ preventScroll: true });
    saindo.classList.add('pih-saindo');
    setTimeout(() => {
      saindo.remove();
      painel.classList.remove('pih-com-presente', 'pih-com-recado');
      mudar?.();
    }, semMovimento() ? 0 : 260);
  }

  /** O painel fechou com o presente dentro: some junto. Sem a caixa aberta, ele volta na próxima abertura. */
  function soltar() {
    removeEventListener('keydown', aoTeclar, true);
    observador?.disconnect();
    observador = null;
    clearTimeout(redesenho);
    tela = null;
    dono = null;
    aoMudar = null;
    focoAntes = null;
  }

  function aoTeclar(ev) {
    if (!tela) return;
    const dentro = tela.contains(document.activeElement);
    // Com o foco no presente, as teclas são dele: os atalhos do jogo não agem por baixo.
    if (dentro) ev.stopPropagation();
    if (ev.key === 'Escape') {
      // Sem o "Immediate", o Esc do painel (ui.js) veria o presente já fechado e fecharia o painel junto.
      ev.preventDefault();
      ev.stopImmediatePropagation();
      fechar();
      return;
    }
    if (ev.key !== 'Tab' || !dentro) return;
    const alvos = [...tela.querySelectorAll('button')].filter((b) => b.offsetParent !== null);
    if (!alvos.length) return;
    ev.preventDefault();
    const i = alvos.indexOf(document.activeElement);
    const prox = ev.shiftKey ? (i <= 0 ? alvos.length - 1 : i - 1) : i < 0 ? 0 : (i + 1) % alvos.length;
    alvos[prox].focus({ preventScroll: true });
  }

  function aoRedimensionar() {
    clearTimeout(redesenho);
    redesenho = setTimeout(medir, 100);
  }

  // ---- a caixa e as luzes, no tamanho do painel ------------------------------------------------------
  function medir() {
    if (!tela) return;
    const W = tela.clientWidth;
    const H = tela.clientHeight;
    tela.style.setProperty('--lado', `${Math.round(Math.min(CAIXA_MAX, Math.min(W, H) * CAIXA_FRACAO))}px`);
    desenharLuzes(W, H);
  }

  // Cada lado vai de um canto ao próximo; o fio cai um pouco entre dois pontos de apoio, e a lâmpada pende
  // do ponto mais baixo de cada laço, virada para dentro do painel.
  function desenharLuzes(W, H) {
    const camada = tela?.querySelector('.pih-luzes');
    if (!camada) return;
    const m = MARGEM_FIO;
    const lados = [
      [m, m, W - m, m, 0],
      [W - m, m, W - m, H - m, 90],
      [W - m, H - m, m, H - m, 180],
      [m, H - m, m, m, 270],
    ];
    let d = `M${m} ${m}`;
    let luzes = '';
    let i = 0;
    for (const [x0, y0, x1, y1, giro] of lados) {
      const n = Math.max(2, Math.round(Math.hypot(x1 - x0, y1 - y0) / ESPACO_LUZ));
      const rad = (giro * Math.PI) / 180;
      const nx = -Math.sin(rad);
      const ny = Math.cos(rad);
      let px = x0;
      let py = y0;
      for (let k = 1; k <= n; k++) {
        const x = x0 + ((x1 - x0) * k) / n;
        const y = y0 + ((y1 - y0) * k) / n;
        const cx = (px + x) / 2 + nx * CAIDA_FIO;
        const cy = (py + y) / 2 + ny * CAIDA_FIO;
        d += ` Q${cx.toFixed(1)} ${cy.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`;
        const bx = (px + 2 * cx + x) / 4;
        const by = (py + 2 * cy + y) / 4;
        // Atrasos negativos: ao abrir, cada lâmpada já está num ponto diferente do pisca.
        const atraso = -((i % 7) * 0.31 + Math.random() * 0.4);
        luzes += `<span class="pih-luz" style="left:${bx.toFixed(1)}px;top:${by.toFixed(1)}px;--giro:${giro}deg;--c:${CORES_LUZ[i % CORES_LUZ.length]};--d:${atraso.toFixed(2)}s;--t:${(0.9 + (i % 3) * 0.35).toFixed(2)}s"></span>`;
        px = x;
        py = y;
        i++;
      }
    }
    camada.innerHTML = `<svg class="pih-fio" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><path d="${d}"/></svg>${luzes}`;
  }

  // ---- o confete -----------------------------------------------------------------------------------
  function confeteDoCentro() {
    if (!tela || semMovimento() || !Element.prototype.animate) return;
    const W = tela.clientWidth;
    const H = tela.clientHeight;
    const base = tela.getBoundingClientRect();
    const caixa = tela.querySelector('.pih-caixa');
    const r = caixa?.offsetParent ? caixa.getBoundingClientRect() : null;
    // Da boca da caixa, onde a tampa encaixa; pelo 💛 não há caixa, e o confete sai do alto do cartão.
    const x = r ? r.left - base.left + r.width / 2 : W / 2;
    const y = r ? r.top - base.top + r.height * 0.49 : H * 0.38;
    const alcance = r ? r.width : Math.min(W, H) * 0.42;
    const camada = document.createElement('div');
    camada.className = 'pih-confetes';
    camada.setAttribute('aria-hidden', 'true');
    tela.append(camada);
    for (let i = 0; i < CONFETES; i++) {
      const p = document.createElement('i');
      const w = 5 + Math.random() * 5;
      const h = Math.random() < 0.35 ? w : w * (0.4 + Math.random() * 0.3);
      p.style.cssText = `left:${x}px;top:${y}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;margin:${(-h / 2).toFixed(1)}px 0 0 ${(-w / 2).toFixed(1)}px;background:${CORES_CONFETE[i % CORES_CONFETE.length]};border-radius:${Math.random() < 0.3 ? '50%' : '1px'}`;
      camada.append(p);
      // Para cima, num leque de ~200°; sobe rápido e cai devagar, girando.
      const ang = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.1;
      const v = alcance * (0.8 + Math.random() * 1.1);
      const dx = Math.cos(ang) * v;
      const dy = Math.sin(ang) * v;
      const giro = (Math.random() - 0.5) * 1440;
      p.animate([
        { transform: 'translate(0, 0) rotate(0deg)', opacity: 1, easing: 'cubic-bezier(.1, .8, .3, 1)' },
        { transform: `translate(${dx.toFixed(0)}px, ${dy.toFixed(0)}px) rotate(${(giro / 2).toFixed(0)}deg)`, opacity: 1, offset: 0.42, easing: 'cubic-bezier(.5, 0, .9, .6)' },
        { transform: `translate(${(dx * 1.25).toFixed(0)}px, ${(dy + H * 0.6).toFixed(0)}px) rotate(${giro.toFixed(0)}deg)`, opacity: 0 },
      ], { duration: 1400 + Math.random() * 900, fill: 'forwards' });
    }
    setTimeout(() => camada.remove(), 2500);
  }

  PIH.presente = {
    /** Ao abrir o painel: a caixa, enquanto o jogador não tiver aberto o presente. */
    noPainel: (painel, opcoes) => { if (!visto()) abrir(painel, opcoes); },
    /** O 💛: a mensagem de novo, já aberta. */
    rever: (painel, opcoes) => abrir(painel, { ...opcoes, jaAberto: true }),
    soltar,
    aberto: () => !!tela,
  };
})(globalThis);
