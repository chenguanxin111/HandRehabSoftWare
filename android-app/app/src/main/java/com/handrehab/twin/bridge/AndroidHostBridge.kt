package com.handrehab.twin.bridge

import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import com.handrehab.twin.data.source.CameraFacing
import com.handrehab.twin.data.source.DataSourceKind
import com.handrehab.twin.data.source.HandSourceManager
import com.handrehab.twin.domain.protocol.CoachTip
import com.handrehab.twin.util.TwinLog

/** 相机权限闸门，由宿主 Activity 实现。 */
interface CameraAccess {
    fun hasPermission(): Boolean

    /** 请求权限；授权成功后由宿主继续开启采集。 */
    fun requestPermission()
}

/** 麦克风权限闸门，由宿主 Activity 实现。 */
interface AudioAccess {
    fun hasRecordAudioPermission(): Boolean

    /**
     * 请求权限；授权成功后由宿主按模式启动录音，拒绝时回传 `permission_denied`。
     * `continuous=true` 为 P02 常开免提 VAD 监听；`holdMode=true` 为按住说话。
     */
    fun requestRecordAudioPermission(holdMode: Boolean, continuous: Boolean = false)
}

/**
 * Web -> Android 原生桥（01-architecture-and-protocol.md §5.2），通过 `window.AndroidHost` 暴露给网页。
 * 所有方法运行在 WebView 的 JavaBridge 线程，仅做线程安全的状态投递，不直接操作视图。
 */
class AndroidHostBridge(
    private val manager: HandSourceManager,
    private val cameraAccess: CameraAccess,
    private val onPreviewVisibilityChanged: (Boolean) -> Unit,
    private val voiceCoach: VoiceCoach,
    private val audioRecorder: AudioRecorderController,
    private val audioAccess: AudioAccess,
    private val realtime: RealtimeVoiceSession,
    private val requestRealtimePermission: () -> Unit,
    private val onOrientationModeChanged: (String) -> Unit = {},
    private val onPreviewRectChanged: (Float, Float, Float, Float) -> Unit = { _, _, _, _ -> },
    private val mainHandler: Handler = Handler(Looper.getMainLooper()),
) {

    @JavascriptInterface
    fun startRealtimeVoice(url: String, token: String, id: String): String {
        if (audioRecorder.isActive || realtime.active) return BUSY
        if (!audioAccess.hasRecordAudioPermission()) {
            mainHandler.post { requestRealtimePermission() }
            return PENDING_PERMISSION
        }
        voiceCoach.stop()
        return if (realtime.start(url, token, id)) OK else UNSUPPORTED
    }

    @JavascriptInterface
    fun sendRealtimeEvent(id: String, data: String) = realtime.send(id, data)

    @JavascriptInterface
    fun stopRealtimeVoice(id: String) = realtime.stop(id)

    /** 进入 P02/P03 时开启摄像头与 MediaPipe 推理，回到静态页自动暂停。 */
    @JavascriptInterface
    fun setCaptureActive(active: Boolean) {
        TwinLog.i("bridge.setCaptureActive($active) hasPermission=${cameraAccess.hasPermission()}")
        if (active && !cameraAccess.hasPermission()) {
            cameraAccess.requestPermission()
            return
        }
        manager.setCaptureActive(active)
    }

    /** 展开或折叠相机画中画小窗。 */
    @JavascriptInterface
    fun setCameraPreviewVisible(visible: Boolean) {
        TwinLog.i("bridge.setCameraPreviewVisible($visible)")
        mainHandler.post { onPreviewVisibilityChanged(visible) }
    }

    /** 同步 Web 侧“实况”占位槽在视口内的坐标（CSS px ≈ dp），宽高 <= 10 时退回默认右上角。 */
    @JavascriptInterface
    fun setCameraPreviewRect(left: Float, top: Float, width: Float, height: Float) {
        if (!left.isFinite() || !top.isFinite() || !width.isFinite() || !height.isFinite()) return
        mainHandler.post { onPreviewRectChanged(left, top, width, height) }
    }

    /** 动态切换屏幕方向："auto" | "portrait" | "landscape"。 */
    @JavascriptInterface
    fun setOrientationMode(mode: String?) {
        val normalized = when (mode?.lowercase()) {
            "auto", "landscape", "portrait" -> mode.lowercase()
            else -> "portrait"
        }
        TwinLog.i("bridge.setOrientationMode($normalized)")
        mainHandler.post { onOrientationModeChanged(normalized) }
    }

    /** 切换摄像头："rear"（默认）或 "front"。 */
    @JavascriptInterface
    fun switchCamera(facing: String) {
        TwinLog.i("bridge.switchCamera($facing)")
        manager.switchCamera(CameraFacing.fromWire(facing))
    }

    /** 切换采集源："vision" / "mock_glove" / "ble_glove"。 */
    @JavascriptInterface
    fun setDataSource(source: String) {
        TwinLog.i("bridge.setDataSource($source)")
        manager.setDataSource(DataSourceKind.fromWire(source))
    }

    /** M4 启用：直连独立后端服务器。M2 为纯单机版本，明确返回未支持而不伪装成功。 */
    @JavascriptInterface
    fun connectBackend(serverUrl: String?, roomId: String?): String {
        TwinLog.w("bridge.connectBackend called in M2 (unsupported): serverUrl=$serverUrl roomId=$roomId")
        manager.pushTip(CoachTip(level = "info", text = "云端同步将在后续版本开放"))
        return UNSUPPORTED
    }

    @JavascriptInterface
    fun disconnectSync(): String {
        TwinLog.w("bridge.disconnectSync called in M2 (unsupported)")
        return UNSUPPORTED
    }

    /** M4 启用：扫码获取后端地址与房间号。 */
    @JavascriptInterface
    fun openQrScanner(): String {
        TwinLog.w("bridge.openQrScanner called in M2 (unsupported)")
        return UNSUPPORTED
    }

    /** 可选：调用 Android 原生 TTS 播报提示语。 */
    @JavascriptInterface
    fun speak(text: String?) {
        TwinLog.i("bridge.speak")
        if (!text.isNullOrBlank()) voiceCoach.speak(text)
    }

    /** 立即停止当前 Android 原生 TTS 朗读。 */
    @JavascriptInterface
    fun stopSpeak() {
        TwinLog.i("bridge.stopSpeak()")
        voiceCoach.stop()
    }

    /**
     * M5：开始录音（16kHz 单声道 WAV）。首次调用会先申请系统麦克风权限，
     * 授权后开始采集并回调 `onAudioRecordStarted()`，拒绝则回调 `onAudioRecordError`。
     */
    @JavascriptInterface
    fun startAudioRecord(holdMode: Boolean): String {
        TwinLog.i(
            "bridge.startAudioRecord hold=$holdMode " +
                "hasPermission=${audioAccess.hasRecordAudioPermission()}"
        )
        return when {
            audioRecorder.isActive || realtime.active -> BUSY
            !audioAccess.hasRecordAudioPermission() -> {
                audioAccess.requestRecordAudioPermission(holdMode)
                PENDING_PERMISSION
            }
            else -> if (audioRecorder.startRecording(silenceAutoStopMs = silenceAutoStopMs(holdMode))) OK
            else BUSY
        }
    }

    private fun silenceAutoStopMs(holdMode: Boolean): Long =
        if (holdMode) 0L else AudioRecorderController.SILENCE_AUTO_STOP_MS

    /** M5：正常停录，WAV 经 `onAudioRecorded(base64Wav)` 回传网页。 */
    @JavascriptInterface
    fun stopAudioRecord(): String {
        TwinLog.i("bridge.stopAudioRecord")
        audioRecorder.stopRecording()
        return OK
    }

    /** M5：取消录音，立即丢弃缓冲并释放麦克风。 */
    @JavascriptInterface
    fun cancelAudioRecord(): String {
        TwinLog.i("bridge.cancelAudioRecord")
        audioRecorder.cancelRecording()
        return OK
    }

    /** Phase C：开启 P02 常开免提 VAD 监听，检测到完整一句话经 `onHandsFreeUtterance` 回传。 */
    @JavascriptInterface
    fun startHandsFreeListening(): String {
        TwinLog.i(
            "bridge.startHandsFreeListening hasPermission=${audioAccess.hasRecordAudioPermission()}"
        )
        return when {
            audioRecorder.isHandsFreeActive -> OK
            audioRecorder.isActive || realtime.active -> BUSY
            !audioAccess.hasRecordAudioPermission() -> {
                audioAccess.requestRecordAudioPermission(holdMode = false, continuous = true)
                PENDING_PERMISSION
            }
            else -> if (audioRecorder.startHandsFreeListening()) OK else BUSY
        }
    }

    /** Phase C：停止 P02 免提持续监听并释放麦克风。 */
    @JavascriptInterface
    fun stopHandsFreeListening(): String {
        TwinLog.i("bridge.stopHandsFreeListening")
        audioRecorder.stopHandsFreeListening()
        return OK
    }

    /** Phase C：半双工防回声门控，播报期间屏蔽 VAD。 */
    @JavascriptInterface
    fun setHandsFreeMuted(muted: Boolean): String {
        audioRecorder.setHandsFreeMuted(muted)
        return OK
    }

    companion object {
        const val UNSUPPORTED = "unsupported_in_m2"
        const val OK = "ok"
        const val BUSY = "busy"
        const val PENDING_PERMISSION = "pending_permission"
    }
}
