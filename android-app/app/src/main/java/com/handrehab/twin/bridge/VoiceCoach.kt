package com.handrehab.twin.bridge

import android.content.Context
import android.speech.tts.TextToSpeech
import java.util.Locale
import java.util.concurrent.atomic.AtomicLong

/** 原生语音播报（可选能力），用于达标鼓励等短句提示。 */
class VoiceCoach(context: Context) {

    private val engine: TextToSpeech? = TextToSpeech(context.applicationContext) { status ->
        if (status == TextToSpeech.SUCCESS) {
            val result = this.engine?.setLanguage(Locale.CHINA)
            ready = result != null && result != TextToSpeech.LANG_MISSING_DATA &&
                result != TextToSpeech.LANG_NOT_SUPPORTED
        }
    }
    private val utteranceCounter = AtomicLong(0)

    @Volatile
    private var ready = false

    fun speak(text: String) {
        val tts = engine ?: return
        if (!ready) return
        val utteranceId = "coach-${utteranceCounter.incrementAndGet()}"
        tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, utteranceId)
    }

    fun stop() {
        engine?.stop()
    }

    fun release() {
        engine?.stop()
        engine?.shutdown()
        ready = false
    }
}
