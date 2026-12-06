package com.handrehab.twin

import com.handrehab.twin.bridge.AudioRecordEvent
import com.handrehab.twin.bridge.VoiceCoach
import com.handrehab.twin.bridge.VoiceEvents
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceEventsTest {

    private val bridge = "window.__HANDREHAB_BRIDGE__"

    @Test
    fun `record events map to bridge callbacks`() {
        assertEquals("$bridge?.onAudioRecordStarted()", VoiceEvents.audioRecord(AudioRecordEvent.Started))
        assertEquals("$bridge?.onAudioRecordCancelled()", VoiceEvents.audioRecord(AudioRecordEvent.Cancelled))
        assertEquals(
            "$bridge?.onAudioRms(0.5)",
            VoiceEvents.audioRecord(AudioRecordEvent.Level(0.5f)),
        )
        assertEquals(
            "$bridge?.onAudioRecordError(\"permission_denied\")",
            VoiceEvents.audioRecord(AudioRecordEvent.Failed(AudioRecordEvent.REASON_PERMISSION_DENIED)),
        )
        assertEquals(
            "$bridge?.onAudioRecorded(\"UklGRg==\")",
            VoiceEvents.audioRecord(AudioRecordEvent.Recorded("UklGRg==")),
        )
    }

    @Test
    fun `quotes inside failures are escaped as a JS string literal`() {
        assertEquals(
            "$bridge?.onAudioRecordError(\"say \\\"hi\\\"\")",
            VoiceEvents.audioRecord(AudioRecordEvent.Failed("say \"hi\"")),
        )
    }

    @Test
    fun `rms values are rendered as JS numbers`() {
        // 科学计数法与普通小数都是合法的 JS 数字字面量
        assertTrue(VoiceEvents.audioRecord(AudioRecordEvent.Level(2.3e-5f)).endsWith("onAudioRms(2.3E-5)"))
        assertTrue(VoiceEvents.audioRecord(AudioRecordEvent.Level(0f)).endsWith("onAudioRms(0.0)"))
    }

    @Test
    fun `tts states are quoted bridge calls`() {
        assertEquals("$bridge?.onTtsState(\"start\")", VoiceEvents.ttsState(VoiceCoach.STATE_START))
        assertEquals("$bridge?.onTtsState(\"done\")", VoiceEvents.ttsState(VoiceCoach.STATE_DONE))
        assertEquals("$bridge?.onTtsState(\"error\")", VoiceEvents.ttsState(VoiceCoach.STATE_ERROR))
    }
}
