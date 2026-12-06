package com.handrehab.twin

import com.handrehab.twin.bridge.AudioWav
import com.handrehab.twin.bridge.SpeechActivityGate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.sin
import kotlin.math.sqrt

class AudioWavTest {

    private fun le16(bytes: ByteArray, at: Int): Int =
        (bytes[at].toInt() and 0xFF) or ((bytes[at + 1].toInt() and 0xFF) shl 8)

    private fun le32(bytes: ByteArray, at: Int): Int =
        le16(bytes, at) or (le16(bytes, at + 2) shl 16)

    private fun pcm16(samples: IntArray): ByteArray =
        ByteArray(samples.size * 2).also { out ->
            samples.forEachIndexed { i, s ->
                out[i * 2] = (s and 0xFF).toByte()
                out[i * 2 + 1] = ((s shr 8) and 0xFF).toByte()
            }
        }

    @Test
    fun `wav header is a valid 44 byte RIFF header for 16k mono 16bit`() {
        val pcm = ByteArray(3200)
        val wav = AudioWav.wrapWav(pcm)

        assertEquals(44 + 3200, wav.size)
        assertEquals("RIFF", String(wav, 0, 4, Charsets.US_ASCII))
        assertEquals("WAVE", String(wav, 8, 4, Charsets.US_ASCII))
        assertEquals("fmt ", String(wav, 12, 4, Charsets.US_ASCII))
        assertEquals("data", String(wav, 36, 4, Charsets.US_ASCII))
        assertEquals(36 + 3200, le32(wav, 4))
        assertEquals(16, le32(wav, 16))
        assertEquals(1, le16(wav, 20))
        assertEquals(1, le16(wav, 22))
        assertEquals(16_000, le32(wav, 24))
        assertEquals(32_000, le32(wav, 28))
        assertEquals(2, le16(wav, 32))
        assertEquals(16, le16(wav, 34))
        assertEquals(3200, le32(wav, 40))
        assertTrue(wav.copyOfRange(44, wav.size).contentEquals(pcm))
    }

    @Test
    fun `rms is normalized to 0-1`() {
        assertEquals(0f, AudioWav.rmsPcm16(ByteArray(1600)), 1e-6f)
        assertEquals(0f, AudioWav.rmsPcm16(ByteArray(0)), 1e-6f)

        // 满幅方波 -> 1.0；半幅方波 -> 0.5
        val square = IntArray(480) { if (it % 2 == 0) 32767 else -32767 }
        assertEquals(1f, AudioWav.rmsPcm16(pcm16(square)), 1e-3f)
        assertEquals(0.5f, AudioWav.rmsPcm16(pcm16(square.map { it / 2 }.toIntArray())), 1e-3f)

        // 振幅 A 的正弦 -> A / sqrt(2) / 32767
        val amplitude = 8192
        val sine = IntArray(1600) { (amplitude * sin(2 * PI * it / 40)).toInt() }
        val expected = (amplitude / sqrt(2.0) / 32767).toFloat()
        assertEquals(expected, AudioWav.rmsPcm16(pcm16(sine)), 1e-3f)

        // 末尾不足一个采样的字节被忽略
        val padded = pcm16(square) + byteArrayOf(7)
        assertEquals(1f, AudioWav.rmsPcm16(padded), 1e-3f)
    }
}

class SpeechActivityGateTest {

    private val quiet = 0.004f
    private val speech = 0.08f

    @Test
    fun `stops after silence only once speech was heard`() {
        val gate = SpeechActivityGate(silenceAutoStopMs = 2_000, noSpeechTimeoutMs = 6_000)

        assertFalse(gate.shouldStop(quiet, 0))
        assertFalse(gate.shouldStop(quiet, 500))
        assertFalse(gate.speechSeen)

        assertFalse(gate.shouldStop(speech, 600))
        assertTrue(gate.speechSeen)
        assertFalse(gate.shouldStop(speech, 900))

        // 最后一次说话在 900ms，静音满 2 秒才停
        assertFalse(gate.shouldStop(quiet, 2_899))
        assertTrue(gate.shouldStop(quiet, 2_900))
    }

    @Test
    fun `never stops while speech continues`() {
        val gate = SpeechActivityGate(silenceAutoStopMs = 2_000, noSpeechTimeoutMs = 6_000)
        var ms = 0L
        while (ms <= 20_000) {
            assertFalse("stopped at ${ms}ms", gate.shouldStop(speech, ms))
            ms += 50
        }
    }

    @Test
    fun `stops when nobody speaks at all`() {
        val gate = SpeechActivityGate(silenceAutoStopMs = 2_000, noSpeechTimeoutMs = 6_000)
        assertFalse(gate.shouldStop(quiet, 5_999))
        assertTrue(gate.shouldStop(quiet, 6_000))
    }

    @Test
    fun `auto stop can be disabled`() {
        val gate = SpeechActivityGate(silenceAutoStopMs = 0, noSpeechTimeoutMs = 6_000)
        var ms = 0L
        while (ms <= 60_000) {
            assertFalse(gate.shouldStop(quiet, ms))
            ms += 500
        }
    }

    @Test
    fun `first frame being speech does not raise the threshold`() {
        val gate = SpeechActivityGate(silenceAutoStopMs = 2_000, noSpeechTimeoutMs = 6_000)

        // 开口即峰值，随后转为较轻的说话声：仍应判定为在说话，不会提前停录
        assertFalse(gate.shouldStop(0.06f, 0))
        assertTrue(gate.speechSeen)
        var ms = 50L
        while (ms <= 5_000) {
            assertFalse("stopped at ${ms}ms", gate.shouldStop(0.03f, ms))
            ms += 50
        }
    }
}
