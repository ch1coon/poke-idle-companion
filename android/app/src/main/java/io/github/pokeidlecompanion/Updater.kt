package io.github.pokeidlecompanion

import android.app.Activity
import android.app.AlertDialog
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Atualização pelos releases do GitHub: lê o último release publicado, compara com a versão
 * instalada e, se houver APK novo, baixa e instala com o PackageInstaller (o Android pede
 * confirmação ao usuário). Só funciona entre APKs assinados com a mesma chave de release.
 */
object Updater {
    private const val REPO = "ch1coon/poke-idle-companion"
    private const val API = "https://api.github.com/repos/$REPO/releases/latest"
    private val main = Handler(Looper.getMainLooper())
    private var busy = false

    data class Release(val version: String, val apkUrl: String, val notes: String)

    /** [manual] = pedido pelo menu: avisa também quando já está na versão mais nova. */
    fun check(activity: Activity, manual: Boolean) {
        if (busy) return
        busy = true
        thread(name = "pih-update-check") {
            val result = runCatching { fetchLatest() }
            main.post {
                busy = false
                if (activity.isFinishing) return@post
                val release = result.getOrNull()
                when {
                    result.isFailure -> if (manual) toast(activity, "Não consegui verificar atualizações: ${result.exceptionOrNull()?.message}")
                    release == null -> if (manual) toast(activity, "Nenhuma versão publicada ainda.")
                    !isNewer(release.version, BuildConfig.VERSION_NAME) -> if (manual) toast(activity, "Você já está na versão mais nova (${BuildConfig.VERSION_NAME}).")
                    !manual && prefs(activity).getString("skipVersion", null) == release.version -> Unit
                    else -> offer(activity, release)
                }
            }
        }
    }

    private fun prefs(c: Context) = c.getSharedPreferences("cfg", Context.MODE_PRIVATE)

    private fun fetchLatest(): Release? {
        val conn = URL(API).openConnection() as HttpURLConnection
        conn.setRequestProperty("Accept", "application/vnd.github+json")
        conn.setRequestProperty("User-Agent", "PokeIdleCompanion-Android")
        conn.connectTimeout = 10_000
        conn.readTimeout = 15_000
        if (conn.responseCode == 404) return null
        if (conn.responseCode != 200) throw IllegalStateException("HTTP ${conn.responseCode}")
        val json = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
        val assets = json.optJSONArray("assets") ?: return null
        val apk = (0 until assets.length()).map { assets.getJSONObject(it) }
            .firstOrNull { it.optString("name").endsWith(".apk") } ?: return null
        return Release(
            version = json.optString("tag_name").removePrefix("v"),
            apkUrl = apk.optString("browser_download_url"),
            notes = json.optString("body").take(1500),
        )
    }

    fun isNewer(candidate: String, current: String): Boolean {
        val a = candidate.split(".", "-").map { it.toIntOrNull() ?: 0 }
        val b = current.split(".", "-").map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(a.size, b.size)) {
            val x = a.getOrElse(i) { 0 }; val y = b.getOrElse(i) { 0 }
            if (x != y) return x > y
        }
        return false
    }

    private fun offer(activity: Activity, release: Release) {
        AlertDialog.Builder(activity)
            .setTitle("Nova versão ${release.version}")
            .setMessage("Você está na ${BuildConfig.VERSION_NAME}.\n\n${release.notes}".trim())
            .setPositiveButton("Atualizar") { _, _ -> download(activity, release) }
            .setNegativeButton("Depois", null)
            .setNeutralButton("Pular esta versão") { _, _ -> prefs(activity).edit().putString("skipVersion", release.version).apply() }
            .show()
    }

    private fun download(activity: Activity, release: Release) {
        val progress = AlertDialog.Builder(activity).setTitle("Baixando ${release.version}…").setMessage("0%").setCancelable(false).show()
        thread(name = "pih-update-download") {
            val file = File(activity.cacheDir, "update.apk")
            val result = runCatching {
                val conn = URL(release.apkUrl).openConnection() as HttpURLConnection
                conn.instanceFollowRedirects = true
                conn.setRequestProperty("User-Agent", "PokeIdleCompanion-Android")
                val total = conn.contentLengthLong
                conn.inputStream.use { input ->
                    file.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        var done = 0L
                        var lastPct = -1
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            done += n
                            val pct = if (total > 0) (done * 100 / total).toInt() else -1
                            if (pct != lastPct) { lastPct = pct; main.post { progress.setMessage(if (pct >= 0) "$pct%" else "${done / 1024} KB") } }
                        }
                    }
                }
            }
            main.post {
                progress.dismiss()
                if (result.isFailure) toast(activity, "Falha ao baixar: ${result.exceptionOrNull()?.message}")
                else install(activity, file)
            }
        }
    }

    private fun install(context: Context, apk: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(context.packageName)
        val sessionId = installer.createSession(params)
        installer.openSession(sessionId).use { session ->
            session.openWrite("base.apk", 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val callback = PendingIntent.getBroadcast(context, sessionId, Intent(context, UpdateReceiver::class.java), flags)
            session.commit(callback.intentSender)
        }
    }

    fun toast(context: Context, text: String) = Toast.makeText(context, text, Toast.LENGTH_LONG).show()
}

/** Resultado da instalação: abre a tela de confirmação do Android ou mostra o erro. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                else intent.getParcelableExtra(Intent.EXTRA_INTENT)) ?: return
                context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS -> Unit // o app é reiniciado na versão nova
            else -> {
                val msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "erro desconhecido"
                Updater.toast(context, "Atualização não instalada: $msg")
            }
        }
    }
}
