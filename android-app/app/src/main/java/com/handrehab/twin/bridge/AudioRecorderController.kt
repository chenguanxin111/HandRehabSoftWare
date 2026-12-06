package com.handrehab.twin.bridge

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.SystemClock
import android.util.Base64
import com.handrehab.twin.util.TwinLog
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** 录音事件，由宿主转成 `window.__HANDREHAB_BRIDGE__` 回调注入网页。 */
sealed interface AudioRecordEvent {
    /** 麦克风已开始采集。 */
    data object Started : AudioRecordEvent

    /** 归一化音量（0.0~1.0），约 10Hz 节流，用于推动声波动画。 */
    data class Level(val rms: Float) : AudioRecordEvent

    /** 停录完成，回传 16kHz 单声道 WAV 的 base64。 */
    data class Recorded(val wavBase64: String) : AudioRecordEvent

    /** 用户取消，录音已丢弃。 */
    data object Cancelled : AudioRecordEvent

    /** 没有检测到说话，录音已丢弃（不调用云端 ASR）。 */
    data object NoSpeech : AudioRecordEvent

    /** 免提模式：VAD 检测到用户开口说话。 */
    data object HandsFreeSpeechStart : AudioRecordEvent

    /** 免提模式：检测到一句完整话语（16kHz 单声道 WAV base64），监听继续保持开启。 */
    data class HandsFreeUtterance(val wavBase64: String) : AudioRecordEvent

    /** 录音失败（[REASON_PERMISSION_DENIED] / [REASON_MIC_UNAVAILABLE] / [REASON_MIC_ERROR]）。 */
    data class Failed(val reason: String) : AudioRecordEvent

    companion object {
        const val REASON_PERMISSION_DENIED = "permission_denied"
        const val REASON_MIC_UNAVAILABLE = "mic_unavailable"
        const val REASON_MIC_ERROR = "mic_error"
    }
}

/**
 * 全品牌统一录音底座（M5）：标准 `AudioRecord` 16kHz 单声道 16bit，避开各厂商割裂的原生
 * `SpeechRecognizer`；录完封装 44 字节 RIFF WAV 头交后端转百炼 ASR。
 *
 * - 30 秒自动停录，防止内存膨胀；
 * - 开口后静音达到 [silenceAutoStopMs] 自动停录，无需再点一次；
 * - 取消立即丢弃缓冲并释放 `AudioRecord`。
 */
class AudioRecorderController(
    private val scope: CoroutineScope,
    private val onEvent: (AudioRecordEvent) -> Unit,
) {
    private val active = AtomicBoolean(false)
    private val finishRequested = AtomicBoolean(false)
    private val cancelRequested = AtomicBoolean(false)
    private val handsFreeMode = AtomicBoolean(false)
    private val handsFreeMuted = AtomicBoolean(false)
    private val activeRecord = AtomicReference<AudioRecord?>(null)

    /** 正在录音或正在免提监听。 */
    val isActive: Boolean get() = active.get()

    /** 是否处于 P02 免提持续监听模式。 */
    val isHandsFreeActive: Boolean get() = active.get() && handsFreeMode.get()

    /**
     * 开始录音；已在录音时返回 false。
     * 麦克风可用性在 IO 线程确认，结果经 [AudioRecordEvent.Started] / [AudioRecordEvent.Failed] 回传。
     * `silenceAutoStopMs` 传 0 表示关闭静音自动停录（按住说话模式，由用户松手结束）。
     */
    fun startRecording(
        maxDurationMs: Long = MAX_DURATION_MS,
        silenceAutoStopMs: Long = SILENCE_AUTO_STOP_MS,
    ): Boolean {
        if (!active.compareAndSet(false, true)) return false
        handsFreeMode.set(false)
        finishRequested.set(false)
        cancelRequested.set(false)
        scope.launch(Dispatchers.IO) {
            try {
                recordLoop(maxDurationMs, silenceAutoStopMs)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                TwinLog.e("recorder.failed", e)
                onEvent(AudioRecordEvent.Failed(AudioRecordEvent.REASON_MIC_ERROR))
            } finally {
                activeRecord.set(null)
                handsFreeMode.set(false)
                active.set(false)
            }
        }
        return true
    }

    /**
     * P02 免提持续监听：常开 `AudioRecord` + 端侧 VAD 自动切句。
     * 每检测到完整一句话经 [AudioRecordEvent.HandsFreeUtterance] 回调，麦克风保持常开等待下一句。
     */
    fun startHandsFreeListening(): Boolean {
        if (!active.compareAndSet(false, true)) return false
        handsFreeMode.set(true)
        handsFreeMuted.set(false)
        finishRequested.set(false)
        cancelRequested.set(false)
        scope.launch(Dispatchers.IO) {
            try {
                handsFreeLoop()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                TwinLog.e("recorder.handsFreeFailed", e)
                onEvent(AudioRecordEvent.Failed(AudioRecordEvent.REASON_MIC_ERROR))
            } finally {
                activeRecord.set(null)
                handsFreeMode.set(false)
                handsFreeMuted.set(false)
                active.set(false)
            }
        }
        return true
    }

    /** 停止 P02 免提监听并立即释放麦克风。 */
    fun stopHandsFreeListening() {
        if (!handsFreeMode.get()) return
        cancelRequested.set(true)
        finishRequested.set(true)
        activeRecord.get()?.let { runCatching { it.stop() } }
    }

    /** 半双工防回声门控：播报期间屏蔽 VAD 触发并丢弃残余缓冲，播完自动恢复。 */
    fun setHandsFreeMuted(muted: Boolean) {
        handsFreeMuted.set(muted)
    }

    /** 正常停录：读完当前数据块后封装 WAV 回传。 */
    fun stopRecording() {
        if (!active.get()) return
        finishRequested.set(true)
        // 解除可能阻塞在 read() 上的采集线程
        activeRecord.get()?.let { runCatching { it.stop() } }
    }

    /** 取消录音：立即丢弃缓冲并释放麦克风。 */
    fun cancelRecording() {
        if (!active.get()) return
        cancelRequested.set(true)
        stopRecording()
    }

    @SuppressLint("MissingPermission") // 调用方已通过权限闸门
    private suspend fun recordLoop(maxDurationMs: Long, silenceAutoStopMs: Long) {
        val minBuffer = AudioRecord.getMinBufferSize(
            AudioWav.SAMPLE_RATE, CHANNEL_MASK, AUDIO_ENCODING
        )
        val record = createRecord(maxOf(minBuffer, MIN_BUFFER_BYTES))
        if (record == null) {
            TwinLog.w("recorder.initFailed minBuffer=$minBuffer")
            onEvent(AudioRecordEvent.Failed(AudioRecordEvent.REASON_MIC_UNAVAILABLE))
            return
        }
        activeRecord.set(record)

        val chunk = ByteArray(CHUNK_BYTES)
        val pcm = ByteArrayOutputStream(maxOf(minBuffer, MIN_BUFFER_BYTES) * 4)
        val maxPcmBytes = AudioWav.BYTES_PER_FRAME * AudioWav.SAMPLE_RATE * maxDurationMs / 1000
        val gate = SpeechActivityGate(silenceAutoStopMs, NO_SPEECH_TIMEOUT_MS)
        val startedAt = SystemClock.elapsedRealtime()
        var lastLevelAtMs = 0L
        var peakRms = 0f
        var outcome = "stopped"

        try {
            record.startRecording()
            if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                TwinLog.w("recorder.startFailed state=${record.recordingState}")
                onEvent(AudioRecordEvent.Failed(AudioRecordEvent.REASON_MIC_UNAVAILABLE))
                return
            }
            TwinLog.i("recorder.started minBuffer=$minBuffer maxDurationMs=$maxDurationMs")
            onEvent(AudioRecordEvent.Started)

            while (!finishRequested.get()) {
                val read = record.read(chunk, 0, chunk.size)
                if (read < 0) {
                    outcome = "readError=$read"
                    break
                }
                if (read == 0) continue
                pcm.write(chunk, 0, read)

                val nowMs = SystemClock.elapsedRealtime()
                val rms = AudioWav.rmsPcm16(chunk, read)
                if (rms > peakRms) peakRms = rms
                if (nowMs - lastLevelAtMs >= LEVEL_INTERVAL_MS) {
                    lastLevelAtMs = nowMs
                    onEvent(AudioRecordEvent.Level(rms))
                }
                if (pcm.size() >= maxPcmBytes) {
                    outcome = "maxDuration"
                    break
                }
                if (gate.shouldStop(rms, nowMs - startedAt)) {
                    outcome = if (gate.speechSeen) "silenceAutoStop" else "noSpeechTimeout"
                    break
                }
            }
        } finally {
            activeRecord.set(null)
            runCatching { record.stop() }
            runCatching { record.release() }
        }

        if (cancelRequested.get()) {
            TwinLog.i("recorder.cancelled $outcome")
            onEvent(AudioRecordEvent.Cancelled)
            return
        }
        // 整段几乎无能量且从未判定为说话：直接判定没说话，不浪费一次云端识别
        if (!gate.speechSeen && peakRms < SILENCE_PEAK_RMS) {
            TwinLog.i("recorder.noSpeech $outcome peakRms=$peakRms")
            onEvent(AudioRecordEvent.NoSpeech)
            return
        }
        val wav = AudioWav.wrapWav(pcm.toByteArray())
        val durationMs = pcm.size() * 1000L / (AudioWav.BYTES_PER_FRAME * AudioWav.SAMPLE_RATE)
        TwinLog.i("recorder.recorded $outcome bytes=${wav.size} durationMs=$durationMs peakRms=$peakRms")
        onEvent(AudioRecordEvent.Recorded(Base64.encodeToString(wav, Base64.NO_WRAP)))
    }

    @SuppressLint("MissingPermission")
    private suspend fun handsFreeLoop() {
        val minBuffer = AudioRecord.getMinBufferSize(
            AudioWav.SAMPLE_RATE, CHANNEL_MASK, AUDIO_ENCODING
        )
        val record = createRecord(maxOf(minBuffer, MIN_BUFFER_BYTES))
        if (record == null) {
            TwinLog.w("recorder.handsFreeInitFailed minBuffer=$minBuffer")
            onEvent(AudioRecordEvent.Failed(AudioRecordEvent.REASON_MIC_UNAVAILABLE))
            return
        }
        activeRecord.set(record)

        val chunk = ByteArray(CHUNK_BYTES)
        val vad = HandsFreeVadGate()
        var lastLevelAtMs = 0L

        try {
            record.startRecording()
            if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                TwinLog.w("recorder.handsFreeStartFailed state=${record.recordingState}")
                onEvent(AudioRecordEvent.Failed(AudioRecordEvent.REASON_MIC_UNAVAILABLE))
                return
            }
            TwinLog.i("recorder.handsFreeStarted minBuffer=$minBuffer")
            onEvent(AudioRecordEvent.Started)

            while (!finishRequested.get()) {
                val read = record.read(chunk, 0, chunk.size)
                if (read < 0) break
                if (read == 0) continue

                if (handsFreeMuted.get()) {
                    vad.resetUtterance()
                    continue
                }

                val rms = AudioWav.rmsPcm16(chunk, read)
                val nowMs = SystemClock.elapsedRealtime()
                if (nowMs - lastLevelAtMs >= LEVEL_INTERVAL_MS) {
                    lastLevelAtMs = nowMs
                    onEvent(AudioRecordEvent.Level(rms))
                }

                when (val action = vad.feed(chunk, read, rms)) {
                    HandsFreeVadGate.Action.Idle,
                    HandsFreeVadGate.Action.Speaking -> Unit
                    HandsFreeVadGate.Action.SpeechStarted -> {
                        TwinLog.i("recorder.handsFreeSpeechStart rms=$rms")
                        onEvent(AudioRecordEvent.HandsFreeSpeechStart)
                    }
                    is HandsFreeVadGate.Action.UtteranceReady -> {
                        val wav = AudioWav.wrapWav(action.pcm)
                        val durMs = action.pcm.size * 1000L / (AudioWav.BYTES_PER_FRAME * AudioWav.SAMPLE_RATE)
                        TwinLog.i(
                            "recorder.handsFreeUtterance bytes=${wav.size} durationMs=$durMs peakRms=${action.peakRms}"
                        )
                        onEvent(
                            AudioRecordEvent.HandsFreeUtterance(
                                Base64.encodeToString(wav, Base64.NO_WRAP)
                            )
                        )
                    }
                    HandsFreeVadGate.Action.NoiseDiscarded -> {
                        TwinLog.i("recorder.handsFreeNoiseDiscarded")
                        onEvent(AudioRecordEvent.NoSpeech)
                    }
                }
            }
        } finally {
            activeRecord.set(null)
            runCatching { record.stop() }
            runCatching { record.release() }
        }

        TwinLog.i("recorder.handsFreeStopped")
        onEvent(AudioRecordEvent.Cancelled)
    }

    private fun createRecord(bufferBytes: Int): AudioRecord? = try {
        AudioRecord(
            MediaRecorder.AudioSource.MIC,
            AudioWav.SAMPLE_RATE,
            CHANNEL_MASK,
            AUDIO_ENCODING,
            bufferBytes,
        ).let { record ->
            if (record.state == AudioRecord.STATE_INITIALIZED) {
                record
            } else {
                record.release()
                null
            }
        }
    } catch (e: Exception) {
        TwinLog.w("recorder.initException", e)
        null
    }

    companion object {
        /** 最长录音保护：30 秒自动停录防内存膨胀。 */
        const val MAX_DURATION_MS = 30_000L
        /** 开口后静音 2 秒自动停录；传 0 关闭。 */
        const val SILENCE_AUTO_STOP_MS = 2_000L
        /** 一直没检测到说话时的兜底停录时长。 */
        const val NO_SPEECH_TIMEOUT_MS = 6_000L
        /** 峰值低于该值视为安静环境底噪（约 -30.5dBFS，高于真机实测静音底噪峰值 0.0125）。 */
        const val SILENCE_PEAK_RMS = 0.030f
        private const val LEVEL_INTERVAL_MS = 100L
        private const val CHANNEL_MASK = AudioFormat.CHANNEL_IN_MONO
        private const val AUDIO_ENCODING = AudioFormat.ENCODING_PCM_16BIT
        /** 50ms 一块：16kHz * 2 字节 * 0.05s。 */
        private const val CHUNK_BYTES = 1_600
        private const val MIN_BUFFER_BYTES = 4_096
    }
}
