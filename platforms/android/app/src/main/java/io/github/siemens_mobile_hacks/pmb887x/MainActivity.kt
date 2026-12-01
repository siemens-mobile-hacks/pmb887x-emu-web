// The Android app (doc/native/android.md): the page (site/) in a WebView, served
// from the APK's assets on an https origin, its engine a native qemu per run
// (Link, Session) that pauses while the app is off screen.
package io.github.siemens_mobile_hacks.pmb887x

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.MimeTypeMap
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.OutputStream
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

private const val DOMAIN = "appassets.androidplatform.net"
private const val ORIGIN = "https://$DOMAIN"
private const val REQ_FILE = 1
private const val REQ_SAVE = 2
private const val REQ_MIC = 3

private val FEATURES = listOf(
    WebViewFeature.WEB_MESSAGE_LISTENER,
    WebViewFeature.DOCUMENT_START_SCRIPT,
    WebViewFeature.CREATE_WEB_MESSAGE_CHANNEL,
    WebViewFeature.POST_WEB_MESSAGE,
    WebViewFeature.WEB_MESSAGE_PORT_SET_MESSAGE_CALLBACK,
    WebViewFeature.WEB_MESSAGE_PORT_POST_MESSAGE,
    WebViewFeature.WEB_MESSAGE_PORT_CLOSE,
    WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER,
)

// every WebViewCompat call below is behind the FEATURES check in onCreate
@SuppressLint("RequiresFeature")
class MainActivity : Activity(), LinkListener {
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private lateinit var host: Host
    private lateinit var root: FrameLayout
    private var web: WebView? = null
    private val links = HashSet<Link>()

    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var micRequest: PermissionRequest? = null
    private var customView: View? = null
    private var customCallback: WebChromeClient.CustomViewCallback? = null
    private var stopped = false

    // the page's save in progress: the reply to its "save", then its stream
    private var saveAsk: Pair<Any, JavaScriptReplyProxy>? = null
    private var savePicker = false   // the save picker is up (a page may have gone under it)
    private val saves = HashMap<Int, Pair<Uri, OutputStream>>()
    private var saveSeq = 0
    private var hostHeader: JSONObject? = null   // a host message whose bytes come next
    // a run the system ended with the app (Host.removeStaleRuns), told to
    // the page's first caps() and then forgotten; io's thread only
    private var runLost = false

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        host = Host(this)
        root = FrameLayout(this)
        setContentView(root)
        fitInsets()
        if (!FEATURES.all(WebViewFeature::isFeatureSupported)) return fail(R.string.no_webview)
        if (!host.qemu.exists()) return fail(R.string.no_abi)
        io.execute { runLost = host.removeStaleRuns() }
        WebView.setWebContentsDebuggingEnabled(host.dev)
        createWebView()
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { back() }
        }
    }

    private fun fail(message: Int) {
        root.addView(TextView(this).apply {
            setText(message)
            setTextColor(0xffffffff.toInt())
            textSize = 18f
            gravity = Gravity.CENTER
            setPadding(48, 48, 48, 48)
        })
    }

    // edge to edge (enforced from Android 15): the page keeps clear of the
    // system bars, the cutout and the keyboard
    private fun fitInsets() {
        if (Build.VERSION.SDK_INT < 30) return
        root.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            val ime = insets.getInsets(WindowInsets.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsets.CONSUMED
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView() {
        val w = WebView(this)
        web = w
        root.addView(w, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        w.setBackgroundColor(0xff000000.toInt())
        w.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            setSupportMultipleWindows(false)
        }
        val loader = WebViewAssetLoader.Builder()
            .setDomain(DOMAIN)
            .addPathHandler("/", SiteHandler(assets))
            .build()
        w.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)

            // links out of the page (help, sources) open in the browser
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.scheme == "https" && u.host == DOMAIN) return false
                if (u.scheme == "http" || u.scheme == "https") {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, u))
                    } catch (_: ActivityNotFoundException) {
                    }
                }
                return true
            }

            // a load or a reload: the old page's runs end with it, and its
            // saves, which it will never finish
            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                closeLinks()
                dropSaves()
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                closeLinks()
                root.removeView(view)
                view.destroy()
                web = null
                recreate()
                return true
            }
        }
        w.webChromeClient = Chrome()
        WebViewCompat.addWebMessageListener(w, "pmbHost", setOf(ORIGIN)) { _, message, _, isMainFrame, reply ->
            if (isMainFrame) onHostMessage(message, reply)
        }
        WebViewCompat.addDocumentStartJavaScript(w, assets.open("host/pmb-native.js").bufferedReader().readText(), setOf(ORIGIN))
        w.loadUrl("$ORIGIN/index.html")
    }

    private fun closeLinks() {
        for (l in links) l.pageGone()
    }

    // pmb-native.js's requests: { id, op, ... }, a binary one's bytes after it
    private fun onHostMessage(message: WebMessageCompat, reply: JavaScriptReplyProxy) {
        if (message.type == WebMessageCompat.TYPE_ARRAY_BUFFER) {
            val head = hostHeader ?: return
            hostHeader = null
            onHostRequest(head, message.arrayBuffer, reply)
            return
        }
        val m = try {
            JSONObject(message.data ?: return)
        } catch (_: Exception) {
            return
        }
        if (m.optBoolean("bin")) hostHeader = m
        else onHostRequest(m, null, reply)
    }

    private fun answer(reply: JavaScriptReplyProxy, id: Any, value: Any? = null, error: String? = null) {
        val m = JSONObject().put("id", id)
        if (error != null) m.put("error", error) else m.put("value", value ?: JSONObject.NULL)
        main.post {
            try {
                reply.postMessage(m.toString())
            } catch (_: Exception) {
            }
        }
    }

    private fun onHostRequest(m: JSONObject, bytes: ByteArray?, reply: JavaScriptReplyProxy) {
        val id = m.opt("id") ?: return
        when (m.optString("op")) {
            "caps" -> io.execute {
                try {
                    val h = host.hello()
                    answer(reply, id, JSONObject()
                        .put("version", h.version).put("caps", h.caps)
                        .put("link", "webmessage").put("pageAudio", true).put("host", "this device")
                        .put("runLost", runLost))
                    runLost = false
                } catch (e: Exception) {
                    answer(reply, id, error = e.message ?: e.toString())
                }
            }
            "open" -> {
                val w = web ?: return
                val ports = WebViewCompat.createWebMessageChannel(w)
                val link = Link(host, ports[0], main, this)
                links += link
                link.start()
                if (stopped) link.pause(true)
                WebViewCompat.postWebMessage(w, WebMessageCompat("pmbPort:" + m.optString("port"), arrayOf(ports[1])), Uri.parse(ORIGIN))
                answer(reply, id)
            }
            "save" -> {
                // one picker at a time: a second's answer could not be told
                // from the first's
                if (savePicker) return answer(reply, id, error = "another save is open")
                saveAsk = id to reply
                val type = saveType(m.optString("name"), m.optString("type")) {
                    MimeTypeMap.getSingleton().getMimeTypeFromExtension(it)
                }
                val i = Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(type)
                    .putExtra(Intent.EXTRA_TITLE, m.optString("name"))
                try {
                    startActivityForResult(i, REQ_SAVE)
                    savePicker = true
                } catch (e: ActivityNotFoundException) {
                    saveAsk = null
                    answer(reply, id, error = "no app to save files with")
                }
            }
            "write" -> {
                val token = m.optInt("token")
                io.execute {
                    try {
                        saves[token]!!.second.write(bytes ?: ByteArray(0))
                        answer(reply, id)
                    } catch (e: Exception) {
                        answer(reply, id, error = e.message ?: e.toString())
                    }
                }
            }
            "close" -> {
                val token = m.optInt("token")
                val ok = m.optBoolean("ok")
                io.execute {
                    val s = saves.remove(token)
                    // a provider may write the file out only now (a cloud
                    // one uploads it): a close that fails is a failed save
                    val error = try {
                        s?.second?.close()
                        null
                    } catch (e: Exception) {
                        e.message ?: e.toString()
                    }
                    // a save that failed half way leaves no half file
                    if (s != null && (!ok || error != null)) deleteSave(s.first)
                    // the name it was saved under (the picker can rename it)
                    if (error != null) answer(reply, id, error = error) else answer(reply, id, s?.let { savedName(it.first) })
                }
            }
        }
    }

    private fun savedName(uri: Uri): String? = try {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst() && !c.isNull(0)) c.getString(0) else null
        }
    } catch (_: Exception) {
        null
    }

    private fun emptyDocument(uri: Uri): Boolean = try {
        contentResolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_SIZE), null, null, null)?.use { c ->
            c.moveToFirst() && !c.isNull(0) && c.getLong(0) == 0L
        } ?: false
    } catch (_: Exception) {
        false
    }

    private fun deleteSave(uri: Uri) {
        try {
            DocumentsContract.deleteDocument(contentResolver, uri)
        } catch (_: Exception) {
        }
    }

    // the saves a page left open: closed, and their half files deleted
    private fun dropSaves() {
        saveAsk = null
        try {
            io.execute {
                for ((uri, out) in saves.values) {
                    try {
                        out.close()
                    } catch (_: Exception) {
                    }
                    deleteSave(uri)
                }
                saves.clear()
            }
        } catch (_: RejectedExecutionException) {
        }
    }

    private fun saveChosen(uri: Uri?) {
        val ask = saveAsk
        saveAsk = null
        if (ask == null) {
            // the page that asked has gone (a reload, a renderer that died):
            // the picker made its empty document all the same. One the user
            // chose to overwrite is theirs, and stays as it was
            if (uri != null) {
                try {
                    io.execute { if (emptyDocument(uri)) deleteSave(uri) }
                } catch (_: RejectedExecutionException) {
                }
            }
            return
        }
        val (id, reply) = ask
        if (uri == null) return answer(reply, id)
        io.execute {
            try {
                val out = contentResolver.openOutputStream(uri, "wt") ?: throw IllegalStateException("cannot write $uri")
                val token = ++saveSeq
                saves[token] = uri to out
                answer(reply, id, token)
            } catch (e: Exception) {
                answer(reply, id, error = e.message ?: e.toString())
            }
        }
    }

    @Deprecated("startActivityForResult's, on a plain Activity")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        when (requestCode) {
            REQ_FILE -> {
                val cb = fileCallback ?: return
                fileCallback = null
                val uris = if (resultCode != RESULT_OK || data == null) null
                else data.clipData?.let { c -> Array(c.itemCount) { c.getItemAt(it).uri } }
                    ?: data.data?.let { arrayOf(it) }
                cb.onReceiveValue(uris)
            }
            REQ_SAVE -> {
                savePicker = false
                saveChosen(if (resultCode == RESULT_OK) data?.data else null)
            }
            else -> @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (requestCode != REQ_MIC) return
        val r = micRequest ?: return
        micRequest = null
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) r.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        else r.deny()
    }

    private inner class Chrome : WebChromeClient() {
        // Android's document picker with every type: the page's accept list
        // is extensions only (.bin, .cfi-efa), which have no MIME type
        override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            fileCallback?.onReceiveValue(null)
            val i = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
            if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            return try {
                @Suppress("DEPRECATION")
                startActivityForResult(i, REQ_FILE)
                fileCallback = cb
                true
            } catch (_: ActivityNotFoundException) {
                fileCallback = null
                false
            }
        }

        // the mic, for the page's own origin only
        override fun onPermissionRequest(request: PermissionRequest) {
            if (request.origin.host != DOMAIN || PermissionRequest.RESOURCE_AUDIO_CAPTURE !in request.resources) {
                request.deny()
                return
            }
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                return
            }
            micRequest?.deny()
            micRequest = request
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            if (micRequest === request) micRequest = null
        }

        // the page's Fullscreen: the element's view over everything, the
        // system bars away
        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            if (customView != null) {
                callback.onCustomViewHidden()
                return
            }
            customView = view
            customCallback = callback
            root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            systemBars(false)
        }

        override fun onHideCustomView() {
            val v = customView ?: return
            root.removeView(v)
            customView = null
            customCallback = null
            systemBars(true)
        }
    }

    @Suppress("DEPRECATION")
    private fun systemBars(show: Boolean) {
        if (Build.VERSION.SDK_INT >= 30) {
            val c = window.insetsController ?: return
            if (show) {
                c.show(WindowInsets.Type.systemBars())
            } else {
                c.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                c.hide(WindowInsets.Type.systemBars())
            }
        } else {
            window.decorView.systemUiVisibility = if (show) View.SYSTEM_UI_FLAG_VISIBLE
            else View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        }
    }

    // Back: out of fullscreen, then what the page closes itself (a popup
    // that opened without a tap has no history entry: browsers may skip one
    // pushed without a gesture), then the page's history (an entry per
    // screen and popup), then away from the app with its run kept, paused
    private fun back() {
        val w = web
        when {
            customView != null -> customCallback?.onCustomViewHidden()
            w == null -> moveTaskToBack(true)
            else -> {
                // a hung page never answers, and Back would do nothing at all:
                // after a short wait it goes on as though the page declined
                var settled = false
                val leave = Runnable {
                    if (settled) return@Runnable
                    settled = true
                    if (web === w && !isFinishing) {
                        if (w.canGoBack()) w.goBack() else moveTaskToBack(true)
                    }
                }
                main.postDelayed(leave, 400)
                w.evaluateJavascript("!!(window.pmbNative && window.pmbNative.back())") { took ->
                    main.removeCallbacks(leave)
                    if (took == "true") settled = true else leave.run()
                }
            }
        }
    }

    @Deprecated("for Android 12 and older; 13+ uses the OnBackInvokedCallback")
    override fun onBackPressed() = back()

    // LinkListener: the screen stays on while a run lasts
    override fun runsChanged() {
        if (links.any { it.live }) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    override fun linkEnded(link: Link) {
        links -= link
        runsChanged()
    }

    // Off screen, the guest stops (PAUSE) and the page's timers with it, as
    // Chrome freezes a background tab: the page sees no frozen clock, and a
    // paused qemu costs no CPU (Android kills busy child processes of an app
    // in the background). The page first lets go of its sound and the mic
    // (pmb-native.js away): once its timers stop, no event of its runs.
    override fun onStop() {
        super.onStop()
        stopped = true
        for (l in links) l.pause(true)
        val w = web ?: return
        w.evaluateJavascript("window.pmbNative && window.pmbNative.away(true)") {
            if (stopped && web === w) {
                w.onPause()
                w.pauseTimers()
            }
        }
    }

    override fun onStart() {
        super.onStart()
        if (!stopped) return
        stopped = false
        web?.resumeTimers()
        web?.onResume()
        web?.evaluateJavascript("window.pmbNative && window.pmbNative.away(false)", null)
        for (l in links) l.pause(false)
    }

    override fun onDestroy() {
        closeLinks()
        dropSaves()
        web?.let {
            root.removeView(it)
            it.destroy()
        }
        web = null
        if (::host.isInitialized) host.close()
        io.shutdown()
        super.onDestroy()
    }
}
