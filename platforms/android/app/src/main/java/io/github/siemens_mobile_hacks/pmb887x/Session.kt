// One run (platforms/desktop/bridge.mjs Session): its directory (the files the page
// wrote into the engine), its link and its qemu.
//
// The link is a Unix socket in the run directory that qemu serves
// (server=on,wait=on: the machine waits for the host) and the app connects
// to. A socket file in the app's private directory is reachable by the app's
// own uid only, which an abstract socket the app listened on would not be.
package io.github.siemens_mobile_hacks.pmb887x

import android.net.LocalSocket
import android.net.LocalSocketAddress
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.io.RandomAccessFile
import java.util.concurrent.TimeUnit

interface SessionEvents {
    fun message(data: ByteArray)   // a qemu message, type byte first
    fun stderr(line: String)
    fun exit(code: Int)            // -1 when it was killed
}

private const val CONNECT_TIMEOUT_MS = 30_000L
// what qemu prints while it waits for the app: not the page's business
private const val WAITING = "QEMU waiting for connection on:"

// SIGKILL. destroyForcibly() is destroy() on Android, a SIGTERM, which a
// stopped qemu never takes and a stuck main loop never acts on. The pid is
// only in the process's toString() there ("Process[pid=…"); pid() is Java 9.
fun Process.kill9() {
    val pid = Regex("pid=(\\d+)").find(toString())?.groupValues?.get(1)?.toIntOrNull()
    if (pid != null && isAlive) android.os.Process.sendSignal(pid, android.os.Process.SIGNAL_KILL)
    destroyForcibly()
}

fun linkArgs(sock: File) = listOf("-chardev", "socket,id=pg,path=${qemuPath(sock.path)},server=on,wait=on")

// connects to the socket qemu serves, once it exists; null if qemu went first
fun connectLink(sock: File, alive: () -> Boolean): LocalSocket? {
    val t0 = System.currentTimeMillis()
    while (alive() && System.currentTimeMillis() - t0 < CONNECT_TIMEOUT_MS) {
        if (sock.exists()) {
            val s = LocalSocket()
            try {
                s.connect(LocalSocketAddress(sock.path, LocalSocketAddress.Namespace.FILESYSTEM))
                return s
            } catch (e: IOException) {
                s.close()
            }
        }
        Thread.sleep(20)
    }
    return null
}

// the qemu child's environment: the app's, without what would steer qemu,
// plus the run's
fun qemuProcess(cmd: List<String>, dir: File, qenv: Map<String, String>, extra: Map<String, String>): ProcessBuilder {
    val pb = ProcessBuilder(cmd).directory(dir).redirectErrorStream(true)
    val env = pb.environment()
    env.keys.removeAll { it.startsWith("PMB887X_") || it.startsWith("QEMU_") }
    env.putAll(qenv)
    env.putAll(extra)
    return pb
}

class Session(val runDir: File, private val events: SessionEvents) {
    private val lock = Object()
    // the link's writes, in order: a qemu that stopped reading (hung) blocks
    // one, under this alone, so kill(), which takes lock, still goes through
    private val writeLock = Object()
    private var process: Process? = null
    private var sock: LocalSocket? = null
    private var out: OutputStream? = null
    private val pending = ArrayList<ByteArray>()
    @Volatile private var killed = false
    @Volatile var exited = false
        private set
    private var launched = false
    private var disposed = false

    init {
        runDir.mkdirs()
    }

    val running get() = process != null && !exited

    // in order: a piece lands before any message sent after it (a card image
    // is written, then inserted)
    fun put(p: String, at: Long, bytes: ByteArray) {
        val file = runPath(runDir, p)
        file.parentFile?.mkdirs()
        RandomAccessFile(file, "rw").use { f ->
            if (at == 0L) f.setLength(0)
            f.seek(at)
            f.write(bytes)
        }
    }

    // env: SLIRP_RESOLV_CONF, TMPDIR and the like, beside the recipe's;
    // prefix: what execs qemu in its place (taskset, Host.cpuPrefix)
    fun launch(qemu: File, caps: Int, argv: List<Any?>, env: Map<String, Any?>?, extraEnv: Map<String, String>, dev: Boolean,
               prefix: List<String> = emptyList()) {
        synchronized(lock) {
            if (launched || disposed) throw IllegalStateException("the run has started already")
            launched = true
        }
        val sockFile = File(runDir, "pg.sock")
        val built = nativeArgs(argv, env, caps, runDir, linkArgs(sockFile), audio = "none", dev = dev)
        val p = qemuProcess(prefix + listOf(qemu.path) + built.args, runDir, built.env, extraEnv).start()
        synchronized(lock) {
            process = p
            if (disposed || killed) p.kill9()
        }
        val output = Thread({ readOutput(p) }, "qemu-output").apply { start() }
        val link = Thread({ readLink(p, sockFile) }, "qemu-link").apply { start() }
        Thread({
            val code = p.waitFor()
            output.join()
            // what qemu wrote before it went (the end of a crash dump on the
            // serial channel): its side is closed, so the link ends once read
            link.join(2000)
            synchronized(lock) {
                exited = true
                out = null
                try { sock?.close() } catch (_: IOException) {}
            }
            events.exit(if (killed) -1 else code)
        }, "qemu-wait").start()
    }

    // a kill closes the stream under the read: that is its
    // end too, and an exception left to end a thread ends the app
    private fun readOutput(p: Process) {
        try {
            p.inputStream.bufferedReader(Charsets.UTF_8).useLines { lines ->
                for (line in lines) if (!line.contains(WAITING)) events.stderr(line)
            }
        } catch (_: IOException) {
        }
    }

    private fun readLink(p: Process, sockFile: File) {
        val s = connectLink(sockFile) { p.isAlive } ?: return
        synchronized(writeLock) {
            val queued = synchronized(lock) {
                if (exited || disposed) {
                    s.close()
                    return
                }
                sock = s
                out = s.outputStream
                pending.toList().also { pending.clear() }
            }
            try {
                for (b in queued) s.outputStream.write(b)
            } catch (_: IOException) {}
        }
        val d = Deframer(events::message)
        val buf = ByteArray(256 * 1024)
        try {
            val input = s.inputStream
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                d.push(buf, n)
            }
        } catch (e: ProtocolException) {
            events.stderr(e.message ?: "page protocol error")
            kill()
        } catch (_: IOException) {
        }
    }

    // a message from the page, as engine-native.js encodes it (length word
    // included): only one it may send (pageMessage), else this throws
    fun send(b: ByteArray) {
        if (!pageMessage(b)) throw Refused("not a message the page may send qemu")
        write(b)
    }

    private fun write(b: ByteArray) {
        synchronized(writeLock) {
            val o = synchronized(lock) {
                if (exited) return
                out ?: run {
                    pending += b
                    return
                }
            }
            try {
                o.write(b)
            } catch (_: IOException) {}
        }
    }

    fun card(seq: Long, op: Int, p: String?) {
        val path = if (op == 2) runPath(runDir, p).path.toByteArray(Charsets.UTF_8) else ByteArray(0)
        val payload = ByteArray(8 + path.size)
        putU32(payload, 0, seq)
        payload[4] = op.toByte()
        path.copyInto(payload, 8)
        write(frame(Proto.H_CARD, payload))
    }

    fun pause(on: Boolean) = write(frame(Proto.H_PAUSE, byteArrayOf(if (on) 1 else 0)))

    // the run directory's /data files, as page paths
    fun dataFiles(): List<String> =
        File(runDir, "data").listFiles()?.filter { it.isFile }?.map { "/data/" + it.name } ?: emptyList()

    // a run file in pieces of at most `piece` bytes, one (empty) for an
    // empty file: (at, size, bytes)
    fun pieces(p: String, piece: Int = Proto.PIECE, each: (Long, Long, ByteArray) -> Unit) {
        RandomAccessFile(runPath(runDir, p), "r").use { f ->
            val size = f.length()
            var at = 0L
            do {
                val n = minOf(piece.toLong(), size - at).toInt()
                val bytes = ByteArray(n)
                f.seek(at)
                f.readFully(bytes)
                each(at, size, bytes)
                at += n
            } while (at < size)
        }
    }

    // before the launch too: qemu is killed as soon as it is started
    fun kill() {
        synchronized(lock) {
            if (exited) return
            killed = true
            process?.kill9()
        }
    }

    // the run directory goes
    fun dispose() {
        synchronized(lock) {
            if (disposed) return
            disposed = true
        }
        kill()
        process?.waitFor(2, TimeUnit.SECONDS)
        synchronized(lock) {
            try { sock?.close() } catch (_: IOException) {}
        }
        runDir.deleteRecursively()
    }
}
