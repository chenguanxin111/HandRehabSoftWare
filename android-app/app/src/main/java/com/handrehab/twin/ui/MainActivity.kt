package com.handrehab.twin.ui

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.hardware.display.DisplayManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Surface
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import com.handrehab.twin.bridge.AndroidHostBridge
import com.handrehab.twin.bridge.AudioAccess
import com.handrehab.twin.bridge.AudioRecordEvent
import com.handrehab.twin.bridge.AudioRecorderController
import com.handrehab.twin.bridge.CameraAccess
import com.handrehab.twin.bridge.TwinBridgeDispatcher
import com.handrehab.twin.bridge.VoiceCoach
import com.handrehab.twin.bridge.VoiceEvents
import com.handrehab.twin.bridge.RealtimeVoiceSession
import com.handrehab.twin.data.source.BleGloveHandSource
import com.handrehab.twin.data.source.HandSourceManager
import com.handrehab.twin.data.source.MockGloveHandSource
import com.handrehab.twin.data.source.SessionIdGenerator
import com.handrehab.twin.data.source.VisionHandSource
import com.handrehab.twin.domain.protocol.CoachTip
import com.handrehab.twin.util.TwinLog
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Compose 单页宿主：全屏离线 WebView（web-twin）+ 可折叠相机画中画小窗。
 *
 * 相机与 MediaPipe 仅在网页进入 P02/P03（沉浸采集页）时由 `AndroidHost.setCaptureActive(true)` 开启，
 * 回到 P01 等静态页自动暂停；页面切换到后台时暂停向 WebView 注入帧。
 * M5 起：麦克风录音（`AndroidHost.startAudioRecord()`）与系统 TTS 播报状态经语音通道即时回调网页。
 */
class MainActivity : ComponentActivity(), CameraAccess, AudioAccess {

    private val hostScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val voiceCoach by lazy { VoiceCoach(this) { state -> emitWebScript(VoiceEvents.ttsState(state)) } }
    private val bundleReady by lazy { TwinWebViewFactory.isWebBundleReady(this) }

    private lateinit var manager: HandSourceManager
    private lateinit var dispatcher: TwinBridgeDispatcher
    private lateinit var hostBridge: AndroidHostBridge
    private val realtime by lazy { RealtimeVoiceSession(::emitWebScript) }
    private var rtPermission: Boolean? = null
    private val realtimePermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        rtPermission = granted
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) publishRealtimePermission()
    }

    private fun publishRealtimePermission() {
        val granted = rtPermission ?: return
        rtPermission = null
        emitWebScript("window.dispatchEvent(new CustomEvent('handrehab-permission',{detail:$granted}))")
    }

    private lateinit var audioRecorder: AudioRecorderController
    private var permissionLauncher: ActivityResultLauncher<String>? = null
    private var recordPermissionLauncher: ActivityResultLauncher<String>? = null
    private var webView: WebView? = null
    private var displayManager: DisplayManager? = null
    private val displayListener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) = Unit
        override fun onDisplayRemoved(displayId: Int) = Unit
        override fun onDisplayChanged(displayId: Int) {
            syncVisionRotation()
        }
    }
    private var awaitingPermissionForCapture = false
    private var awaitingRecordStart = false
    private var pendingRecordHold = false
    private var pendingRecordContinuous = false
    private var startRecordingOnResume = false

    private val previewVisible = mutableStateOf(true)
    private val previewRect = mutableStateOf<PreviewRectDp?>(null)
    private val canGoBack = mutableStateOf(false)
    private val webViewGeneration = mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }
        // Debug 包开启详细日志与 WebView 远程调试（chrome://inspect），Release 包自动收敛
        TwinLog.verbose = isDebuggable
        if (isDebuggable) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        manager = HandSourceManager(
            vision = VisionHandSource(context = this, lifecycleOwner = this),
            mockGlove = MockGloveHandSource(),
            bleGlove = BleGloveHandSource(),
            newSessionId = SessionIdGenerator(getPreferences(MODE_PRIVATE))::next,
        )
        syncVisionRotation()
        displayManager = getSystemService(DisplayManager::class.java)?.also { dm ->
            dm.registerDisplayListener(displayListener, Handler(Looper.getMainLooper()))
        }
        dispatcher = TwinBridgeDispatcher(hostScope, manager) { webView }
        audioRecorder = AudioRecorderController(hostScope) { event ->
            emitWebScript(VoiceEvents.audioRecord(event))
        }
        hostBridge = AndroidHostBridge(
            manager = manager,
            cameraAccess = this,
            onPreviewVisibilityChanged = { visible ->
                TwinLog.i("host.previewVisible=$visible")
                previewVisible.value = visible
                manager.vision.previewEnabled = visible
            },
            voiceCoach = voiceCoach,
            audioRecorder = audioRecorder,
            audioAccess = this,
            realtime = realtime,
            requestRealtimePermission = { realtimePermission.launch(Manifest.permission.RECORD_AUDIO) },
            onOrientationModeChanged = { mode ->
                requestedOrientation = when (mode) {
                    "auto" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR
                    "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    else -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                }
            },
            onPreviewRectChanged = { left, top, width, height ->
                previewRect.value = if (width > 10f && height > 10f) {
                    PreviewRectDp(left, top, width, height)
                } else {
                    null
                }
            },
        )
        permissionLauncher = registerForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { granted -> onCameraPermissionResult(granted) }
        recordPermissionLauncher = registerForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { granted -> onRecordAudioPermissionResult(granted) }
        dispatcher.start()
        TwinLog.i(
            "activity.onCreate bundleReady=$bundleReady webViewDebugging=${isDebuggable} " +
                "cameraPermission=${hasPermission()} recordAudioPermission=${hasRecordAudioPermission()}"
        )

        setContent {
            TwinHostScreen(
                immersive = manager.immersiveWanted.collectAsState().value,
                previewVisible = previewVisible.value,
                previewRect = previewRect.value,
                previewFrames = manager.cameraPreviewFrames,
                bundleReady = bundleReady,
                webViewGeneration = webViewGeneration.intValue,
                canGoBack = canGoBack.value,
                createWebView = ::createWebView,
                onBack = { webView?.goBack() },
            )
        }
    }

    override fun onResume() {
        super.onResume()
        publishRealtimePermission()
        TwinLog.i("activity.onResume immersive=${manager.immersiveWanted.value}")
        syncVisionRotation()
        dispatcher.setHostVisible(true)
        if (startRecordingOnResume) {
            startRecordingOnResume = false
            startPendingRecording()
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        syncVisionRotation()
    }

    override fun onPause() {
        TwinLog.i("activity.onPause immersive=${manager.immersiveWanted.value}")
        dispatcher.setHostVisible(false)
        // 退到后台不再持有麦克风，丢弃进行中的录音
        realtime.stop(reason = "background")
        audioRecorder.cancelRecording()
        super.onPause()
    }

    override fun onDestroy() {
        TwinLog.i("activity.onDestroy")
        displayManager?.unregisterDisplayListener(displayListener)
        displayManager = null
        dispatcher.stop()
        webView?.destroy()
        webView = null
        manager.release()
        realtime.stop()
        voiceCoach.release()
        hostScope.cancel()
        super.onDestroy()
    }

    private fun currentDisplayRotation(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            display?.rotation ?: Surface.ROTATION_0
        } else {
            @Suppress("DEPRECATION")
            windowManager.defaultDisplay?.rotation ?: Surface.ROTATION_0
        }

    private fun syncVisionRotation() {
        if (::manager.isInitialized) {
            manager.vision.updateTargetRotation(currentDisplayRotation())
        }
    }

    // ---------- CameraAccess ----------

    override fun hasPermission(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    override fun requestPermission() {
        awaitingPermissionForCapture = true
        TwinLog.i("host.requestCameraPermission")
        runOnUiThread { permissionLauncher?.launch(Manifest.permission.CAMERA) }
    }

    private fun onCameraPermissionResult(granted: Boolean) {
        TwinLog.i(
            "host.cameraPermissionResult granted=$granted " +
                "awaitingCapture=$awaitingPermissionForCapture " +
                "rationale=${shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)}"
        )
        if (granted) {
            if (awaitingPermissionForCapture) manager.setCaptureActive(true)
        } else {
            manager.pushTip(CoachTip(level = "warn", text = CAMERA_DENIED_TIP))
            val permanentlyDenied = !shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)
            if (permanentlyDenied) openAppSettings()
        }
        awaitingPermissionForCapture = false
    }

    private fun openAppSettings() {
        TwinLog.w("host.openAppSettings (camera permission permanently denied)")
        val intent = Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", packageName, null),
        )
        runCatching { startActivity(intent) }
            .onFailure { TwinLog.e("host.openAppSettings failed", it) }
    }

    // ---------- AudioAccess ----------

    override fun hasRecordAudioPermission(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED

    override fun requestRecordAudioPermission(holdMode: Boolean, continuous: Boolean) {
        awaitingRecordStart = true
        pendingRecordHold = holdMode
        pendingRecordContinuous = continuous
        TwinLog.i("host.requestRecordAudioPermission continuous=$continuous")
        runOnUiThread { recordPermissionLauncher?.launch(Manifest.permission.RECORD_AUDIO) }
    }

    private fun onRecordAudioPermissionResult(granted: Boolean) {
        TwinLog.i(
            "host.recordAudioPermissionResult granted=$granted awaitingStart=$awaitingRecordStart"
        )
        if (!awaitingRecordStart) return
        awaitingRecordStart = false
        if (granted) {
            // 麦克风属 while-in-use 权限：权限弹窗关闭后 Activity 尚未 resumed 时，等 onResume 再开录
            if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
                startPendingRecording()
            } else {
                startRecordingOnResume = true
            }
            return
        }
        // 拒绝权限：回传友好提示而非崩溃，网页自动降级为「常问」快捷面板
        TwinLog.w("host.recordAudioPermissionDenied")
        emitWebScript(
            VoiceEvents.audioRecord(
                AudioRecordEvent.Failed(AudioRecordEvent.REASON_PERMISSION_DENIED)
            )
        )
    }

    private fun startPendingRecording() {
        if (pendingRecordContinuous) {
            pendingRecordContinuous = false
            audioRecorder.startHandsFreeListening()
            return
        }
        audioRecorder.startRecording(
            silenceAutoStopMs =
                if (pendingRecordHold) 0L else AudioRecorderController.SILENCE_AUTO_STOP_MS
        )
    }

    /** 立即把语音事件脚本注入 WebView（不经过手部帧通道的合并背压）。 */
    private fun emitWebScript(script: String) {
        runOnUiThread { webView?.evaluateJavascript(script, null) }
    }

    // ---------- WebView ----------

    private fun createWebView(context: Context): WebView =
        TwinWebViewFactory.create(
            context = context,
            bridge = hostBridge,
            onRenderProcessGone = ::recreateWebView,
            onHistoryChanged = { view ->
                canGoBack.value = view.canGoBack()
                TwinLog.i("host.canGoBack=${canGoBack.value}")
            },
            onPageFinished = ::onWebPageFinished,
        ).also { created ->
            webView = created
            canGoBack.value = false
            TwinLog.i("host.loadUrl ${TwinWebViewFactory.ENTRY_URL}")
            created.loadUrl(TwinWebViewFactory.ENTRY_URL)
        }

    /** 网页加载完成后补发连接状态；稍后再发一次，确保桥接对象已注册。 */
    private fun onWebPageFinished() {
        TwinLog.i("host.pageFinished -> resend state")
        dispatcher.resendState()
        hostScope.launch {
            delay(STATE_RESEND_DELAY_MS)
            dispatcher.resendState()
        }
    }

    /** WebView 渲染进程崩溃后销毁并重建。 */
    private fun recreateWebView() {
        TwinLog.w("host.recreateWebView (render process gone)")
        webView = null
        canGoBack.value = false
        webViewGeneration.intValue += 1
    }

    private val isDebuggable: Boolean
        get() = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0

    private companion object {
        const val CAMERA_DENIED_TIP = "需要相机权限才能识别手部动作，请允许后重试"
        const val STATE_RESEND_DELAY_MS = 600L
    }
}
