package io.github.pokeidlecompanion

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors

/**
 * O "navegador" das extensões no Android: o mesmo papel do desktop/src/ext-host.js.
 * Guarda storage.local em disco, roteia runtime/tabs.sendMessage entre conta, popup e background,
 * e faz o fetch das extensões fora da CSP da página.
 */
class ExtHost(private val context: Context, private val accounts: Accounts) {

    interface Accounts {
        fun tabFor(id: Int): JSONObject?
        fun allTabs(): JSONArray
        fun accountFor(view: WebView): Int?
    }

    companion object {
        const val TAG = "PihExtHost"
        const val APPASSETS = "https://appassets.androidplatform.net"
        private const val NO_RECEIVER = "Could not establish connection. Receiving end does not exist."
    }

    private class Ctx(
        val view: WebView, val proxy: JavaScriptReplyProxy, val extId: String,
        val role: String, val accountId: Int?, val isMainFrame: Boolean,
    )

    private data class ExtPage(val extId: String, val role: String, val accountId: Int?)

    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newFixedThreadPool(3)
    private val contexts = mutableListOf<Ctx>()
    private val extPages = HashMap<WebView, ExtPage>()
    private val pending = HashMap<String, (JSONObject) -> Unit>()
    private val storages = HashMap<String, ExtStorage>()

    val plan: JSONArray = JSONArray(context.assets.open("plan.json").bufferedReader().use { it.readText() })
    private val injectJs: String = context.assets.open("android-inject.js").bufferedReader().use { it.readText() }
    private val extIds = (0 until plan.length()).map { plan.getJSONObject(it).getString("extId") }.toSet()

    /** Origens onde as extensões têm content scripts (ex.: https://pokeidle.io), lidas do plano. */
    val contentOrigins: Set<String> = buildSet {
        for (i in 0 until plan.length()) {
            val scripts = plan.getJSONObject(i).getJSONArray("scripts")
            for (j in 0 until scripts.length()) {
                val matches = scripts.getJSONObject(j).getJSONArray("matches")
                for (k in 0 until matches.length()) originFromRegex(matches.getString(k))?.let { add(it) }
            }
        }
    }

    private fun originFromRegex(re: String): String? {
        // ^https://pokeidle\.io/.*$  ->  https://pokeidle.io
        val m = Regex("""^\^(https?)://([^/]+?)/""").find(re) ?: return null
        val host = m.groupValues[2].replace("\\.", ".")
        if (host.contains('[') || host.contains('(') || host.contains('*')) return null
        return "${m.groupValues[1]}://$host"
    }

    fun extInfo(extId: String): JSONObject? =
        (0 until plan.length()).map { plan.getJSONObject(it) }.firstOrNull { it.getString("extId") == extId }

    // ---- preparação das WebViews ---------------------------------------------------------------

    /** WebView de uma conta: content scripts nas origens do jogo. */
    @SuppressLint("RequiresFeature")
    fun setupAccountWebView(view: WebView) {
        WebViewCompat.addWebMessageListener(view, "__pihNative", contentOrigins, listener)
        WebViewCompat.addDocumentStartJavaScript(view, injectJs, contentOrigins)
    }

    /** WebView de página de extensão (popup/background), servida de appassets. */
    @SuppressLint("RequiresFeature")
    fun setupExtPageWebView(view: WebView, extId: String, role: String, accountId: Int?) {
        extPages[view] = ExtPage(extId, role, accountId)
        val pageInfo = JSONObject().put("role", role).put("extId", extId).toString()
        WebViewCompat.addDocumentStartJavaScript(view, "window.__pihPage=$pageInfo;", setOf(APPASSETS))
        // iframes de sites com content scripts dentro da página da extensão (guia de hunts do popup)
        WebViewCompat.addDocumentStartJavaScript(view, "window.__pihInjectSubframes=true;", contentOrigins)
        WebViewCompat.addWebMessageListener(view, "__pihNative", contentOrigins + APPASSETS, listener)
        WebViewCompat.addDocumentStartJavaScript(view, injectJs, contentOrigins + APPASSETS)
    }

    fun forget(view: WebView) {
        extPages.remove(view)
        contexts.removeAll { it.view === view }
    }

    // ---- mensagens vindas do JS ----------------------------------------------------------------

    private val listener = WebViewCompat.WebMessageListener { view, message, _, isMainFrame, replyProxy ->
        val data = message.data ?: return@WebMessageListener
        val req = try { JSONObject(data) } catch (e: Exception) { return@WebMessageListener }
        val id = req.optInt("id")
        val method = req.optString("method")
        val args = req.optJSONObject("args") ?: JSONObject()
        val respond: (Any?, String?) -> Unit = { result, error ->
            val out = JSONObject().put("kind", "reply").put("id", id)
            if (error != null) out.put("error", error) else out.put("result", result ?: JSONObject.NULL)
            main.post { try { replyProxy.postMessage(out.toString()) } catch (e: Exception) { Log.w(TAG, "reply", e) } }
        }
        try {
            handle(view, isMainFrame, replyProxy, method, args, respond)
        } catch (e: Exception) {
            Log.e(TAG, "erro em $method", e)
            respond(null, e.message ?: e.toString())
        }
    }

    private fun callerOf(view: WebView, proxy: JavaScriptReplyProxy, extId: String, isMainFrame: Boolean): Ctx {
        contexts.firstOrNull { it.proxy == proxy && it.extId == extId }?.let { return it }
        val page = extPages[view]
        return if (page != null && isMainFrame) Ctx(view, proxy, extId, page.role, page.accountId, true)
        else Ctx(view, proxy, extId, "content", accounts.accountFor(view), isMainFrame)
    }

    private fun handle(
        view: WebView, isMainFrame: Boolean, proxy: JavaScriptReplyProxy,
        method: String, args: JSONObject, respond: (Any?, String?) -> Unit,
    ) {
        val extId = args.optString("extId")
        if (extId !in extIds) return respond(null, "extensão desconhecida: $extId")
        val caller = callerOf(view, proxy, extId, isMainFrame)
        when (method) {
            "ctx.register" -> {
                // Um contexto por (WebView, extensão, papel, frame principal?): o documento novo
                // substitui o da navegação anterior.
                contexts.removeAll { it.view === view && it.extId == extId && it.role == caller.role && it.isMainFrame == isMainFrame }
                contexts.add(Ctx(view, proxy, extId, caller.role, caller.accountId, isMainFrame))
                respond(true, null)
            }
            "storage.get" -> respond(storage(extId).get(args.opt("keys")), null)
            "storage.set" -> { broadcast(extId, storage(extId).set(args.optJSONObject("items") ?: JSONObject())); respond(true, null) }
            "storage.remove" -> { broadcast(extId, storage(extId).remove(args.opt("keys"))); respond(true, null) }
            "storage.clear" -> { broadcast(extId, storage(extId).clear()); respond(true, null) }
            "runtime.sendMessage" -> whenBackgroundReady(extId) {
                val targets = contexts.filter { it.extId == extId && (it.role == "background" || it.role == "popup") && it.view !== view }
                if (targets.isEmpty()) respond(JSONObject().put("error", NO_RECEIVER), null)
                else firstResponse(targets, args.opt("msg"), senderFor(caller)) { respond(it, null) }
            }
            "tabs.sendMessage" -> {
                val tabId = args.optInt("tabId", -1)
                val target = contexts.lastOrNull { it.extId == extId && it.role == "content" && it.isMainFrame && it.accountId == tabId }
                    ?: return respond(JSONObject().put("error", NO_RECEIVER), null)
                firstResponse(listOf(target), args.opt("msg"), senderFor(caller)) { respond(it, null) }
            }
            "tabs.query" -> {
                val tabs = if (caller.role == "popup" && caller.accountId != null)
                    JSONArray().apply { accounts.tabFor(caller.accountId)?.let { put(it) } }
                else accounts.allTabs()
                respond(tabs, null)
            }
            "tabs.get" -> respond(accounts.tabFor(args.optInt("tabId", -1)), null)
            "tabs.create" -> {
                val url = args.optJSONObject("props")?.optString("url").orEmpty()
                if (url.startsWith("http")) context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                respond(null, null)
            }
            "runtime.reply" -> {
                pending.remove(args.optString("reqId"))?.invoke(args)
                respond(true, null)
            }
            "net.fetch" -> fetch(args, respond)
            else -> respond(null, "método não suportado: $method")
        }
    }

    /** Se a extensão declara background, espera (até 10 s) ele registrar antes de entregar. */
    private fun whenBackgroundReady(extId: String, tries: Int = 100, block: () -> Unit) {
        val declares = (extInfo(extId)?.optJSONArray("background")?.length() ?: 0) > 0
        val ready = contexts.any { it.extId == extId && it.role == "background" }
        if (!declares || ready || tries <= 0) return block()
        main.postDelayed({ whenBackgroundReady(extId, tries - 1, block) }, 100)
    }

    private fun senderFor(c: Ctx): JSONObject {
        val url = c.view.url.orEmpty()
        return if (c.role == "content") JSONObject().put("id", c.extId).put("url", url).put("frameId", 0)
            .put("origin", runCatching { Uri.parse(url).let { "${it.scheme}://${it.host}" } }.getOrDefault(""))
            .put("tab", c.accountId?.let { accounts.tabFor(it) } ?: JSONObject.NULL)
        else JSONObject().put("id", c.extId).put("url", url).put("origin", "$APPASSETS")
    }

    private fun deliver(target: Ctx, msg: Any?, sender: JSONObject, cb: (JSONObject) -> Unit) {
        val reqId = UUID.randomUUID().toString()
        var done = false
        val finish: (JSONObject) -> Unit = { if (!done) { done = true; pending.remove(reqId); cb(it) } }
        pending[reqId] = finish
        main.postDelayed({ finish(JSONObject().put("noResponse", true)) }, 30_000)
        val event = JSONObject().put("extId", target.extId).put("kind", "deliver").put("reqId", reqId)
            .put("msg", msg ?: JSONObject.NULL).put("sender", sender)
        post(target, event)
    }

    private fun firstResponse(targets: List<Ctx>, msg: Any?, sender: JSONObject, cb: (JSONObject) -> Unit) {
        var left = targets.size
        var done = false
        for (t in targets) deliver(t, msg, sender) { r ->
            if (done) return@deliver
            if (!r.optBoolean("noResponse")) {
                done = true
                val out = JSONObject()
                if (r.has("error")) out.put("error", r.get("error")) else out.put("response", r.opt("response") ?: JSONObject.NULL)
                cb(out)
            } else if (--left == 0) { done = true; cb(JSONObject()) }
        }
    }

    private fun post(target: Ctx, event: JSONObject) {
        val text = JSONObject().put("kind", "event").put("event", event).toString()
        main.post { try { target.proxy.postMessage(text) } catch (e: Exception) { Log.w(TAG, "post", e) } }
    }

    private fun broadcast(extId: String, changes: JSONObject) {
        if (changes.length() == 0) return
        val event = JSONObject().put("extId", extId).put("kind", "storageChanged").put("changes", changes)
        contexts.filter { it.extId == extId }.distinctBy { it.proxy }.forEach { post(it, event) }
    }

    private fun fetch(args: JSONObject, respond: (Any?, String?) -> Unit) {
        val url = args.optString("url")
        if (!url.startsWith("https://")) return respond(JSONObject().put("error", "só https"), null)
        io.execute {
            val result = try {
                val conn = URL(url).openConnection() as HttpURLConnection
                conn.requestMethod = args.optString("method", "GET")
                conn.connectTimeout = 10_000
                conn.readTimeout = 15_000
                conn.useCaches = false
                args.optJSONObject("headers")?.let { h -> h.keys().forEach { k -> conn.setRequestProperty(k, h.optString(k)) } }
                val body = args.opt("body")
                if (body is String) { conn.doOutput = true; conn.outputStream.use { it.write(body.toByteArray()) } }
                val status = conn.responseCode
                val stream = if (status >= 400) conn.errorStream else conn.inputStream
                val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
                val headers = JSONObject()
                conn.headerFields.forEach { (k, v) -> if (k != null) headers.put(k.lowercase(), v.joinToString(", ")) }
                JSONObject().put("status", status).put("statusText", conn.responseMessage ?: "").put("headers", headers).put("body", text)
            } catch (e: Exception) {
                JSONObject().put("error", e.message ?: e.toString())
            }
            main.post { respond(result, null) }
        }
    }

    // ---- storage.local -------------------------------------------------------------------------

    private fun storage(extId: String) = storages.getOrPut(extId) {
        ExtStorage(File(context.filesDir, "ext-storage/$extId.json"), main)
    }

    fun flush() = storages.values.forEach { it.flush() }

    /** Limpa o storage das extensões? Não: as configurações do Assistente ficam por conta (chave context:*). */
    class ExtStorage(private val file: File, private val handler: Handler) {
        private val data: JSONObject = try { JSONObject(file.readText()) } catch (e: Exception) { JSONObject() }
        private val saver = Runnable { flush() }

        fun get(keys: Any?): JSONObject {
            val out = JSONObject()
            when (keys) {
                null, JSONObject.NULL -> data.keys().forEach { out.put(it, data.get(it)) }
                is String -> if (data.has(keys)) out.put(keys, data.get(keys))
                is JSONArray -> for (i in 0 until keys.length()) keys.optString(i).let { if (data.has(it)) out.put(it, data.get(it)) }
                is JSONObject -> keys.keys().forEach { k -> out.put(k, if (data.has(k)) data.get(k) else keys.get(k)) }
            }
            return JSONObject(out.toString()) // cópia
        }

        fun set(items: JSONObject): JSONObject {
            val changes = JSONObject()
            items.keys().forEach { k ->
                // Valor igual ao atual: nada a salvar nem avisar.
                if (data.has(k) && data.get(k).toString() == items.get(k).toString()) return@forEach
                val change = JSONObject().put("newValue", items.get(k))
                if (data.has(k)) change.put("oldValue", data.get(k))
                changes.put(k, change)
                data.put(k, items.get(k))
            }
            if (changes.length() > 0) save()
            return changes
        }

        fun remove(keys: Any?): JSONObject {
            val list = when (keys) { is String -> listOf(keys); is JSONArray -> (0 until keys.length()).map { keys.optString(it) }; else -> emptyList() }
            val changes = JSONObject()
            list.filter { data.has(it) }.forEach { k -> changes.put(k, JSONObject().put("oldValue", data.get(k))); data.remove(k) }
            save()
            return changes
        }

        fun clear(): JSONObject = remove(JSONArray(data.keys().asSequence().toList()))

        private fun save() { handler.removeCallbacks(saver); handler.postDelayed(saver, 300) }

        fun flush() {
            handler.removeCallbacks(saver)
            file.parentFile?.mkdirs()
            val tmp = File(file.path + ".tmp")
            tmp.writeText(data.toString())
            tmp.renameTo(file)
        }
    }
}
