package com.handrehab.twin.bridge

import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * 16kHz 单声道 16bit PCM 与 RIFF WAV 的纯计算工具（无 Android 依赖，便于 JVM 单测）。
 */
object AudioWav {
    const val SAMPLE_RATE = 16_000
    const val CHANNELS = 1
    const val BITS_PER_SAMPLE = 16
    const val BYTES_PER_FRAME = CHANNELS * BITS_PER_SAMPLE / 8
    const val HEADER_BYTES = 44

    /** 封装标准 44 字节 RIFF WAV 头（小端），后接 `pcmBytes` 字节裸 PCM。 */
    fun wavHeader(pcmBytes: Int): ByteArray {
        val blockAlign = CHANNELS * BITS_PER_SAMPLE / 8
        return fourcc("RIFF") + le32(36 + pcmBytes) +
            fourcc("WAVE") + fourcc("fmt ") + le32(16) +
            le16(1) + le16(CHANNELS) +
            le32(SAMPLE_RATE) + le32(SAMPLE_RATE * blockAlign) +
            le16(blockAlign) + le16(BITS_PER_SAMPLE) +
            fourcc("data") + le32(pcmBytes)
    }

    /** 把裸 PCM 封装为可直接上传 ASR 的完整 WAV。 */
    fun wrapWav(pcm: ByteArray): ByteArray = wavHeader(pcm.size) + pcm

    /**
     * 归一化 RMS（0.0~1.0），用于声波动画与静音判定。
     * 末尾不足一个采样的字节被忽略。
     */
    fun rmsPcm16(pcm: ByteArray, length: Int = pcm.size): Float {
        val frames = min(length, pcm.size) / BYTES_PER_FRAME
        if (frames <= 0) return 0f
        var sum = 0.0
        var offset = 0
        repeat(frames) {
            val sample = (pcm[offset].toInt() and 0xFF) or (pcm[offset + 1].toInt() shl 8)
            sum += (sample * sample).toDouble()
            offset += BYTES_PER_FRAME
        }
        return (sqrt(sum / frames) / Short.MAX_VALUE).toFloat()
    }

    private fun fourcc(text: String): ByteArray = text.toByteArray(Charsets.US_ASCII)

    private fun le16(value: Int): ByteArray = byteArrayOf(value.toByte(), (value shr 8).toByte())

    private fun le32(value: Int): ByteArray = byteArrayOf(
        value.toByte(),
        (value shr 8).toByte(),
        (value shr 16).toByte(),
        (value shr 24).toByte(),
    )
}

/**
 * 轻量语音活动判定：自适应噪声底 + 固定门限，驱动“说完自动停录”。
 *
 * 噪声底只在不活跃帧上向下收敛，因此开口第一帧就是说话也不会把门限抬高。
 */
class SpeechActivityGate(
    private val silenceAutoStopMs: Long,
    private val noSpeechTimeoutMs: Long,
) {
    var speechSeen: Boolean = false
        private set

    private var noiseFloor = Float.MAX_VALUE
    private var lastActiveAtMs = 0L

    /**
     * 传入最近一帧的 RMS 与已录时长，返回是否应当自动停录。
     * `silenceAutoStopMs <= 0` 表示关闭自动停录。
     */
    fun shouldStop(rms: Float, elapsedMs: Long): Boolean {
        val floor = if (noiseFloor == Float.MAX_VALUE) 0f else noiseFloor
        val active = rms >= max(SPEECH_RMS_FLOOR, floor * NOISE_FLOOR_GAIN)
        if (active) {
            speechSeen = true
            lastActiveAtMs = elapsedMs
            return false
        }
        noiseFloor = min(noiseFloor, rms * NOISE_FLOOR_TRACK + 0.001f)
        // 关闭自动停录时仍持续判定是否说过话，用于决定要不要送云端识别
        if (silenceAutoStopMs <= 0) return false
        if (!speechSeen) return elapsedMs >= noSpeechTimeoutMs
        return elapsedMs - lastActiveAtMs >= silenceAutoStopMs
    }

    companion object {
        /** 安静环境底噪通常在 0.005~0.02，正常说话约 0.05~0.2。 */
        const val SPEECH_RMS_FLOOR = 0.015f
        private const val NOISE_FLOOR_TRACK = 1.5f
        private const val NOISE_FLOOR_GAIN = 2.5f
    }
}

/**
 * 免提持续监听（Always-On VAD）状态机（纯 Kotlin，便于 JVM 单测）：
 * - 每帧 50ms PCM，维护 400ms 环形预缓冲确保开口第一个字绝不被切掉；
 * - 连续 >= 3 帧（150ms）能量高于动态门限触发开口；
 * - 说话后静音 1.1s（或单句满 12s）输出完整一句 PCM；
 * - 短于 350ms 或峰值不足的瞬时杂音（咳嗽/敲桌）直接丢弃，不发云端 ASR。
 */
class HandsFreeVadGate(
    private val frameMs: Long = 50L,
    private val onsetFrames: Int = 3,
    private val preRollFrames: Int = 8,
    /** 短句（<= 1s，如“手痛”“重来”）快速切分静音时长，加速紧急指令响应。 */
    private val shortSilenceEndMs: Long = 650L,
    /** 较长问句尾音静音时长，避免句中换气被误截断。 */
    private val silenceEndMs: Long = 1_050L,
    private val minSpeechMs: Long = 250L,
    private val maxUtteranceMs: Long = 12_000L,
) {
    sealed interface Action {
        data object Idle : Action
        data object SpeechStarted : Action
        data object Speaking : Action
        data class UtteranceReady(val pcm: ByteArray, val peakRms: Float) : Action
        data object NoiseDiscarded : Action
    }

    private val preRoll = ArrayDeque<ByteArray>(preRollFrames + 2)
    private val utterance = java.io.ByteArrayOutputStream()
    private var noiseFloor = INITIAL_NOISE_FLOOR
    private var aboveCount = 0
    private var inSpeech = false
    private var activeSpeechMs = 0L
    private var trailingSilenceMs = 0L
    private var utteranceMs = 0L
    private var peakRms = 0f

    val isSpeaking: Boolean get() = inSpeech

    fun resetUtterance() {
        inSpeech = false
        aboveCount = 0
        activeSpeechMs = 0L
        trailingSilenceMs = 0L
        utteranceMs = 0L
        peakRms = 0f
        utterance.reset()
        preRoll.clear()
    }

    fun feed(pcmFrame: ByteArray, length: Int, rms: Float): Action {
        val copy = pcmFrame.copyOf(length)
        val threshold = max(SPEECH_RMS_MIN, noiseFloor * NOISE_GAIN)
        val isActive = rms >= threshold

        if (!inSpeech) {
            if (preRoll.size >= preRollFrames) preRoll.removeFirst()
            preRoll.addLast(copy)

            if (isActive) {
                aboveCount += 1
                if (rms > peakRms) peakRms = rms
                if (aboveCount >= onsetFrames) {
                    inSpeech = true
                    utterance.reset()
                    for (buf in preRoll) utterance.write(buf)
                    preRoll.clear()
                    activeSpeechMs = aboveCount * frameMs
                    trailingSilenceMs = 0L
                    utteranceMs = activeSpeechMs
                    return Action.SpeechStarted
                }
                return Action.Idle
            }

            aboveCount = 0
            peakRms = 0f
            // 仅在安静帧缓慢追踪环境底噪（上下限保护，防高噪环境失灵）
            noiseFloor = (noiseFloor * 0.92f + rms * 0.08f)
                .coerceIn(0.004f, 0.032f)
            return Action.Idle
        }

        // 正在采集一句话
        utterance.write(copy)
        utteranceMs += frameMs
        if (rms > peakRms) peakRms = rms

        if (isActive) {
            activeSpeechMs += frameMs
            trailingSilenceMs = 0L
        } else {
            trailingSilenceMs += frameMs
        }

        val effectiveSilenceEndMs =
            if (activeSpeechMs <= SHORT_UTTERANCE_MS) shortSilenceEndMs else silenceEndMs
        val reachedEnd =
            trailingSilenceMs >= effectiveSilenceEndMs || utteranceMs >= maxUtteranceMs
        if (!reachedEnd) {
            return Action.Speaking
        }

        val valid = activeSpeechMs >= minSpeechMs && peakRms >= UTTERANCE_MIN_PEAK_RMS
        val bytes = if (valid) utterance.toByteArray() else ByteArray(0)
        val finalPeak = peakRms
        resetUtterance()
        return if (valid) Action.UtteranceReady(bytes, finalPeak) else Action.NoiseDiscarded
    }

    companion object {
        const val INITIAL_NOISE_FLOOR = 0.012f
        /** 略高于小米真机实测安静底噪峰值 0.0125，确保安静房间零误触。 */
        const val SPEECH_RMS_MIN = 0.030f
        const val UTTERANCE_MIN_PEAK_RMS = 0.036f
        private const val SHORT_UTTERANCE_MS = 1_000L
        private const val NOISE_GAIN = 2.6f
    }
}
