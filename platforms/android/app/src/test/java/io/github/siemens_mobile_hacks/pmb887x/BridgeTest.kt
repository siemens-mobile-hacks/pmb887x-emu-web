package io.github.siemens_mobile_hacks.pmb887x

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

// tests/fixtures/native-args.json, the cases platforms/desktop/bridge.mjs is tested
// against too (tests/unit/native-args-vectors.test.mjs): the command line and
// the messages the page may send qemu as they are
class BridgeTest {
    private val v = JSONObject(File(System.getProperty("pmb.vectors")!!).readText())

    private fun list(a: JSONArray): List<Any?> = List(a.length()) { a.opt(it).takeUnless { x -> x == JSONObject.NULL } }
    private fun strings(a: JSONArray) = List(a.length()) { a.getString(it) }
    private fun map(o: JSONObject): Map<String, Any?> = o.keys().asSequence().associateWith { o.opt(it) }

    @Test
    fun nativeArgsVectors() {
        val cases = v.getJSONArray("cases")
        val recipe = v.getJSONObject("recipe")
        assertTrue(cases.length() >= 10)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val name = c.getString("name")
            val run = {
                nativeArgs(
                    list(c.optJSONArray("argv") ?: recipe.getJSONArray("argv")),
                    map(c.optJSONObject("env") ?: recipe.getJSONObject("env")),
                    v.getJSONObject("caps").getInt(c.getString("caps")),
                    File(c.optString("runDir").ifEmpty { v.getString("runDir") }),
                    strings(c.optJSONArray("link") ?: v.getJSONArray("link")),
                    audio = c.optString("audio").ifEmpty { null },
                    dev = c.optBoolean("dev"),
                )
            }
            if (c.has("throws")) {
                try {
                    run()
                    fail("$name: not refused")
                } catch (e: Refused) {
                    assertTrue("$name: ${e.message}", e.message!!.contains(c.getString("throws")))
                }
                continue
            }
            val r = run()
            assertEquals(name, strings(c.getJSONArray("args")), r.args)
            val qenv = c.getJSONObject("qenv")
            assertEquals(name, qenv.keys().asSequence().associateWith { qenv.getString(it) }, r.env)
        }
    }

    @Test
    fun pageMessagesAreWholeAndOfThePagesTypes() {
        val msgs = v.getJSONArray("pageMessages")
        assertTrue(msgs.length() >= 10)
        for (i in 0 until msgs.length()) {
            val m = msgs.getJSONObject(i)
            val hex = m.getString("hex")
            val b = ByteArray(hex.length / 2) { hex.substring(2 * it, 2 * it + 2).toInt(16).toByte() }
            assertEquals(m.getString("name"), m.getBoolean("ok"), pageMessage(b))
        }
    }

    @Test
    fun runPaths() {
        val run = File(v.getString("runDir"))
        val paths = v.getJSONArray("runPath")
        for (i in 0 until paths.length()) {
            val p = paths.getJSONObject(i)
            val path = p.opt("path").takeUnless { it == JSONObject.NULL }
            if (p.optBoolean("throws")) {
                try {
                    runPath(run, path)
                    fail("$path: not refused")
                } catch (e: Refused) {
                    assertTrue(e.message!!.startsWith("not a run file"))
                }
            } else {
                assertEquals(File(run, p.getString("file")), runPath(run, path))
            }
        }
    }

    @Test
    fun framesSplitBackOutOfAnyChunking() {
        val a = frame(0x81, byteArrayOf(1, 2, 3))
        assertArrayEquals(byteArrayOf(4, 0, 0, 0, 0x81.toByte(), 1, 2, 3), a)
        val b = frame(0x03, ByteArray(64) { 7 })
        val all = a + b + frame(0x83)
        val got = ArrayList<ByteArray>()
        val d = Deframer { got += it }
        var i = 0
        while (i < all.size) {
            val chunk = all.copyOfRange(i, minOf(i + 3, all.size))
            d.push(chunk)
            i += 3
        }
        assertEquals(listOf(0x81, 0x03, 0x83), got.map { it[0].toInt() and 0xff })
        assertEquals(65, got[1].size)
        // a message bigger than the buffer the deframer starts with
        val big = frame(0x02, ByteArray(200_000) { (it % 251).toByte() })
        val one = ArrayList<ByteArray>()
        Deframer { one += it }.push(big)
        assertEquals(200_001, one.single().size)
        assertEquals((199_999 % 251).toByte(), one.single()[200_000])
    }

    @Test
    fun aBadLengthIsAProtocolError() {
        for (len in listOf(0L, (1L shl 20) + 1)) {
            val b = ByteArray(4)
            putU32(b, 0, len)
            try {
                Deframer {}.push(b)
                fail("$len accepted")
            } catch (e: ProtocolException) {
                assertTrue(e.message!!.contains("a message of $len bytes"))
            }
        }
    }

    @Test
    fun fastCoresAreThoseAboveTheSlowestKind() {
        // Snapdragon 750G: 6 x A55 (452), 2 x A77 (1024)
        assertEquals(0xc0L, fastCores(List(6) { 452L } + List(2) { 1024L }))
        // Tensor G3: 4 x A510, 4 x A715, 1 x X3: the A715s and the X3
        assertEquals(0x1f0L, fastCores(List(4) { 160L } + List(4) { 498L } + listOf(1024L)))
        // all alike, nothing read, or only what could be read
        assertEquals(null, fastCores(List(8) { 1024L }))
        assertEquals(null, fastCores(List(4) { null }))
        assertEquals(0x8L, fastCores(listOf(100L, null, 100L, 200L)))
    }

    @Test
    fun aSaveKeepsThePagesName() {
        val types = mapOf("png" to "image/png", "mp4" to "video/mp4", "bin" to "application/octet-stream")
        val type = { name: String, page: String -> saveType(name, page) { types[it] } }
        assertEquals("application/octet-stream", type("pmb887x-siemens-s75-20261129-221339-serial.log", "text/plain"))
        assertEquals("image/png", type("pmb887x-siemens-s75-20261129-221327.png", "image/png"))
        assertEquals("video/mp4", type("pmb887x-siemens-s75-20261129-221321.MP4", "video/mp4"))
        assertEquals("application/octet-stream", type("s75 modified.bin", ""))
        assertEquals("text/plain", type("notes", "text/plain"))
        assertEquals("application/octet-stream", type("notes", ""))
    }
}
