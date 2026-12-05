// O que a extensão aprende enquanto você joga.
//
// MAPA (entra no cálculo): o servidor diz, no `campo.init`, de qual mapa vem a geografia da hunt —
// muitas hunts dividem um mapa. Guardamos o mapa de cada hunt em que você entra, e quando (`mapaEm`);
// o motor usa o tempo do simulador do jogo para esse mapa (ritmo.js) quando a tabela ainda não conhece
// a hunt, como uma hunt criada depois do export de que a tabela saiu, e quando o jogo trocou a hunt de
// mapa depois da tabela (o mapa visto depois da troca vale mais que o da tabela).
//
// RITMO (só referência): os abates/h de verdade por hunt e por pokémon. NÃO muda o ranking —
// senão a hunt em que você está caçando ganharia ou perderia posição só por isso.
//
// ONDA (entra no cálculo, desde a 1.0.27): quantos selvagens cada onda põe no mapa. O servidor solta a onda inteira de
// uma vez, então ela é uma rajada de nascimentos no `campo`; a onda da hunt é o tamanho mais frequente das rajadas da
// sessão (3 ou mais), menos os extras do Spawn do Prey daquele dia. O Spawn do Prey soma os extras a ela, e o peso de
// cada extra depende do tamanho dela. Vale para o mapa em que foi contada. No Modo Economia o servidor não manda o
// campo, e não há contagem.
//
// A geometria das ondas cheias (a distância até cada selvagem novo), que entrava no cálculo até a
// versão 1.0.7, saiu: o ritmo das hunts em bandos é do mapa e foi medido em jogo (ver engine.js).
// As amostras antigas são apagadas do banco; o ritmo, medido desde 28/10/2026, fica.
//
// Tudo fica no localStorage do pokeidle.io, numa chave só da extensão.
(function (root) {
  'use strict';
  const PIH = (root.__pokeidleHunt ??= {});
  const CHAVE = 'pokeidle-hunt:geo:v4';
  const ANTIGAS = ['pokeidle-hunt:geo:v3', 'pokeidle-hunt:geo:v2', 'pokeidle-hunt:geo:v1'];

  let banco = ler();
  function ler() {
    try {
      for (const chave of ANTIGAS) localStorage.removeItem?.(chave);
      const b = JSON.parse(localStorage.getItem(CHAVE)) ?? { hunts: {} };
      for (const h of Object.values(b.hunts ?? {})) { delete h.amostras; delete h.medidoEm; }
      return b;
    } catch { return { hunts: {} }; }
  }
  let gravarTimer = null;
  function gravar() {
    clearTimeout(gravarTimer);
    gravarTimer = setTimeout(() => {
      try { localStorage.setItem(CHAVE, JSON.stringify(banco)); } catch { /* cota cheia: segue sem */ }
    }, 2000);
  }

  // O pacote vem com chaves curtas (ver `mesclar` em campo.mjs do jogo): `s` slot, `x` morto.
  // Boneco de XP Share, pet em treino, NPCs e treinadores não são selvagens.
  const naoSelvagem = (m) => m.bn || m.ti !== undefined || m.cura || m.tm || m.depot || m.tr;

  // ---- sessão atual -----------------------------------------------------------------------
  // { slug, mapa, pkId, inicio, abates, slots: Map(slot → vivo?), rajadas: [tamanho], rajada, ultimoNasc }
  let sessao = null;
  // Nascimentos com mais que isto entre um e outro são de ondas diferentes (a pausa entre ondas é de ~2,6 s).
  const PAUSA_DA_ONDA_MS = 1500;
  const MIN_ONDAS = 3;

  /** O tamanho de onda mais frequente da sessão, se ele aparece em pelo menos duas das 3+ ondas vistas. */
  function ondaDaSessao(rajadas) {
    if (rajadas.length < MIN_ONDAS) return null;
    const vezes = new Map();
    for (const n of rajadas) vezes.set(n, (vezes.get(n) ?? 0) + 1);
    const [n, k] = [...vezes].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    return k >= 2 ? n : null;
  }

  // Num jogo idle a sessão pode durar horas: a medida coletiva sai quando a sessão completa isto, sem esperar ela fechar.
  const MEDIDA_APOS_MS = 10 * 60_000;

  /**
   * A onda da sessão (guardada para a hunt) e, se as condições foram as mesmas desde o começo, a medida coletiva
   * (medidas.js decide se a hunt ainda precisa dela; no máximo uma por hunt por dia). O pokémon trocado fecha a sessão
   * antes; a bike trocada ou o Prey roletado no meio a descartam.
   */
  function medirSessao(s, agora) {
    const seg = (agora - s.inicio) / 1000;
    const vista = ondaDaSessao(s.rajada ? [...s.rajadas, s.rajada] : s.rajadas);
    const extras = PIH.calculo?.extrasDoPreyNaHunt?.(s.slug);
    if (!vista || extras == null || vista - extras <= 0) return;
    const h = (banco.hunts[s.slug] ??= {});
    h.onda = { n: vista - extras, vista, extras, mapa: s.mapa ?? null, em: agora, ondas: s.rajadas.length };
    gravar();
    if (s.medidaEnviada) return;
    const agoraCond = PIH.calculo?.condicoesDaHunt?.(s.slug);
    if (s.cond && agoraCond && JSON.stringify(s.cond) === JSON.stringify(agoraCond) && s.mapa && s.abates > 0) {
      s.medidaEnviada = true;
      PIH.medidas?.registrar({
        slug: s.slug, mapa: s.mapa, onda: vista - extras, extras, kph: s.abates * 3600 / seg, minutos: seg / 60,
        cond: { umGolpe: agoraCond.umGolpe, bike: agoraCond.bike, aoe: agoraCond.aoe },
      });
    }
  }

  function fecharSessao() {
    if (!sessao) return;
    const agora = Date.now();
    const seg = (agora - sessao.inicio) / 1000;
    if (seg >= 60 && sessao.abates > 0) {
      const h = (banco.hunts[sessao.slug] ??= {});
      const r = ((h.ritmo ??= {})[sessao.pkId ?? '?'] ??= { abates: 0, seg: 0 });
      r.abates += sessao.abates;
      r.seg += seg;
      gravar();
    }
    medirSessao(sessao, agora);
    sessao = null;
  }

  // O ritmo é guardado por pokémon. Os discos (AoE, TM Elemental) não entram na conta desde
  // 18/10/2026, então também não separam a medição.
  const chaveDoPokemon = (pk) => (pk?.id ? String(pk.id) : null);
  let pkAtivoId = null;
  PIH.on?.('estado', (eu) => {
    const chave = chaveDoPokemon(eu?.pokemons?.find((p) => p.id === eu.activeId));
    if (chave !== pkAtivoId) {
      fecharSessao();
      pkAtivoId = chave;
    }
  });

  PIH.on?.('campo.init', (m) => {
    fecharSessao();
    if (!m?.slug || m.centro || m.pvp || m.casa != null) return;
    if (m.mapa) {
      const h = (banco.hunts[m.slug] ??= {});
      h.mapa = m.mapa;
      h.mapaEm = Date.now();
      gravar();
    }
    sessao = { slug: m.slug, mapa: m.mapa ?? null, pkId: pkAtivoId, inicio: Date.now(), abates: 0, slots: new Map(), rajadas: [], rajada: 0, ultimoNasc: null };
    for (const x of m.mobs ?? []) if (!naoSelvagem(x)) sessao.slots.set(x.s, !x.x);
  });

  /** Um selvagem nasceu: entra na rajada da onda atual, ou abre outra depois da pausa. */
  function nasceu(s, agora) {
    if (s.ultimoNasc != null && agora - s.ultimoNasc > PAUSA_DA_ONDA_MS && s.rajada > 0) {
      s.rajadas.push(s.rajada);
      s.rajada = 0;
      // As condições do começo da sessão, para conferir no fim (a 1ª onda completa já dá tempo de a conta estar pronta).
      s.cond ??= PIH.calculo?.condicoesDaHunt?.(s.slug) ?? null;
    }
    s.rajada++;
    s.ultimoNasc = agora;
  }

  PIH.on?.('campo', (m) => {
    const s = sessao;
    if (!s) return;
    for (const x of m.mobs ?? []) {
      if (naoSelvagem(x)) continue;
      const vivoAntes = s.slots.get(x.s);
      if (x.x) {
        if (vivoAntes) s.abates++;
        s.slots.set(x.s, false);
      } else if (!s.slots.has(x.s) || (vivoAntes === false && x.x === false)) {
        s.slots.set(x.s, true); // slot novo, ou um corpo que voltou à vida
        nasceu(s, Date.now());
      }
    }
    for (const slot of m.fora ?? []) s.slots.delete(slot);
    const agora = Date.now();
    if (!s.medidaEnviada && s.rajadas.length >= MIN_ONDAS && agora - s.inicio >= MEDIDA_APOS_MS) medirSessao(s, agora);
  });

  addEventListener('pagehide', fecharSessao);

  PIH.geo = {
    /** O mapa que o servidor mandou quando você entrou nesta hunt, ou null. */
    mapaDa: (slug) => banco.hunts[slug]?.mapa ?? null,
    /** O mesmo, com quando foi visto pela última vez (`em`, ms; null nos guardados antes da 1.0.26). */
    vistoDa: (slug) => (banco.hunts[slug]?.mapa ? { mapa: banco.hunts[slug].mapa, em: banco.hunts[slug].mapaEm ?? null } : null),
    chaveDoPokemon,
    /** Abates/h medidos com este pokémon nesta hunt (só com 10+ min acumulados). Só referência. */
    ritmoMedido(slug, chave) {
      const r = banco.hunts[slug]?.ritmo?.[chave];
      return r && r.seg >= 600 ? r.abates * 3600 / r.seg : null;
    },
    /**
     * A onda que você contou nesta hunt (selvagens por onda, sem os extras do Prey), se foi contada no mapa em que a
     * hunt está hoje: { n, em } ou null.
     */
    ondaDa(slug) {
      const h = banco.hunts[slug];
      const o = h?.onda;
      if (!o?.n || (o.mapa && h.mapa && o.mapa !== h.mapa)) return null;
      return { n: o.n, em: o.em ?? null };
    },
    _ondaDaSessao: ondaDaSessao,
    /** Em quantas hunts você já entrou desde que a extensão guarda o mapa. */
    huntsComMapa: () => Object.values(banco.hunts).filter((h) => h.mapa).length,
  };
})(globalThis);
