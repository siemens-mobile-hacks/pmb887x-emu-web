// One page port, one run (platforms/desktop/main.mjs wire): the page's pieces fill the
// run directory, its start message starts qemu, and the run's end or the
// page's going ends it.
//
// The port is a WebMessagePort, which carries strings and ArrayBuffers only;
// site/engine/native-link.js is the page's half of the codec: an ArrayBuffer alone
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
import java.io.IOException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.Semaphore

// pieces of a file on their way to the page at once: the worker reads the
// next one only when the main thread has passed one on, so a card image of a
// gigabyte is never in the heap whole
private const val PIECES_IN_FLIGHT = 2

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
    // a file read back during the run (Export, Save card: up to GiBs), off
    // the worker, whose keys, frame credits and PAUSE must not wait for it;
    // the pieces before the read are on disk by the time it goes here
    private val reader: ExecutorService = Executors.newSingleThreadExecutor()
    // made and dropped on the worker thread; a kill reaches it from the main thread too
    @Volatile private var session: Session? = null
    private var started = false            // worker thread: one start per port
    private var lost: String? = null       // worker thread: a run file not written before the start
    private val inFlight = Semaphore(PIECES_IN_FLIGHT)
    private var pending: JSONObject? = null   // main thread: a header whose bytes come next
    @Volatile private var closed = false
    // qemu is held while either holds: the app off screen (pause) or the
    // page's Pause; coming back on screen leaves the user's in place
    @Volatile private var paused = false
    @Volatile private var userPaused = false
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
            if (head == null) later { sendRaw(bytes) }
            else later { handle(head, bytes) }
            return
        }
        val m = try {
            JSONObject(msg.data ?: return)
        } catch (_: JSONException) {
            return
        }
        if (m.has("bin")) pending = m
        else {
            // at once as well: the worker may be stuck writing to a qemu
            // that stopped reading, the very one Force stop is for
            if (m.optString("t") == "kill") session?.kill()
            later { handle(m, null) }
        }
    }

    private fun session(): Session = session ?: Session(host.newRunDir(), events).also { session = it }

    // a qemu message the page built itself: only whole ones of its own types
    private fun sendRaw(bytes: ByteArray) {
        try {
            session?.send(bytes)
        } catch (e: Refused) {
            postError(e.message ?: e.toString())
        }
    }

    private fun postError(message: String) = post(JSONObject().put("t", "error").put("message", message))

    private fun handle(m: JSONObject, bytes: ByteArray?) {
        try {
            when (m.optString("t")) {
                // each piece answered once written, so the page sends the
                // next (engine-native.js PUTS_IN_FLIGHT): the page's pieces
                // never pile up in the heap
                "put" -> {
                    val path = m.getString("path")
                    try {
                        session().put(path, m.getLong("at"), bytes ?: ByteArray(0))
                    } catch (e: Exception) {
                        if (!started && lost == null) lost = path
                        throw e
                    } finally {
                        post(JSONObject().put("t", "took"))
                    }
                }
                "start" -> {
                    if (started) throw IllegalStateException("the run has started already")
                    started = true
                    try {
                        launch(m)
                    } catch (e: Exception) {
                        postError(e.message ?: e.toString())
                        drop()
                        close()
                    }
                }
                "card" -> session?.card(m.getLong("seq"), m.getInt("op"), m.optString("path"))
                "pause" -> {
                    userPaused = m.optBoolean("on")
                    if (canPause) session?.pause(paused || userPaused)
                }
                "read" -> {
                    val s = session ?: throw IllegalStateException("no run")
                    val id = m.get("id")
                    val path = m.getString("path")
                    try {
                        reader.execute {
                            try {
                                send(s, id, path)
                            } catch (e: Throwable) {
                                post(JSONObject().put("t", "missing").put("id", id).put("path", path))
                            }
                        }
                    } catch (_: RejectedExecutionException) {
                        post(JSONObject().put("t", "missing").put("id", id).put("path", path))
                    }
                }
                // one whose start never came: the page has ended it itself
                "kill" -> if (started) session?.kill() else drop()
            }
        } catch (e: Exception) {
            postError(e.message ?: e.toString())
        }
    }

    private fun launch(m: JSONObject) {
        lost?.let { throw IllegalStateException("$it could not be written: the run does not start") }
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
        if ((paused || userPaused) && canPause) run.pause(true)
        live = true
        post(JSONObject().put("t", "started"))
        main.post { listener.runsChanged() }
    }

    // a file to the page in pieces (id 0: the run's files at its end)
    private fun send(s: Session, id: Any, path: String) {
        s.pieces(path) { at, size, bytes ->
            if (closed) throw IOException("the page went away")
            inFlight.acquire()
            post(JSONObject().put("t", "piece").put("id", id).put("path", path).put("at", at).put("size", size).put("bin", "bytes"), bytes) {
                inFlight.release()
            }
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
                    } catch (e: Throwable) {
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

    // done: on the main thread once the message has gone
    private fun post(m: JSONObject, bytes: ByteArray? = null, done: (() -> Unit)? = null) {
        val s = m.toString()
        main.post {
            try {
                port.postMessage(WebMessageCompat(s))
                if (bytes != null) port.postMessage(WebMessageCompat(bytes))
            } catch (_: Exception) {
            } finally {
                done?.invoke()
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
        reader.shutdown()
        worker.shutdown()
        main.post { listener.linkEnded(this) }
    }

    // the app left the screen, or came back: the guest stops with it, and
    // runs again unless the user paused it
    fun pause(on: Boolean) {
        paused = on
        later { if (canPause) session?.pause(paused || userPaused) }
    }

    // the page went away (a reload, the app's end): its qemu goes too, and
    // the run directory once it has
    fun pageGone() {
        closed = true
        session?.kill()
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
