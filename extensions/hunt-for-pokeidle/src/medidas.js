// As medidas coletivas (desde a 1.0.28): o ritmo e a onda que os jogadores medem de verdade em cada hunt.
//
// LER (todo mundo): uma vez por dia a extensão busca as medianas (medidas-ponte.js) e guarda no navegador. O motor usa,
// na ordem: o ritmo coletivo de quem mata de um golpe a pé e sem Prey, com 30+ sessões no mapa de hoje; o mapa que os
// jogadores viram (vale para as hunts que o jogo trocou de mapa); a onda mediana (10+ sessões). Sem medianas, o motor
// segue com o export do jogo e com a onda que você mesmo contou.
//
// ENVIAR (sempre, só o necessário; declarado na política de privacidade e nas lojas, decisão do dono em 03/12/2026):
// depois de 10 min na mesma hunt (ou ao fechar uma sessão de 5+ min) com a onda contada (geo.js), vai um registro anônimo — hunt, mapa, onda,
// abates/h e as condições (um golpe, bike, AoE, extras do Prey) — e só quando aquela hunt, naquela condição, ainda está
// abaixo da meta, no máximo uma vez por hunt por dia. Nada de nick, conta ou o que identifique o jogador. O servidor fica
// numa conta própria, sem cartão: não há como gerar custo.
(function (root) {
  'use strict';
  const PIH = (root.__pokeidleHunt ??= {});
  const CHAVE_MEDIANAS = 'pokeidle-hunt:medianas:v1';
  const CHAVE_ENVIADAS = 'pokeidle-hunt:medidas:enviadas:v1';
  const DIA_MS = 86_400_000;
  // Com erro, tenta de novo em 6 h, e não a cada página aberta.
  const ESPERA_ERRO_MS = 6 * 3_600_000;
  // A condição em que o ritmo vira o "tempo do mapa" do motor: mata de um golpe, a pé, sem AoE, sem extras do Prey.
  const COND_BASE = '1g.pe.sem.s0';
  const MIN = { ritmo: 30, onda: 10, mapa: 3, minutos: 5 };

  const ler = (k, padrao) => { try { return JSON.parse(localStorage.getItem(k)) ?? padrao; } catch { return padrao; } };
  const gravar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* cota cheia: segue sem */ } };
  const diaDeBrasilia = (t = Date.now()) => new Date(t - 3 * 3_600_000).toISOString().slice(0, 10);
  /** A chave da condição, igual à do servidor. */
  const condicao = ({ umGolpe, bike, aoe, extras }) => `${umGolpe ? '1g' : 'luta'}.${bike ?? 'pe'}.${aoe ? 'aoe' : 'sem'}.s${extras ?? 0}`;

  function montarIndice(dados) {
    const porSlug = new Map();
    for (const [chave, v] of Object.entries(dados?.chaves ?? {})) {
      const [slug, mapa, cond] = chave.split('|');
      if (!slug || !mapa || !cond) continue;
      (porSlug.get(slug) ?? porSlug.set(slug, []).get(slug)).push({ mapa, cond, n: Number(v.n) || 0, onda: Number(v.onda) || null, kph: Number(v.kph) || null });
    }
    return { porSlug, faltam: new Set(dados?.faltam ?? []), meta: Number(dados?.meta) || 30 };
  }

  let cache = ler(CHAVE_MEDIANAS, null); // { em, dados, coleta, erro }
  let indice = montarIndice(cache?.dados);

  let pedidos = 0;
  function pedirMedianas() {
    const id = `${++pedidos}:${Date.now()}`;
    const fim = (ev) => {
      if (ev.source !== window || ev.data?.tipo !== 'pih:medidas:medianas:resp' || ev.data.id !== id) return;
      removeEventListener('message', fim);
      clearTimeout(prazo);
      const erro = ev.data.erro ?? null;
      cache = {
        em: erro ? Date.now() - DIA_MS + ESPERA_ERRO_MS : Date.now(),
        dados: ev.data.dados ?? cache?.dados ?? null,
        coleta: !!ev.data.coleta,
        erro,
      };
      gravar(CHAVE_MEDIANAS, cache);
      indice = montarIndice(cache.dados);
    };
    // A variante userscript não tem ponte: o prazo vence, e fica tudo como estava.
    const prazo = setTimeout(() => removeEventListener('message', fim), 15000);
    prazo?.unref?.();
    addEventListener('message', fim);
    postMessage({ tipo: 'pih:medidas:medianas', id }, location.origin);
  }
  // Quem deixa a aba aberta por dias (é um jogo idle) também recebe as medianas novas: de hora em hora confere se a
  // cópia passou de um dia. Relê o navegador antes, porque outra aba do jogo pode já ter buscado. Continua no máximo
  // uma busca por dia por navegador, como antes.
  const vencida = () => !cache || Date.now() - (cache.em ?? 0) > DIA_MS;
  function verificar() {
    const outra = ler(CHAVE_MEDIANAS, null);
    if (outra && (outra.em ?? 0) > (cache?.em ?? 0)) { cache = outra; indice = montarIndice(cache.dados); }
    if (vencida()) pedirMedianas();
  }
  if (vencida()) setTimeout(pedirMedianas, 8000);
  setInterval(verificar, 3_600_000)?.unref?.();

  /**
   * O que os jogadores mediram nesta hunt, no mapa com mais sessões (o de hoje, quase sempre): { mapa, n, s, onda }.
   * `s` (segundos por abate de quem mata de um golpe a pé, sem Prey) só com 30+ sessões; `onda` com 10+; o mapa com 3+.
   */
  function daHunt(slug, mapaPreferido = null) {
    const lista = indice.porSlug.get(slug);
    if (!lista?.length) return null;
    const porMapa = new Map();
    for (const x of lista) (porMapa.get(x.mapa) ?? porMapa.set(x.mapa, []).get(x.mapa)).push(x);
    const soma = (v) => v.reduce((t, x) => t + x.n, 0);
    // O mapa que o jogador viu hoje manda, se já tem medida; senão, o mais medido.
    const [mapa, doMapa] = porMapa.has(mapaPreferido) && soma(porMapa.get(mapaPreferido)) >= MIN.mapa
      ? [mapaPreferido, porMapa.get(mapaPreferido)]
      : [...porMapa].sort((a, b) => soma(b[1]) - soma(a[1]))[0];
    const total = doMapa.reduce((t, x) => t + x.n, 0);
    if (total < MIN.mapa) return null;
    const base = doMapa.find((x) => x.cond === COND_BASE);
    const comOnda = doMapa.filter((x) => x.onda > 0).sort((a, b) => b.n - a.n)[0];
    return {
      mapa, n: total,
      s: base && base.n >= MIN.ritmo && base.kph > 0 ? 3600 / base.kph : null,
      nRitmo: base?.n ?? 0,
      onda: comOnda && comOnda.n >= MIN.onda ? comOnda.onda : null,
    };
  }

  /** Manda a sessão, se ainda falta medir esta hunt nesta condição e ela não foi mandada hoje. Devolve se mandou. */
  function registrar({ slug, mapa, onda, extras, kph, minutos, cond }) {
    if (!cache?.coleta) return false;
    if (!slug || !mapa || !(onda > 0) || !(kph > 0) || !(minutos >= MIN.minutos) || !cond) return false;
    const c = condicao({ ...cond, extras });
    if (cache.dados) {
      const n = indice.porSlug.get(slug)?.find((x) => x.mapa === mapa && x.cond === c)?.n ?? 0;
      if (n >= indice.meta) return false;
    }
    const jogo = PIH.versaoDoJogo?.() ?? null;
    if (!/^\d+\.\d+\.\d+$/.test(jogo ?? '')) return false;
    const hoje = diaDeBrasilia();
    const enviadas = ler(CHAVE_ENVIADAS, null);
    const doDia = enviadas?.dia === hoje ? enviadas.slugs : [];
    if (doDia.includes(slug)) return false;
    gravar(CHAVE_ENVIADAS, { dia: hoje, slugs: [...doDia, slug] });
    const registro = {
      v: 1, jogo, slug, mapa, onda, extras: extras ?? 0,
      kph: Math.round(kph * 10) / 10, minutos: Math.round(minutos * 10) / 10,
      umGolpe: !!cond.umGolpe, bike: cond.bike ?? null, aoe: !!cond.aoe,
    };
    postMessage({ tipo: 'pih:medidas:enviar', id: `e${Date.now()}`, registro }, location.origin);
    return true;
  }

  PIH.medidas = {
    /** Se este navegador pode enviar (sem a ponte, como no userscript, não). */
    coletaDisponivel: () => !!cache?.coleta,
    daHunt,
    registrar,
    /** Quantas hunts já têm medidas coletivas, e de quando são. */
    resumo: () => ({ hunts: indice.porSlug.size, em: cache?.em ?? null, geradoEm: cache?.dados?.geradoEm ?? null }),
    /** Muda quando chegam medianas novas: entra na assinatura do painel e na chave da conta da Prey. */
    versao: () => cache?.dados?.geradoEm ?? null,
    _verificar: verificar,
    _condicao: condicao,
    /** Para os testes: troca o que veio do servidor. */
    _cache: (c) => { cache = c; indice = montarIndice(c?.dados); },
  };
})(globalThis);
