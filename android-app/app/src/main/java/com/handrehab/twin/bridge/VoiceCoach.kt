package com.handrehab.twin.bridge

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.handrehab.twin.util.TwinLog
import java.util.Locale
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * 系统离线 TTS 播报（可选能力）：云端百炼 TTS 不可用时的端侧兜底，也用于低延迟训练口令。
 *
 * - 播报状态（[STATE_START] / [STATE_DONE] / [STATE_ERROR]）经 [onState] 回传网页，
 *   用于自动复位朗读图标与半双工防回声；
 * - 默认引擎不支持中文时（部分 OPPO / 小米机型）自动轮询其他已安装引擎；
 * - `QUEUE_FLUSH` 新播报打断旧播报，语速 0.94 适合中老年听清。
 */
class VoiceCoach(
    context: Context,
    private val onState: (String) -> Unit,
) {
    companion object {
        const val STATE_START = "start"
        const val STATE_DONE = "done"
        const val STATE_ERROR = "error"
        private const val SPEECH_RATE = 0.94f
    }

    private val appContext = context.applicationContext
    private val engine = AtomicReference<TextToSpeech?>(null)
    private val activeUtteranceId = AtomicReference<String?>(null)
    private val utteranceCounter = AtomicLong(0)

    /** 系统默认引擎之外的候选引擎，按顺序兜底。 */
    private val fallbackEngines = ArrayDeque<String>()

    @Volatile
    private var ready = false

    @Volatile
    private var released = false

    /** 引擎尚未就绪时暂存的待播报文本，就绪后自动补播。 */
    @Volatile
    private var pendingText: String? = null

    init {
        val installed = runCatching {
            appContext.packageManager.queryIntentServices(
                Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), 0
            ).map { it.serviceInfo.packageName }
        }.getOrDefault(emptyList())
        fallbackEngines.addAll(installed)
        TwinLog.i("voiceCoach.engines=$installed")
        connect(null)
    }

    private fun connect(enginePackage: String?) {
        var candidate: TextToSpeech? = null
        candidate = TextToSpeech(
            appContext,
            { status -> candidate?.let { onInit(it, status) } },
            enginePackage,
        )
    }

    private fun onInit(tts: TextToSpeech, status: Int) {
        if (released) {
            tts.shutdown()
            return
        }
        val langResult = if (status == TextToSpeech.SUCCESS) tts.setLanguage(Locale.CHINA) else status
        val languageReady = langResult >= 0 &&
            langResult != TextToSpeech.LANG_MISSING_DATA &&
            langResult != TextToSpeech.LANG_NOT_SUPPORTED
        if (!languageReady) {
            val failed = tts.defaultEngine ?: "default"
            TwinLog.w("voiceCoach.engineUnavailable engine=$failed status=$status lang=$langResult")
            tts.shutdown()
            tryNextEngine(failed)
            return
        }

        tts.setSpeechRate(SPEECH_RATE)
        tts.setPitch(1.0f)
        tts.setOnUtteranceProgressListener(progressListener)
        engine.set(tts)
        ready = true
        TwinLog.i("voiceCoach.ready engine=${tts.defaultEngine}")
        pendingText?.let { pending ->
            pendingText = null
            enqueue(tts, pending)
        }
    }

    private fun tryNextEngine(failed: String) {
        val next = generateSequence { fallbackEngines.removeFirstOrNull() }
            .firstOrNull { it != failed }
        if (next != null) {
            connect(next)
            return
        }
        ready = false
        TwinLog.w("voiceCoach.noChineseEngine: no installed TTS engine supports zh-CN")
        pendingText?.let {
            pendingText = null
            onState(STATE_ERROR)
        }
    }

    /**
     * 播报一段文本。引擎仍在初始化时返回 true 并在就绪后自动补播；
     * 文本为空、已释放或引擎立即拒绝时返回 false。
     */
    fun speak(text: String): Boolean {
        val clean = text.trim()
        if (clean.isEmpty() || released) return false
        val tts = engine.get()
        if (tts == null || !ready) {
            pendingText = clean
            return true
        }
        pendingText = null
        return enqueue(tts, clean)
    }

    private fun enqueue(tts: TextToSpeech, text: String): Boolean {
        val utteranceId = "coach-${utteranceCounter.incrementAndGet()}"
        activeUtteranceId.set(utteranceId)
        val result = tts.speak(text, TextToSpeech.QUEUE_FLUSH, Bundle(), utteranceId)
        if (result == TextToSpeech.ERROR) {
            TwinLog.w("voiceCoach.speakRejected id=$utteranceId")
            activeUtteranceId.set(null)
            onState(STATE_ERROR)
            return false
        }
        TwinLog.i("voiceCoach.speak id=$utteranceId len=${text.length}")
        return true
    }

    /** 立即停止当前朗读；被打断播报的回调会被丢弃，不会误触发网页的结束/错误逻辑。 */
    fun stop() {
        pendingText = null
        activeUtteranceId.set(null)
        engine.get()?.stop()
    }

    fun release() {
        released = true
        ready = false
        pendingText = null
        activeUtteranceId.set(null)
        engine.getAndSet(null)?.let { tts ->
            tts.stop()
            tts.shutdown()
        }
    }

    private val progressListener = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {
            if (utteranceId != null && utteranceId == activeUtteranceId.get()) onState(STATE_START)
        }

        override fun onDone(utteranceId: String?) {
            finish(utteranceId, STATE_DONE)
        }

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?, errorCode: Int) {
            TwinLog.w("voiceCoach.utteranceError id=$utteranceId code=$errorCode")
            finish(utteranceId, STATE_ERROR)
        }

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) {
            finish(utteranceId, STATE_ERROR)
        }
    }

    private fun finish(utteranceId: String?, state: String) {
        // 只认当前播报；已 stop()/被打断的播报不再回传
        if (utteranceId == null || !activeUtteranceId.compareAndSet(utteranceId, null)) return
        onState(state)
    }
}
