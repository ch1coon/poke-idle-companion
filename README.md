# PokeIdle Companion

Até 4 contas do [PokeIdle](https://pokeidle.io/app) numa janela só, no PC e no Android, cada uma com
sessão própria (cookies/login separados) e com as duas extensões rodando dentro do app:

- **PokeIdle Assistant** (`extensions/pokeidle-assistant`): compra automática de itens, Hunts, RMT.
  O popup da extensão abre como painel lateral da conta (botão **🛒 Assistente**).
- **/hunt for PokeIdle** (`extensions/hunt-for-pokeidle`): o overlay de hunts em cima do Pokémon em campo.

## Como funciona

O jogo bloqueia iframe (`X-Frame-Options: DENY`), então cada conta é uma WebView nativa com perfil
isolado: `session.fromPartition('persist:pokeidle-account-N')` no Electron e
`WebViewCompat.setProfile(..., "accountN")` (Multi-Profile) no Android.

As extensões **não são reescritas**. `scripts/build-inject.mjs` lê o `manifest.json` de cada uma e
gera pacotes de injeção; um shim (`shared/ext-shim.js`) emula a parte da API de extensões que elas
usam (`storage.local`, `runtime.sendMessage/onMessage/getURL/getManifest`, `tabs.query/get/sendMessage`):

| Peça da extensão | Desktop (Electron) | Android |
|---|---|---|
| content script `world: MAIN` | `webFrame.executeJavaScript` no preload, antes de qualquer script da página | `addDocumentStartJavaScript` |
| content script isolado | mundo isolado do preload | mundo da página, dentro de uma closure |
| `page-bridge.js` (web_accessible) | pré-injetado no MAIN; `getURL` devolve endereço inerte | idem |
| background | janela oculta em `pihext://` | WebView oculta em `appassets` |
| popup | painel lateral (`WebContentsView`) | painel (tela cheia no celular, lateral no tablet) |
| `fetch` das pontes | `session.fetch` no processo main | `HttpURLConnection` |

Cada conta tem a própria chave de configurações do Assistente (`context:pih-account-N`), o mesmo
esquema por container que a extensão já usa no Firefox.

Para atualizar uma extensão: troque a pasta em `extensions/` (ou rode `npm run update:hunt` em
`desktop/`) e gere de novo.

## Desktop (Windows / Linux)

```bash
cd desktop
npm install
npm start                 # roda em modo dev
npm run dist:win          # instalador (.exe) em desktop/dist
npm run dist:linux        # AppImage em desktop/dist
```

- **Grade 2x2 / Foco**: barra de cima. `Ctrl+1..4` foca/maximiza uma conta, `Ctrl+G` alterna.
- `Ctrl+Shift+A` abre o Assistente da conta; `F5` recarrega; `F12` DevTools; `Ctrl +/-/0` zoom.
- Duplo clique no nome da conta renomeia. O menu `⋯` tem "Sair desta conta" (limpa só ela).
- As contas rodam com `backgroundThrottling: false`: escondidas ou fora de foco, os timers
  (compra automática a cada 5 s, /hunt) seguem normais. Conta que trava recarrega sozinha.
- Configurações → "Impedir que o sistema suspenda o app".

O UA do Electron é mantido de propósito: o Turnstile (Cloudflare) do login trava com erro 600010
se o UA for alterado. Só o login do Google recebe um UA de Chrome comum.

## Android

Requer Android 8+ e **Android System WebView / Chrome 121+** (Multi-Profile). O app avisa se a
WebView estiver velha.

```bash
cd android
./gradlew assembleRelease   # app/build/outputs/apk/release/app-release.apk
```

O build chama `node scripts/build-inject.mjs` sozinho (precisa de Node no PATH). Sem as variáveis
`PIH_KEYSTORE*` o APK sai assinado com a chave de debug (serve para teste, não para atualizar).

- Celular abre em **Foco** (uma conta na tela, troca pelas abas); tablet abre em **Grade**.
- No Foco as outras contas continuam visíveis por baixo da focada, para o Chromium não
  estrangular os timers delas.
- Um serviço em primeiro plano (notificação "4 contas rodando") com wake lock mantém tudo
  conectado com a tela apagada. Desligável no menu `⋯`.
- Toque longo na aba renomeia; `⋯` tem quantidade de contas, manter tela ligada e sair da conta.
- Login com Google: nas páginas do Google a conta se apresenta como o Chrome do celular (sem o
  "; wv" e o cabeçalho X-Requested-With), senão o Google recusa o login dentro de WebView.

## Releases e atualização automática

Uma tag `vX.Y.Z` dispara `.github/workflows/release.yml`, que gera o instalador do Windows
(`PokeIdle-Companion-Setup-X.Y.Z.exe` + `latest.yml`) e o APK assinado e publica tudo como
release do GitHub. A versão vem da tag: não precisa editar `package.json` nem o Gradle.

- **Windows**: o app instalado (NSIS) confere os releases ao abrir e a cada 6 h, baixa em
  segundo plano e mostra **⬆ Reiniciar e atualizar** na barra; se você não clicar, instala ao fechar.
- **Android**: confere ao abrir e a cada 6 h (e no menu `⋯` → Verificar atualização), baixa o APK
  e o Android pede confirmação para instalar. Na primeira vez ele pede para permitir
  "instalar apps desconhecidos" para o PokeIdle Companion.

Configuração única no GitHub (Settings → Secrets and variables → Actions → New repository secret):

| Secret | Valor |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | conteúdo de `~/.config/pokeidle-companion/release.jks.base64` |
| `ANDROID_KEYSTORE_PASSWORD` | `PIH_KEYSTORE_PASSWORD` de `~/.config/pokeidle-companion/release.env` |
| `ANDROID_KEY_ALIAS` | `pokeidle` |
| `ANDROID_KEY_PASSWORD` | `PIH_KEY_PASSWORD` do mesmo arquivo |

Guarde um backup de `~/.config/pokeidle-companion/`: sem essa chave nenhum celular aceita
atualização, e trocar a chave obriga a desinstalar e instalar de novo.

Para lançar uma versão: `git tag v0.2.0 && git push origin v0.2.0` (ou crie a tag no GitKraken e
dê push nela) e acompanhe em Actions.

## Desenvolvimento

- **DevTools x Turnstile**: com DevTools remoto ligado (Android `setWebContentsDebuggingEnabled`,
  Electron `--remote-debugging-port`) o Turnstile do login falha. No Android de debug ele só liga com
  `adb shell am start -n io.github.pokeidlecompanion/.MainActivity --ez devtools true`.
  `--ez noInject true` abre as contas sem as extensões, para comparar.
- **Ganchos de teste do desktop** (só com `PIH_DEBUG_SNAPSHOT_DIR=/pasta`): gravar
  `/pasta/action.json` (`{"name":"openPanel","payload":{"id":1}}`, `{"name":"debugSnapshot"}`, …)
  executa uma ação do shell; gravar `/pasta/probe.js` avalia o JS em cada conta e no painel e
  responde em `/pasta/probe.json`.
