// The host half of doc/page-protocol.md that needs no Android: the framing,
// the run directory's paths and the page's boot recipe made a native run.
// A port of platforms/desktop/bridge.mjs; tests/fixtures/native-args.json holds the
// cases both are tested against, so the two allowlists cannot drift.
package io.github.siemens_mobile_hacks.pmb887x

import java.io.File

object Proto {
    const val VERSION = 1
    const val MAX_MSG = 1 shl 20
    const val PIECE = 8 shl 20   // site/engine/engine-native.js PIECE

    const val Q_HELLO = 0x01
    const val H_KEY = 0x81
    const val H_FB_CREDIT = 0x82
    const val H_QUIT = 0x83
    const val H_ACCESSORY = 0x84
    const val H_CARD = 0x85
    const val H_MIC = 0x86
    const val H_MUTE = 0x87
    const val H_CHAN = 0x88
    const val H_CHAN_OPEN = 0x89
    const val H_REC = 0x8a
    const val H_PAUSE = 0x8b

    // what the page may send qemu as it is; CARD (a path) and PAUSE are the
    // host's to build
    val PAGE_TYPES = setOf(H_KEY, H_FB_CREDIT, H_QUIT, H_ACCESSORY, H_MIC, H_MUTE, H_CHAN, H_CHAN_OPEN, H_REC)

    const val CAP_CARD = 0x4
    const val CAP_RELAY = 0x10
    const val CAP_BANKED = 0x40
    const val CAP_PAUSE = 0x400
}

class ProtocolException(message: String) : Exception(message)

class Refused(message: String) : IllegalArgumentException(message)

fun frame(type: Int, payload: ByteArray = ByteArray(0)): ByteArray {
    val n = 1 + payload.size
    val b = ByteArray(4 + n)
    putU32(b, 0, n.toLong())
    b[4] = type.toByte()
    payload.copyInto(b, 5)
    return b
}

// A message the page sends qemu itself (site/engine/engine-native.js send): exactly
// one whole message, of a type in PAGE_TYPES (platforms/desktop/bridge.mjs pageMessage)
fun pageMessage(b: ByteArray): Boolean =
    b.size >= 5 && u32(b, 0) == (b.size - 4).toLong() && b.size - 4 <= Proto.MAX_MSG &&
        (b[4].toInt() and 0xff) in Proto.PAGE_TYPES

fun u16(b: ByteArray, at: Int): Int = (b[at].toInt() and 0xff) or ((b[at + 1].toInt() and 0xff) shl 8)

fun u32(b: ByteArray, at: Int): Long =
    (u16(b, at).toLong()) or (u16(b, at + 2).toLong() shl 16)

fun putU32(b: ByteArray, at: Int, v: Long) {
    for (i in 0 until 4) b[at + i] = (v ushr (8 * i)).toByte()
}

// Splits the stream into messages, each handed on as its type byte and
// payload (the length word dropped).
class Deframer(private val onMessage: (ByteArray) -> Unit) {
    private var buf = ByteArray(64 * 1024)
    private var have = 0

    fun push(chunk: ByteArray, n: Int = chunk.size) {
        if (have + n > buf.size) buf = buf.copyOf(maxOf(buf.size * 2, have + n))
        chunk.copyInto(buf, have, 0, n)
        have += n
        var off = 0
        while (have - off >= 4) {
            val len = u32(buf, off)
            if (len < 1 || len > Proto.MAX_MSG) throw ProtocolException("page protocol: a message of $len bytes")
            if (have - off - 4 < len) break
            onMessage(buf.copyOfRange(off + 4, off + 4 + len.toInt()))
            off += 4 + len.toInt()
        }
        if (off > 0) {
            buf.copyInto(buf, 0, off, have)
            have -= off
        }
    }
}

fun qemuPath(p: String) = p.replace(",", ",,")

private val PLAIN_NAME = Regex("[\\w+-][\\w.+-]*")

// a path of the engine's files -> the run directory's; only /boards and /data exist,
// and a name is plain
fun runPath(runDir: File, p: Any?): File {
    val s = p as? String
    val parts = s?.split("/")?.filter { it.isNotEmpty() && it != "." } ?: emptyList()
    if (s == null || !(s.startsWith("/boards/") || s.startsWith("/data/")) || parts.size < 2 ||
        !parts.all { PLAIN_NAME.matches(it) }
    ) {
        throw Refused("not a run file: $p")
    }
    return File(runDir, parts.joinToString("/"))
}

class NativeRun(val args: List<String>, val env: Map<String, String>)

private val ACCEL = Regex("tcg(,[\\w-]+=[\\w.-]+)*")
private val FORK_CLOCK = Regex("vcpu-timers-(bank|idle-lead)=.*")
private val MACHINE = Regex("pmb887x(,gsm-network=gsm0)?")
private val BTS = Regex("gsm-bts,id=gsm0,netdev=net0(,relay=gsmrelay)?")
private val DRIVE = Regex("if=(pflash|sd),format=raw,file=(/data/[\\w.-]+)")
private val SIM = Regex("gsm-sim(,(operator|imsi)=\\d+)*")
private val ACCESSORY = Regex("accessory-connector\\.accessory=[\\w-]+")
private val DEBUG_CHANNELS = Regex("[\\w.,=*-]+")
private val RTC_BASE = Regex("base=\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}")
private val STARTUP = Regex("\\w+")
private val OTP_KEY = Regex("PMB887X_FLASH0_OTP[01]")
private val HEX = Regex("[0-9A-Fa-f]+")

// The page's qemu command line and environment for a native run, made this
// run's (platforms/desktop/bridge.mjs nativeArgs): the display and the sound are this
// host's, put first; the paths go to the run directory; what the binary
// lacks is left out. Only what the page's boot() builds gets through:
// anything else is refused, unless dev.
// caps: the binary's HELLO caps; link: the display link's chardev args;
// audio: an -audio value for this host (null: qemu's own choice).
fun nativeArgs(
    argv: List<Any?>,
    env: Map<String, Any?>?,
    caps: Int,
    runDir: File,
    link: List<String>,
    audio: String? = null,
    dev: Boolean = false,
): NativeRun {
    fun has(bit: Int) = (caps and bit) != 0
    val out = arrayListOf("-display", "page,chardev=pg")
    out += link
    if (audio != null) out += listOf("-audio", audio)
    var relayChardev = false
    fun take(opt: String, v: String) {
        out += opt
        out += v
    }
    fun bad(opt: String, v: String) {
        if (!dev) throw Refused("not a native run's option: $opt $v".trim())
        take(opt, v)
    }
    var i = 0
    while (i < argv.size) {
        val opt = argv[i] as? String
        val v = argv.getOrNull(i + 1) as? String
        if (opt == null || v == null) throw Refused("bad argument at $i")
        when (opt) {
            "-accel" ->
                if (!ACCEL.matches(v)) bad(opt, v)
                // the bank and the idle lead are this fork's: a qemu without
                // them runs the plain vcpu-timers clock
                else take(opt, v.split(",").filter { has(Proto.CAP_BANKED) || !FORK_CLOCK.matches(it) }.joinToString(","))
            "-machine" -> if (!MACHINE.matches(v)) bad(opt, v) else take(opt, v)
            "-netdev" -> if (v == "user,id=net0") take(opt, v) else bad(opt, v)
            "-chardev" ->
                if (v == "page-relay,id=gsmrelay") {
                    if (has(Proto.CAP_RELAY)) {
                        take(opt, v)
                        relayChardev = true
                    }
                } else if (v == "page-serial,id=pgser") take(opt, v)
                else bad(opt, v)
            "-object" ->
                if (BTS.matches(v)) take(opt, if (relayChardev) v else v.replace(",relay=gsmrelay", ""))
                else if (v == "pmb887x-card-assist,id=card") { if (has(Proto.CAP_CARD)) take(opt, v) }
                else bad(opt, v)
            "-drive" -> {
                val m = DRIVE.matchEntire(v)
                if (m == null) bad(opt, v)
                else take(opt, "if=${m.groupValues[1]},format=raw,file=${qemuPath(runPath(runDir, m.groupValues[2]).path)}")
            }
            "-serial" -> if (v == "chardev:pgser") take(opt, v) else bad(opt, v)
            "-monitor", "-parallel" -> if (v == "none") take(opt, v) else bad(opt, v)
            "-device" -> if (SIM.matches(v)) take(opt, v) else bad(opt, v)
            "-global" -> if (ACCESSORY.matches(v)) take(opt, v) else bad(opt, v)
            "-rtc" -> if (RTC_BASE.matches(v)) take(opt, v) else bad(opt, v)
            "-debug-channels" -> if (DEBUG_CHANNELS.matches(v)) take(opt, v) else bad(opt, v)
            else -> bad(opt, v)
        }
        i += 2
    }
    val qenv = LinkedHashMap<String, String>()
    for ((k, raw) in env ?: emptyMap()) {
        val s = raw.toString()
        when {
            k == "PMB887X_BOARD" -> qenv[k] = runPath(runDir, s).path
            k == "PMB887X_STARTUP" && STARTUP.matches(s) -> qenv[k] = s
            OTP_KEY.matches(k) && HEX.matches(s) -> qenv[k] = s
            dev -> qenv[k] = s
            else -> throw Refused("not a native run's variable: $k")
        }
    }
    return NativeRun(out, qenv)
}

// The cores qemu is started on (doc/native/android.md § 5). On big.LITTLE phones the
// scheduler can leave qemu's vCPU thread, one busy thread, on a little core
// while the big ones idle. values: each core's cpu_capacity (or its top
// frequency), by core number, null where unreadable. The mask holds every
// core faster than the slowest kind: the two A77s of 6 × A55 + 2 × A77, the
// four A715s and the X3 of a Tensor G3, so the vCPU and the main loop do not
// share one core. null where every core is alike or none was read.
fun fastCores(values: List<Long?>): Long? {
    val known = values.withIndex().filter { it.value != null && it.index < 64 }
    if (known.isEmpty()) return null
    val slowest = known.minOf { it.value!! }
    var mask = 0L
    for ((i, v) in known) if (v!! > slowest) mask = mask or (1L shl i)
    return mask.takeIf { it != 0L }
}

// The type a page's save asks Android's create-document picker for. The
// provider appends its type's extension to a name whose own extension maps to
// another type: the page's text/plain "…-serial.log" was saved as
// "…-serial.log.txt" on Android 11, which knows no type for .log. For
// application/octet-stream it keeps the name as it is. typeOf: an
// extension's type (MimeTypeMap), null where it has none.
fun saveType(name: String, pageType: String, typeOf: (String) -> String?): String {
    val ext = name.substringAfterLast('.', "").lowercase()
    if (ext.isEmpty()) return pageType.ifEmpty { "application/octet-stream" }
    return typeOf(ext) ?: "application/octet-stream"
}
