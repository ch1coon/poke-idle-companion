package io.github.pokeidlecompanion

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.Dialog
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.text.TextUtils
import android.view.Gravity
import android.view.Menu
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebSettings
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.TextView
import androidx.webkit.ProfileStore
import androidx.webkit.UserAgentMetadata
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject

@SuppressLint("SetJavaScriptEnabled", "RequiresFeature")
class MainActivity : Activity(), ExtHost.Accounts {

    companion object {
        const val GAME_URL = "https://pokeidle.io/app"
        const val MAX_ACCOUNTS = 4
        private val COLOR_BG = Color.parseColor("#0d1117")
        private val COLOR_BAR = Color.parseColor("#121821")
        private val COLOR_HEAD = Color.parseColor("#151d28")
        private val COLOR_BORDER = Color.parseColor("#2b3645")
        private val COLOR_ACCENT = Color.parseColor("#78c7a3")
        private val COLOR_TEXT = Color.parseColor("#e6edf3")
        private val COLOR_MUTED = Color.parseColor("#7d8da1")
    }

    private inner class Account(val id: Int) {
        val root = LinearLayout(this@MainActivity).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(COLOR_BG) }
        val name = TextView(this@MainActivity)
        val status = TextView(this@MainActivity)
        lateinit var web: WebView
        var loading = true
        var title = ""
    }

    private lateinit var prefs: SharedPreferences
    private lateinit var host: ExtHost
    private lateinit var grid: AccountsLayout
    private lateinit var tabs: LinearLayout
    private lateinit var layoutBtn: TextView
    private lateinit var rootView: FrameLayout
    private val accounts = HashMap<Int, Account>()
    private val backgrounds = mutableListOf<WebView>()
    private var panel: View? = null
    private var panelWeb: WebView? = null
    private val main = Handler(Looper.getMainLooper())
    private val startedAt = System.currentTimeMillis()
    private var noInject = false

    private val assetLoader by lazy {
        WebViewAssetLoader.Builder().addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this)).build()
    }

    private var count: Int
        get() = prefs.getInt("count", 4).coerceIn(1, MAX_ACCOUNTS)
        set(v) = prefs.edit().putInt("count", v).apply()
    private var mode: String
        get() = prefs.getString("layout", null) ?: if (isTablet()) "grid" else "focus"
        set(v) = prefs.edit().putString("layout", v).apply()
    private var focused: Int
        get() = prefs.getInt("focused", 1).coerceIn(1, count)
        set(v) = prefs.edit().putInt("focused", v).apply()

    private fun accountName(id: Int) = prefs.getString("name_$id", null) ?: "Conta $id"
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun isTablet() = resources.configuration.smallestScreenWidthDp >= 600

    // ---- ciclo de vida -------------------------------------------------------------------------

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = getSharedPreferences("cfg", Context.MODE_PRIVATE)

        val missing = listOf(
            WebViewFeature.MULTI_PROFILE to "perfis separados (uma sessão por conta)",
            WebViewFeature.DOCUMENT_START_SCRIPT to "injeção das extensões",
            WebViewFeature.WEB_MESSAGE_LISTENER to "canal com as extensões",
        ).filterNot { WebViewFeature.isFeatureSupported(it.first) }
        if (missing.isNotEmpty()) return showWebViewTooOld(missing.map { it.second })

        val debuggable = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (debuggable) WebView.setWebContentsDebuggingEnabled(intent.getBooleanExtra("devtools", false)) // com DevTools ligado o Turnstile do login falha (600010)
        // Só em build de debug: abre as contas sem injetar as extensões (para comparar comportamento).
        noInject = debuggable && intent.getBooleanExtra("noInject", false)
        host = ExtHost(this, this)
        buildUi()
        startBackgrounds()
        syncAccounts()
        applyLayout()
        applyKeepAlive()
        if (prefs.getBoolean("keepScreenOn", false)) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        scheduleUpdateCheck(20_000)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (::grid.isInitialized) grid.requestLayout()
    }

    override fun onPause() {
        super.onPause()
        if (::host.isInitialized) host.flush()
        // Importante: NÃO chamamos webView.onPause()/pauseTimers(); as contas seguem rodando.
    }

    override fun onDestroy() {
        if (::host.isInitialized) host.flush()
        KeepAliveService.stop(this)
        accounts.values.forEach { it.web.destroy() }
        backgrounds.forEach { it.destroy() }
        panelWeb?.destroy()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (panel != null) return closePanel()
        val acc = accounts[focused]
        if (acc != null && acc.web.canGoBack()) return acc.web.goBack()
        moveTaskToBack(true) // não fecha: as contas continuam rodando
    }

    private fun showWebViewTooOld(features: List<String>) {
        AlertDialog.Builder(this)
            .setTitle("Atualize o Android System WebView")
            .setMessage("Este app precisa de uma WebView recente (Chrome 121 ou mais novo) para: ${features.joinToString(", ")}.\n\nAtualize \"Android System WebView\" e \"Chrome\" na Play Store e abra o app de novo.")
            .setPositiveButton("Abrir Play Store") { _, _ ->
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=com.google.android.webview")))
                finish()
            }
            .setNegativeButton("Fechar") { _, _ -> finish() }
            .setCancelable(false)
            .show()
    }

    // ---- interface -----------------------------------------------------------------------------

    private fun chip(text: String, active: Boolean = false): TextView = TextView(this).apply {
        this.text = text
        setTextColor(if (active) Color.parseColor("#c9f2dd") else COLOR_TEXT)
        textSize = 13f
        setPadding(dp(10), dp(6), dp(10), dp(6))
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        background = GradientDrawable().apply {
            cornerRadius = dp(7).toFloat()
            setColor(if (active) Color.parseColor("#273746") else Color.parseColor("#1c2430"))
            setStroke(dp(1), if (active) COLOR_ACCENT else COLOR_BORDER)
        }
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(5) }
    }

    private fun buildUi() {
        rootView = FrameLayout(this).apply { setBackgroundColor(COLOR_BG) }
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(COLOR_BAR)
            setPadding(dp(6), dp(5), dp(6), dp(5))
        }
        tabs = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val scroller = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            addView(tabs)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        layoutBtn = chip("▦").apply { setOnClickListener { mode = if (mode == "grid") "focus" else "grid"; applyLayout() } }
        val assistant = chip("🛒").apply { setOnClickListener { openPanel(focused) } }
        val more = chip("⋯").apply { setOnClickListener { showMenu(it) } }
        bar.addView(scroller)
        bar.addView(layoutBtn)
        bar.addView(assistant)
        bar.addView(more)

        grid = AccountsLayout(this)
        column.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        column.addView(grid, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        rootView.addView(column, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(rootView)
        rootView.setOnApplyWindowInsetsListener { v, insets ->
            @Suppress("DEPRECATION")
            v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            insets
        }
    }

    private fun renderTabs() {
        tabs.removeAllViews()
        for (id in 1..count) {
            val acc = accounts[id] ?: continue
            val dot = if (acc.loading) "◌ " else "● "
            tabs.addView(chip(dot + accountName(id), id == focused && (mode == "focus" || count > 1)).apply {
                setOnClickListener { focus(id) }
                setOnLongClickListener { rename(id); true }
            })
        }
        layoutBtn.text = if (mode == "grid") "▢ Foco" else "▦ Grade"
    }

    private fun headerButton(text: String, onClick: () -> Unit) = TextView(this).apply {
        this.text = text
        setTextColor(COLOR_TEXT)
        textSize = 13f
        setPadding(dp(9), dp(3), dp(9), dp(3))
        setOnClickListener { onClick() }
    }

    // ---- contas --------------------------------------------------------------------------------

    private fun syncAccounts() {
        for (id in 1..MAX_ACCOUNTS) {
            if (id <= count && accounts[id] == null) createAccount(id)
            else if (id > count && accounts[id] != null) destroyAccount(id)
        }
    }

    private fun createAccount(id: Int) {
        val acc = Account(id)
        val head = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(COLOR_HEAD)
            setPadding(dp(8), 0, dp(2), 0)
            setOnClickListener { focus(id) }
        }
        acc.name.apply { setTextColor(COLOR_TEXT); textSize = 12f; setTypeface(typeface, Typeface.BOLD); maxLines = 1 }
        acc.status.apply {
            setTextColor(COLOR_MUTED); textSize = 11f; maxLines = 1; ellipsize = TextUtils.TruncateAt.END
            setPadding(dp(6), 0, 0, 0)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        head.addView(acc.name)
        head.addView(acc.status)
        head.addView(headerButton("🛒") { openPanel(id) })
        head.addView(headerButton("⟳") { acc.web.reload() })
        head.addView(headerButton("⤢") { if (mode == "focus" && focused == id) { mode = "grid"; applyLayout() } else { focused = id; mode = "focus"; applyLayout() } })
        acc.root.addView(head, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(28)))

        acc.web = createGameWebView(acc)
        acc.root.addView(acc.web, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        accounts[id] = acc
        grid.addView(acc.root)
        refreshHeader(acc)

        // Carga escalonada: as quatro baixando os assets e resolvendo o Turnstile juntas fica lento.
        val delay = ((id - 1) * 4000L - (System.currentTimeMillis() - startedAt)).coerceAtLeast(0)
        main.postDelayed({ if (accounts[id] === acc) acc.web.loadUrl(GAME_URL) }, delay)
    }

    private fun profileName(id: Int) = "account$id"

    private fun configureWebView(web: WebView) {
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            @Suppress("DEPRECATION")
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            loadWithOverviewMode = true
            useWideViewPort = true
            builtInZoomControls = true
            displayZoomControls = false
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
        }
        // Sem o cabeçalho X-Requested-With (denuncia a WebView para o login do Google).
        if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
            WebSettingsCompat.setRequestedWithHeaderOriginAllowList(web.settings, emptySet())
        }
        web.setBackgroundColor(COLOR_BG)
    }

    // ---- login com Google ------------------------------------------------------------------------
    // O Google recusa OAuth dentro de WebView ("disallowed_useragent" / "navegador pode não ser
    // seguro"), reconhecendo pelo "; wv" do UA e pela marca "Android WebView" dos client hints.
    // Só enquanto a conta está nas páginas do Google ela se apresenta como o Chrome do celular; ao
    // voltar para o pokeidle.io o UA padrão volta (o Turnstile do jogo não aceita UA trocado).

    private val chromeUA by lazy {
        val major = Regex("Chrome/(\\d+)").find(WebSettings.getDefaultUserAgent(this))?.groupValues?.get(1) ?: "131"
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/$major.0.0.0 Mobile Safari/537.36"
    }
    private var webViewUaMeta: UserAgentMetadata? = null

    private fun isGoogle(host: String?): Boolean {
        val h = host ?: return false
        return Regex("(^|\\.)google\\.[a-z.]+$").containsMatchIn(h) || h == "youtube.com" || h.endsWith(".youtube.com") ||
            h.endsWith(".gstatic.com")
    }

    /** Troca o UA da WebView para o modo Google (ou volta ao padrão). true = mudou. */
    private fun setGoogleMode(web: WebView, google: Boolean): Boolean {
        val s = web.settings
        if ((s.userAgentString == chromeUA) == google) return false
        val metaOk = WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)
        if (google) {
            s.userAgentString = chromeUA
            if (metaOk) runCatching {
                val meta = WebSettingsCompat.getUserAgentMetadata(s)
                if (webViewUaMeta == null) webViewUaMeta = meta
                val brands = meta.brandVersionList.map { b ->
                    if (b.brand.contains("WebView")) UserAgentMetadata.BrandVersion.Builder(b).setBrand("Google Chrome").build() else b
                }
                WebSettingsCompat.setUserAgentMetadata(s, UserAgentMetadata.Builder(meta).setBrandVersionList(brands).build())
            }
        } else {
            s.userAgentString = null // UA padrão
            if (metaOk) webViewUaMeta?.let { m -> runCatching { WebSettingsCompat.setUserAgentMetadata(s, m) } }
        }
        return true
    }

    /**
     * Navegação de uma WebView de conta (ou da janela de login dela). Ao entrar ou sair do Google a
     * navegação é refeita com o UA certo: trocar o UA não vale para o pedido que já está em curso.
     */
    private fun routeNavigation(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url
        if (!isInApp(url)) {
            if (url.scheme == "http" || url.scheme == "https") startActivity(Intent(Intent.ACTION_VIEW, url))
            return true
        }
        if (setGoogleMode(view, isGoogle(url.host)) && request.method.equals("GET", ignoreCase = true)) {
            view.loadUrl(url.toString())
            return true
        }
        return false
    }

    private fun createGameWebView(acc: Account): WebView {
        val web = WebView(this)
        // Cada conta num perfil próprio: cookies, localStorage e IndexedDB separados.
        ProfileStore.getInstance().getOrCreateProfile(profileName(acc.id))
        WebViewCompat.setProfile(web, profileName(acc.id))
        configureWebView(web)
        WebViewCompat.getProfile(web).cookieManager.setAcceptThirdPartyCookies(web, true)
        if (!noInject) host.setupAccountWebView(web)

        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                routeNavigation(view, request)
            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) { acc.loading = true; refreshHeader(acc) }
            override fun onPageFinished(view: WebView, url: String?) { acc.loading = false; refreshHeader(acc) }
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                // O renderer da conta caiu: troca a WebView por uma nova e recarrega o jogo.
                recreateWebView(acc)
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView, title: String?) { acc.title = title.orEmpty(); refreshHeader(acc) }
            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
                openPopupWindow(acc, resultMsg)
                return true
            }
        }
        return web
    }

    private fun recreateWebView(acc: Account) {
        val old = acc.web
        host.forget(old)
        acc.root.removeView(old)
        old.destroy()
        acc.web = createGameWebView(acc)
        acc.root.addView(acc.web, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        main.postDelayed({ acc.web.loadUrl(GAME_URL) }, 2000)
    }

    /** Login com Discord/Google etc.: janela que usa o mesmo perfil (cookies) da conta. */
    private fun openPopupWindow(acc: Account, resultMsg: Message) {
        val child = WebView(this)
        WebViewCompat.setProfile(child, profileName(acc.id))
        configureWebView(child)
        WebViewCompat.getProfile(child).cookieManager.setAcceptThirdPartyCookies(child, true)
        val dialog = Dialog(this, android.R.style.Theme_Material_NoActionBar)
        child.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                routeNavigation(view, request)
        }
        child.webChromeClient = object : WebChromeClient() {
            override fun onCloseWindow(window: WebView) { dialog.dismiss() }
        }
        dialog.setContentView(child)
        dialog.setOnDismissListener { child.destroy() }
        dialog.show()
        (resultMsg.obj as WebView.WebViewTransport).webView = child
        resultMsg.sendToTarget()
    }

    private fun isInApp(url: Uri): Boolean {
        val h = url.host ?: return false
        return h == "pokeidle.io" || h.endsWith(".pokeidle.io") || h == "challenges.cloudflare.com" ||
            isGoogle(h) || h == "discord.com" || h.endsWith(".discord.com")
    }

    private fun destroyAccount(id: Int) {
        val acc = accounts.remove(id) ?: return
        host.forget(acc.web)
        grid.removeView(acc.root)
        acc.web.destroy()
    }

    private fun refreshHeader(acc: Account) {
        acc.name.text = accountName(acc.id)
        acc.status.text = if (acc.loading) "carregando…" else acc.title
        renderTabs()
    }

    private fun focus(id: Int) {
        if (accounts[id] == null) return
        focused = id
        applyLayout()
    }

    private fun applyLayout() {
        grid.mode = mode
        grid.focusedView = accounts[focused]?.root
        grid.ordered = (1..count).mapNotNull { accounts[it]?.root }
        grid.requestLayout()
        renderTabs()
        accounts.values.forEach { it.root.translationZ = if (it.id == focused) dp(2).toFloat() else 0f }
    }

    private fun rename(id: Int) {
        val input = EditText(this).apply { setText(accountName(id)); setSelection(text.length) }
        AlertDialog.Builder(this).setTitle("Nome da conta $id").setView(input)
            .setPositiveButton("Salvar") { _, _ ->
                prefs.edit().putString("name_$id", input.text.toString().trim().take(32).ifEmpty { "Conta $id" }).apply()
                accounts[id]?.let { refreshHeader(it) }
            }
            .setNegativeButton("Cancelar", null).show()
    }

    private fun showMenu(anchor: View) {
        val id = focused
        val menu = PopupMenu(this, anchor)
        val m = menu.menu
        m.add(0, 1, 0, "Recarregar ${accountName(id)}")
        m.add(0, 2, 0, "Voltar à página do jogo")
        m.add(0, 3, 0, "Renomear ${accountName(id)}")
        val countMenu = m.addSubMenu(0, 4, 0, "Contas abertas: $count")
        for (n in 1..MAX_ACCOUNTS) countMenu.add(1, 100 + n, n, "$n").setCheckable(true).isChecked = n == count
        countMenu.setGroupCheckable(1, true, true)
        m.add(0, 5, 0, "Manter rodando em segundo plano").setCheckable(true).isChecked = prefs.getBoolean("keepAlive", true)
        m.add(0, 6, 0, "Manter tela ligada").setCheckable(true).isChecked = prefs.getBoolean("keepScreenOn", false)
        m.add(0, 7, Menu.NONE, "Sair da ${accountName(id)} (limpar dados)")
        m.add(0, 8, Menu.NONE, "Verificar atualização (v${BuildConfig.VERSION_NAME})")
        menu.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                1 -> accounts[id]?.web?.reload()
                2 -> accounts[id]?.web?.loadUrl(GAME_URL)
                3 -> rename(id)
                5 -> { prefs.edit().putBoolean("keepAlive", !item.isChecked).apply(); applyKeepAlive() }
                6 -> {
                    val on = !item.isChecked
                    prefs.edit().putBoolean("keepScreenOn", on).apply()
                    if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
                7 -> confirmLogout(id)
                8 -> Updater.check(this, manual = true)
                in 101..104 -> { count = item.itemId - 100; syncAccounts(); applyLayout(); applyKeepAlive() }
            }
            true
        }
        menu.show()
    }

    /** Confere os releases do GitHub agora (após [delayMs]) e depois a cada 6 h: o app fica aberto por dias. */
    private fun scheduleUpdateCheck(delayMs: Long) {
        main.postDelayed({
            if (isFinishing) return@postDelayed
            Updater.check(this, manual = false)
            scheduleUpdateCheck(6 * 3600 * 1000L)
        }, delayMs)
    }

    private fun confirmLogout(id: Int) {
        AlertDialog.Builder(this)
            .setTitle("Sair da ${accountName(id)}?")
            .setMessage("Apaga cookies e dados do site só desta conta. As outras não são afetadas e as configurações do Assistente ficam.")
            .setPositiveButton("Sair e limpar") { _, _ ->
                val acc = accounts[id] ?: return@setPositiveButton
                val profile = WebViewCompat.getProfile(acc.web)
                profile.cookieManager.removeAllCookies { profile.webStorage.deleteAllData(); acc.web.clearCache(true); acc.web.loadUrl(GAME_URL) }
            }
            .setNegativeButton("Cancelar", null).show()
    }

    private fun applyKeepAlive() {
        if (prefs.getBoolean("keepAlive", true)) {
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
            }
            KeepAliveService.start(this, count)
        } else KeepAliveService.stop(this)
    }

    // ---- páginas das extensões -----------------------------------------------------------------

    private fun createExtPageWebView(extId: String, role: String, accountId: Int?): WebView {
        val web = WebView(this)
        configureWebView(web)
        web.settings.useWideViewPort = false
        web.settings.loadWithOverviewMode = false
        host.setupExtPageWebView(web, extId, role, accountId)
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                assetLoader.shouldInterceptRequest(request.url)
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.host == "appassets.androidplatform.net") return false
                startActivity(Intent(Intent.ACTION_VIEW, request.url))
                return true
            }
        }
        return web
    }

    private fun startBackgrounds() {
        for (i in 0 until host.plan.length()) {
            val ext = host.plan.getJSONObject(i)
            if (ext.getJSONArray("background").length() == 0) continue
            val extId = ext.getString("extId")
            val web = createExtPageWebView(extId, "background", null)
            // Fica anexada (1px, invisível ao usuário) para o JS do background rodar normalmente.
            rootView.addView(web, FrameLayout.LayoutParams(1, 1, Gravity.BOTTOM or Gravity.END))
            web.alpha = 0f
            web.loadUrl("${ExtHost.APPASSETS}/assets/ext/$extId/__pih_background.html")
            backgrounds.add(web)
        }
    }

    private fun openPanel(accountId: Int) {
        val ext = (0 until host.plan.length()).map { host.plan.getJSONObject(it) }.firstOrNull { !it.isNull("popup") } ?: return
        closePanel()
        val extId = ext.getString("extId")
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#10151d"))
            elevation = dp(12).toFloat()
            isClickable = true
        }
        val head = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(COLOR_HEAD); setPadding(dp(12), 0, dp(4), 0)
        }
        head.addView(TextView(this).apply {
            text = "${ext.optString("name")} — ${accountName(accountId)}"
            setTextColor(COLOR_TEXT); setTypeface(typeface, Typeface.BOLD); textSize = 13f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        head.addView(headerButton("✕") { closePanel() })
        box.addView(head, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(40)))
        val web = createExtPageWebView(extId, "popup", accountId)
        box.addView(web, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        // Tablet: painel à direita (como no desktop). Celular: tela cheia.
        val lp = if (isTablet()) FrameLayout.LayoutParams(dp(430), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.END)
        else FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        rootView.addView(box, lp)
        web.loadUrl("${ExtHost.APPASSETS}/assets/ext/$extId/${ext.getString("popup")}")
        panel = box
        panelWeb = web
    }

    private fun closePanel() {
        panelWeb?.let { host.forget(it); it.destroy() }
        panel?.let { rootView.removeView(it) }
        panel = null
        panelWeb = null
    }

    // ---- ExtHost.Accounts ----------------------------------------------------------------------

    override fun tabFor(id: Int): JSONObject? {
        val acc = accounts[id] ?: return null
        return JSONObject()
            .put("id", id).put("index", id - 1).put("windowId", 1)
            .put("active", mode == "grid" || focused == id).put("highlighted", focused == id)
            .put("url", acc.web.url.orEmpty()).put("title", acc.web.title.orEmpty())
            .put("status", if (acc.loading) "loading" else "complete")
            .put("cookieStoreId", "pih-account-$id").put("incognito", false)
    }

    override fun allTabs(): JSONArray = JSONArray().apply { (1..count).forEach { id -> tabFor(id)?.let { put(it) } } }

    override fun accountFor(view: WebView): Int? = accounts.values.firstOrNull { it.web === view }?.id
}

/**
 * Grade 2x2 (ou 2x1 / 1x1) das contas. No modo Foco todas continuam com tamanho cheio e visíveis,
 * só a focada fica por cima: assim o Chromium não trata as outras como página escondida e não
 * estrangula os timers (compra automática, /hunt e o próprio jogo seguem no ritmo normal).
 */
class AccountsLayout(context: Context) : ViewGroup(context) {
    var mode = "grid"
    var focusedView: View? = null
    var ordered: List<View> = emptyList()
    private val gap = (4 * context.resources.displayMetrics.density).toInt()

    private fun rects(w: Int, h: Int): Map<View, IntArray> {
        val views = ordered.filter { it.parent === this }
        if (views.isEmpty()) return emptyMap()
        if (mode == "focus") return views.associateWith { intArrayOf(0, 0, w, h) }
        val n = views.size
        val portrait = h > w
        val cols = when { n == 1 -> 1; n == 2 && portrait -> 1; else -> 2 }
        val rows = (n + cols - 1) / cols
        val cw = (w - gap * (cols - 1)) / cols
        val ch = (h - gap * (rows - 1)) / rows
        return views.withIndex().associate { (i, v) ->
            val c = i % cols; val r = i / cols
            v to intArrayOf(c * (cw + gap), r * (ch + gap), c * (cw + gap) + cw, r * (ch + gap) + ch)
        }
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val w = MeasureSpec.getSize(widthMeasureSpec)
        val h = MeasureSpec.getSize(heightMeasureSpec)
        val r = rects(w, h)
        for (i in 0 until childCount) {
            val v = getChildAt(i)
            val rect = r[v] ?: intArrayOf(0, 0, 0, 0)
            v.measure(MeasureSpec.makeMeasureSpec(rect[2] - rect[0], MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(rect[3] - rect[1], MeasureSpec.EXACTLY))
        }
        setMeasuredDimension(w, h)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val rect = rects(r - l, b - t)
        for (i in 0 until childCount) {
            val v = getChildAt(i)
            val x = rect[v] ?: intArrayOf(0, 0, 0, 0)
            v.layout(x[0], x[1], x[2], x[3])
        }
    }
}
