package com.handrehab.twin.bridge

import org.json.JSONObject

/**
 * 语音事件 -> `window.__HANDREHAB_BRIDGE__` 调用脚本。
 *
 * 与手部帧通道独立：语音事件（音量、录音结果、TTS 状态）必须立即投递，不参与帧合并背压。
 */
internal object VoiceEvents {
    private const val BRIDGE = "window.__HANDREHAB_BRIDGE__"

    fun audioRecord(event: AudioRecordEvent): String = when (event) {
        AudioRecordEvent.Started -> "$BRIDGE?.onAudioRecordStarted()"
        is AudioRecordEvent.Level -> "$BRIDGE?.onAudioRms(${event.rms})"
        is AudioRecordEvent.Recorded ->
            "$BRIDGE?.onAudioRecorded(${JSONObject.quote(event.wavBase64)})"
        AudioRecordEvent.Cancelled -> "$BRIDGE?.onAudioRecordCancelled()"
        AudioRecordEvent.NoSpeech -> "$BRIDGE?.onAudioRecordNoSpeech()"
        AudioRecordEvent.HandsFreeSpeechStart -> "$BRIDGE?.onHandsFreeSpeechStart()"
        is AudioRecordEvent.HandsFreeUtterance ->
            "$BRIDGE?.onHandsFreeUtterance(${JSONObject.quote(event.wavBase64)})"
        is AudioRecordEvent.Failed ->
            "$BRIDGE?.onAudioRecordError(${JSONObject.quote(event.reason)})"
    }

    fun ttsState(state: String): String = "$BRIDGE?.onTtsState(${JSONObject.quote(state)})"
}
