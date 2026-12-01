// What the app's runs share: the qemu binary, its probed caps, the run
// directories and what each run's environment gets from the phone.
package io.github.siemens_mobile_hacks.pmb887x

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.res.AssetManager
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.util.Log
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.security.SecureRandom

private const val TAG = "pmb887x"

class Hello(val version: Int, val caps: Int)

class Host(private val ctx: Context) {
    // Apps targeting API 29+ may not execute files in their data directory;
    // the native library directory, where the installer extracts jniLibs, is
    // the exception.
    val qemu = File(ctx.applicationInfo.nativeLibraryDir, "libqemu-system-arm.so")
    // a ?qargs=/?env= experiment gets through, as PMB_DEV=1 on the desktop
    val dev = (ctx.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0

    @Volatile private var hello: Hello? = null
    private val random = SecureRandom()

    // Run directories sit right under no_backup: not the cache, which Clear
    // cache or a low-storage trim empties under a running qemu (its flash
    // and card would never come back). The socket in one must fit sun_path's
    // 108 bytes.
    private val runs = ctx.noBackupFilesDir

    fun newRunDir(prefix: String = "run-"): File {
        val name = prefix + "%08x".format(random.nextInt())
        return File(runs, name).apply { mkdirs() }
    }

    // what the system killed with the app last time (and the cache's, where
    // runs were before); true when that was a run, which the page then says
    // has ended: a run that ends any other way removes its own directory
    fun removeStaleRuns(): Boolean {
        var run = false
        for (d in listOf(runs, ctx.cacheDir)) {
            d.listFiles()?.filter { it.name.startsWith("run-") || it.name.startsWith("probe-") }
                ?.forEach {
                    if (it.name.startsWith("run-")) run = true
                    it.deleteRecursively()
                }
        }
        return run
    }

    // What the binary can do: its HELLO, read off a run with no machine, once
    // per install of the app (the binary comes with it). Blocks: not on the
    // main thread.
    fun hello(): Hello {
        hello?.let { return it }
        synchronized(this) {
            hello?.let { return it }
            val prefs = ctx.getSharedPreferences("probe", Context.MODE_PRIVATE)
            val key = ctx.packageManager.getPackageInfo(ctx.packageName, 0).lastUpdateTime.toString()
            val h = if (prefs.getString("key", null) == key) {
                Hello(prefs.getInt("version", 0), prefs.getInt("caps", 0))
            } else {
                probe().also {
                    prefs.edit().putString("key", key).putInt("version", it.version).putInt("caps", it.caps).apply()
                }
            }
            hello = h
            return h
        }
    }

    private fun probe(): Hello {
        val dir = newRunDir("probe-")
        val sock = File(dir, "pg.sock")
        val cmd = listOf(qemu.path, "-machine", "none", "-nodefaults", "-display", "page,chardev=pg") +
            linkArgs(sock) + listOf("-monitor", "none", "-serial", "none")
        val p = qemuProcess(cmd, dir, emptyMap(), runEnv(dir)).start()
        val err = StringBuffer()
        Thread {
            try {
                p.inputStream.bufferedReader(Charsets.UTF_8).forEachLine { err.append(it).append('\n') }
            } catch (_: IOException) {
                // kill9() below closes the stream under the read; an
                // exception left to end a thread ends the app
            }
        }.start()
        try {
            val s = connectLink(sock) { p.isAlive }
                ?: throw IOException("qemu exited before its HELLO: ${err.trim().lines().lastOrNull() ?: ""}")
            s.use {
                it.soTimeout = 15_000
                var got: Hello? = null
                val d = Deframer { m ->
                    if (got == null && m[0].toInt() == Proto.Q_HELLO && m.size >= 9) got = Hello(u16(m, 1), u32(m, 5).toInt())
                }
                val buf = ByteArray(4096)
                val input = it.inputStream
                while (got == null) {
                    val n = input.read(buf)
                    if (n < 0) break
                    d.push(buf, n)
                }
                return got ?: throw IOException("qemu sent no HELLO: ${err.trim().lines().lastOrNull() ?: ""}")
            }
        } finally {
            p.kill9()
            dir.deleteRecursively()
        }
    }

    // The cores qemu is started on (fastCores), read once: the cores'
    // cpu_capacity, else their top frequency
    private val cores: Long? by lazy {
        val capacity = perCore("cpu_capacity")
        val values = if (capacity.any { it != null }) capacity else perCore("cpufreq/cpuinfo_max_freq")
        fastCores(values).also {
            Log.i(TAG, "qemu's cores: ${it?.let(java.lang.Long::toHexString) ?: "all"} (${values.joinToString(" ")})")
        }
    }

    private fun perCore(name: String): List<Long?> {
        val cpu = Regex("cpu(\\d+)")
        val dirs = File("/sys/devices/system/cpu").listFiles()
            ?.mapNotNull { f -> cpu.matchEntire(f.name)?.let { it.groupValues[1].toInt() to f } }?.toMap()
            ?: return emptyList()
        val n = (dirs.keys.maxOrNull() ?: -1) + 1
        return List(n) { i ->
            try {
                dirs[i]?.let { File(it, name).readText().trim().toLong() }
            } catch (_: Exception) {
                null
            }
        }
    }

    // The head of a run's command: taskset onto the fast cores, which then
    // execs qemu (the pid stays qemu's). files/cpu-mask, a debug switch for
    // A/B runs written with run-as, is read at each run: "off" starts qemu
    // as it is, a hex mask replaces the computed one.
    fun cpuPrefix(): List<String> {
        val taskset = File("/system/bin/taskset")
        if (!taskset.canExecute()) return emptyList()
        val switch = try {
            File(ctx.filesDir, "cpu-mask").takeIf { it.isFile }?.readText()?.trim()
        } catch (_: IOException) {
            null
        }
        val mask = when {
            switch == "off" -> null
            switch != null && Regex("[0-9a-fA-F]{1,16}").matches(switch) -> switch.toLong(16)
            else -> cores
        } ?: return emptyList()
        return listOf(taskset.path, java.lang.Long.toHexString(mask))
    }

    // What a run needs beside the page's recipe. libslirp reads the DNS
    // servers it forwards to from SLIRP_RESOLV_CONF on Android
    // (platforms/android/scripts/patches/libslirp-resolv-conf.patch): the active network's.
    fun runEnv(dir: File): Map<String, String> {
        val resolv = File(dir, "resolv.conf")
        synchronized(dnsLock) {
            if (dns.isEmpty()) dns = activeDns()
            writeResolv(resolv)
        }
        val tmp = File(dir, "tmp").apply { mkdirs() }
        return mapOf("SLIRP_RESOLV_CONF" to resolv.path, "TMPDIR" to tmp.path)
    }

    // The servers follow the network: a move from Wi-Fi to mobile data, or a
    // VPN, rewrites every run's resolv.conf, which slirp reads again once
    // it is a new file (its inode, size or mtime). A network that goes
    // leaves the last servers in place.
    private val cm = ctx.getSystemService(ConnectivityManager::class.java)
    private val dnsLock = Object()
    private var dns: List<String> = emptyList()
    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onLinkPropertiesChanged(network: Network, lp: LinkProperties) {
            val servers = lp.dnsServers.mapNotNull { it.hostAddress }
            synchronized(dnsLock) {
                if (servers.isEmpty() || servers == dns) return
                dns = servers
                runs.listFiles()?.filter { it.name.startsWith("run-") }?.forEach { dir ->
                    val resolv = File(dir, "resolv.conf")
                    if (resolv.isFile) writeResolv(resolv)
                }
            }
        }
    }

    init {
        try {
            cm?.registerDefaultNetworkCallback(network)
        } catch (e: RuntimeException) {
            Log.w(TAG, "no network callback: ${e.message}")
        }
    }

    fun close() {
        try {
            cm?.unregisterNetworkCallback(network)
        } catch (_: RuntimeException) {
        }
    }

    // whole or not at all: written beside it, then renamed over it
    private fun writeResolv(resolv: File) {
        val next = File(resolv.parentFile, "resolv.conf.next")
        try {
            next.writeText(dns.joinToString("") { "nameserver $it\n" })
            if (!next.renameTo(resolv)) next.delete()
        } catch (e: IOException) {
            Log.w(TAG, "${resolv.path}: ${e.message}")
        }
    }

    private fun activeDns(): List<String> {
        val lp = cm?.getLinkProperties(cm.activeNetwork) ?: return emptyList()
        return lp.dnsServers.mapNotNull { it.hostAddress }
    }
}

// The page from the APK's assets/site/, as nginx and the desktop serve it,
// minus the cross-origin isolation a WebView cannot have (the native engine
// does not need it).
class SiteHandler(private val assets: AssetManager) : WebViewAssetLoader.PathHandler {
    override fun handle(path: String): WebResourceResponse {
        var p = path
        if (p.isEmpty() || p.endsWith("/")) p += "index.html"
        if (p.split('/').any { it == ".." || it == "." || it.isEmpty() }) return notFound()
        val ext = p.substringAfterLast('.', "").lowercase()
        val (type, charset) = TYPES[ext] ?: ("application/octet-stream" to null)
        return try {
            WebResourceResponse(type, charset, 200, "OK", HEADERS, assets.open("site/$p"))
        } catch (e: IOException) {
            notFound()
        }
    }

    private fun notFound() =
        WebResourceResponse("text/plain", "utf-8", 404, "Not Found", HEADERS, ByteArrayInputStream("not found".toByteArray()))

    private companion object {
        val TYPES = mapOf(
            "html" to ("text/html" to "utf-8"), "js" to ("text/javascript" to "utf-8"),
            "mjs" to ("text/javascript" to "utf-8"), "css" to ("text/css" to "utf-8"),
            "json" to ("application/json" to null), "wasm" to ("application/wasm" to null),
            "svg" to ("image/svg+xml" to null), "png" to ("image/png" to null), "webp" to ("image/webp" to null),
            "woff2" to ("font/woff2" to null), "tar" to ("application/x-tar" to null),
            "txt" to ("text/plain" to "utf-8"),
        )
        val HEADERS = mapOf("X-Content-Type-Options" to "nosniff", "Cache-Control" to "no-cache")
    }
}
