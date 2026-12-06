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

/**
 * Web -> Android 原生桥（01-architecture-and-protocol.md §5.2），通过 `window.AndroidHost` 暴露给网页。
 * 所有方法运行在 WebView 的 JavaBridge 线程，仅做线程安全的状态投递，不直接操作视图。
 */
class AndroidHostBridge(
    private val manager: HandSourceManager,
    private val cameraAccess: CameraAccess,
    private val onPreviewVisibilityChanged: (Boolean) -> Unit,
    private val voiceCoach: VoiceCoach,
    private val mainHandler: Handler = Handler(Looper.getMainLooper()),
) {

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

    /** 展开或折叠右上角相机画中画小窗。 */
    @JavascriptInterface
    fun setCameraPreviewVisible(visible: Boolean) {
        TwinLog.i("bridge.setCameraPreviewVisible($visible)")
        mainHandler.post { onPreviewVisibilityChanged(visible) }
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
        TwinLog.i("bridge.speak($text)")
        if (!text.isNullOrBlank()) voiceCoach.speak(text)
    }

    /** 立即停止当前 Android 原生 TTS 朗读。 */
    @JavascriptInterface
    fun stopSpeak() {
        TwinLog.i("bridge.stopSpeak()")
        voiceCoach.stop()
    }

    companion object {
        const val UNSUPPORTED = "unsupported_in_m2"
    }
}
