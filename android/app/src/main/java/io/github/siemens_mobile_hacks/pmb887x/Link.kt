// One page port, one run (desktop/main.mjs wire): the page's pieces fill the
// run directory, its start message starts qemu, and the run's end or the
// page's going ends it.
//
// The port is a WebMessagePort, which carries strings and ArrayBuffers only;
// site/native-link.js is the page's half of the codec: an ArrayBuffer alone
// is a qemu message, a string is a JSON object, and one whose `bin` names a
// field has that field's bytes in the ArrayBuffer after it.
package io.github.siemens_mobile_hacks.pmb887x

import android.annotation.SuppressLint
import android.os.Handler
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebMessagePortCompat
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

interface LinkListener {
    fun runsChanged()          // a run started or ended (main thread)
    fun linkEnded(link: Link)  // nothing left of it (main thread)
}

// MainActivity checks WEB_MESSAGE_ARRAY_BUFFER and the port features before
// any Link exists.
@SuppressLint("RequiresFeature")
class Link(
    private val host: Host,
    private val port: WebMessagePortCompat,
    private val main: Handler,
    private val listener: LinkListener,
) {
    // the page's messages in order, off the main thread: a piece is on disk
    // before the message after it
    private val worker: ExecutorService = Executors.newSingleThreadExecutor()
    private var session: Session? = null   // worker thread only
    private var pending: JSONObject? = null   // main thread: a header whose bytes come next
    @Volatile private var closed = false
    @Volatile private var paused = false
    @Volatile private var canPause = false
    @Volatile var live = false   // qemu runs
        private set

    fun start() {
        port.setWebMessageCallback(main, object : WebMessagePortCompat.WebMessageCallbackCompat() {
            override fun onMessage(port: WebMessagePortCompat, message: WebMessageCompat?) {
                if (message != null) receive(message)
            }
        })
    }

    private fun later(task: () -> Unit) {
        try {
            worker.execute(task)
        } catch (_: RejectedExecutionException) {
        }
    }

    private fun receive(msg: WebMessageCompat) {
        if (msg.type == WebMessageCompat.TYPE_ARRAY_BUFFER) {
            val bytes = msg.arrayBuffer
            val head = pending
            pending = null
            if (head == null) later { session?.send(bytes) }
            else later { handle(head, bytes) }
            return
        }
        val m = try {
            JSONObject(msg.data ?: return)
        } catch (_: JSONException) {
            return
        }
        if (m.has("bin")) pending = m
        else later { handle(m, null) }
    }

    private fun session(): Session = session ?: Session(host.newRunDir(), events).also { session = it }

    private fun handle(m: JSONObject, bytes: ByteArray?) {
        val t = m.optString("t")
        try {
            when (t) {
                "put" -> session().put(m.getString("path"), m.getLong("at"), bytes ?: ByteArray(0))
                "start" -> launch(m)
                "card" -> session?.card(m.getLong("seq"), m.getInt("op"), m.optString("path"))
                "read" -> {
                    val s = session ?: throw IllegalStateException("no run")
                    val id = m.get("id")
                    val path = m.getString("path")
                    try {
                        send(s, id, path)
                    } catch (e: Exception) {
                        post(JSONObject().put("t", "missing").put("id", id).put("path", path))
                    }
                }
                "kill" -> session?.kill()
            }
        } catch (e: Exception) {
            post(JSONObject().put("t", "error").put("message", e.message ?: e.toString()))
            if (t == "start") {
                drop()
                close()
            }
        }
    }

    private fun launch(m: JSONObject) {
        val run = session()
        val hello = host.hello()
        if (closed) return
        canPause = (hello.caps and Proto.CAP_PAUSE) != 0
        run.launch(host.qemu, hello.caps, list(m.optJSONArray("argv")), map(m.optJSONObject("env")), host.runEnv(run.runDir), host.dev,
            host.cpuPrefix())
        if (closed) {
            run.kill()
            return
        }
        if (paused && canPause) run.pause(true)
        live = true
        post(JSONObject().put("t", "started"))
        main.post { listener.runsChanged() }
    }

    // a file to the page in pieces (id 0: the run's files at its end)
    private fun send(s: Session, id: Any, path: String) {
        s.pieces(path) { at, size, bytes ->
            post(JSONObject().put("t", "piece").put("id", id).put("path", path).put("at", at).put("size", size).put("bin", "bytes"), bytes)
        }
    }

    private val events = object : SessionEvents {
        override fun message(data: ByteArray) {
            main.post {
                try {
                    port.postMessage(WebMessageCompat(data))
                } catch (_: Exception) {
                }
            }
        }

        override fun stderr(line: String) = post(JSONObject().put("t", "stderr").put("line", line))

        override fun exit(code: Int) = later {
            live = false
            // the run directory's files as qemu left them, then the exit
            val s = session
            if (!closed && s != null) {
                for (f in s.dataFiles()) {
                    try {
                        send(s, 0, f)
                    } catch (e: Exception) {
                        post(JSONObject().put("t", "stderr").put("line", "$f could not be read back: ${e.message}"))
                    }
                }
                post(JSONObject().put("t", "exit").put("code", code))
                close()
            }
            drop()
            main.post { listener.runsChanged() }
        }
    }

    private fun post(m: JSONObject, bytes: ByteArray? = null) {
        val s = m.toString()
        main.post {
            try {
                port.postMessage(WebMessageCompat(s))
                if (bytes != null) port.postMessage(WebMessageCompat(bytes))
            } catch (_: Exception) {
            }
        }
    }

    private fun close() {
        main.post {
            try {
                port.close()
            } catch (_: Exception) {
            }
        }
    }

    // worker thread
    private fun drop() {
        session?.dispose()
        session = null
        worker.shutdown()
        main.post { listener.linkEnded(this) }
    }

    // the app left the screen, or came back: the guest stops with it
    fun pause(on: Boolean) {
        paused = on
        later { if (canPause) session?.pause(on) }
    }

    // the page went away (a reload, the app's end): its qemu goes too, and
    // the run directory once it has
    fun pageGone() {
        closed = true
        later {
            val s = session
            if (s == null) drop()
            else if (!s.running && !live) drop()
            else s.kill()
        }
    }

    private fun list(a: JSONArray?): List<Any?> =
        if (a == null) emptyList() else List(a.length()) { i -> a.opt(i).takeUnless { it == JSONObject.NULL } }

    private fun map(o: JSONObject?): Map<String, Any?> {
        if (o == null) return emptyMap()
        val out = LinkedHashMap<String, Any?>()
        for (k in o.keys()) out[k] = o.opt(k).takeUnless { it == JSONObject.NULL }
        return out
    }
}
