package com.handrehab.twin.data.source

import com.handrehab.twin.domain.protocol.BridgeConnectionState
import com.handrehab.twin.domain.protocol.CoachTip
import com.handrehab.twin.domain.protocol.HandFrameContract
import com.handrehab.twin.domain.protocol.HandFrameJson
import com.handrehab.twin.domain.protocol.HandStateFrame
import com.handrehab.twin.util.TwinLog
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * 采集源管理器：桥接层与业务层唯一依赖的入口。
 *
 * - `setCaptureActive`：仅进入 P02/P03 等采集页面时启动采集源，回到静态页自动停止以省电。
 * - `setDataSource`：在视觉 / 仿真手套 / BLE 手套之间切换，下游只消费统一的帧流。
 * - 所有控制请求经互斥锁串行化并按“期望状态”收敛，快速连点不会造成重复初始化或状态错乱。
 */
class HandSourceManager(
    val vision: VisionHandSource,
    val mockGlove: MockGloveHandSource,
    val bleGlove: BleGloveHandSource,
    private val newSessionId: () -> String,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val controlMutex = Mutex()

    private val framesFlow = MutableSharedFlow<HandStateFrame>(
        extraBufferCapacity = FRAME_BUFFER,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    private val tipsFlow = MutableSharedFlow<CoachTip>(
        extraBufferCapacity = TIP_BUFFER,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    private val stateFlow = MutableStateFlow(
        BridgeConnectionState(
            mode = MODE_STANDALONE,
            wsConnected = false,
            cameraFacing = CameraFacing.REAR.wireValue,
            activeSource = HandFrameContract.SOURCE_VISION_REAR,
            captureActive = false,
        ),
    )

    private var desiredKind = DataSourceKind.VISION
    private var activeKind = DataSourceKind.VISION
    private var active: HandDataSource = vision
    private var captureWanted = false
    private var forwardJob: Job? = null
    private var lastReportedIssue: String? = null

    /** 合并后的实时帧流（无论当前激活的是哪种采集源）。 */
    val frames: SharedFlow<HandStateFrame> = framesFlow.asSharedFlow()

    /** 原生 -> Web 的连接状态。 */
    val connectionState: StateFlow<BridgeConnectionState> = stateFlow.asStateFlow()

    /** 原生提示流（权限被拒、硬件未连接、相机故障等）。 */
    val tips: SharedFlow<CoachTip> = tipsFlow.asSharedFlow()

    /** 页面是否处于需要采集的沉浸态（P02/P03），用于系统栏配色。 */
    val immersiveWanted: StateFlow<Boolean> get() = immersiveFlow
    private val immersiveFlow = MutableStateFlow(false)

    val cameraPreviewFrames: StateFlow<android.graphics.Bitmap?> get() = vision.previewFrames

    init {
        forwardFrames()
    }

    fun setCaptureActive(active: Boolean) {
        TwinLog.i("manager.setCaptureActive($active) previousWanted=$captureWanted kind=$desiredKind")
        captureWanted = active
        immersiveFlow.value = active
        reconcile()
    }

    fun setDataSource(kind: DataSourceKind) {
        TwinLog.i("manager.setDataSource($kind) previous=$desiredKind captureWanted=$captureWanted")
        desiredKind = kind
        reconcile()
    }

    fun switchCamera(facing: CameraFacing) {
        TwinLog.i("manager.switchCamera($facing) current=${vision.facing.value}")
        scope.launch {
            controlMutex.withLock {
                vision.switchCamera(facing)
                publishState()
            }
        }
    }

    fun pushTip(tip: CoachTip) {
        TwinLog.i("manager.pushTip level=${tip.level} text=${tip.text}")
        tipsFlow.tryEmit(tip)
    }

    fun release() {
        TwinLog.i("manager.release")
        scope.launch {
            controlMutex.withLock {
                stopQuietly(active)
                publishState()
            }
        }.invokeOnCompletion {
            forwardJob?.cancel()
            vision.release()
            mockGlove.release()
            bleGlove.release()
            scope.cancel()
            TwinLog.i("manager.released")
        }
    }

    /** 按最新期望状态收敛：切源 -> 启停 -> 发布连接状态。 */
    private fun reconcile() {
        scope.launch {
            controlMutex.withLock {
                if (activeKind != desiredKind) {
                    TwinLog.i("manager.switchSource $activeKind -> $desiredKind")
                    stopQuietly(active)
                    activeKind = desiredKind
                    active = sourceFor(desiredKind)
                    lastReportedIssue = null
                    forwardFrames()
                }
                val running = isRunning(active)
                if (captureWanted && !running) {
                    val sessionId = newSessionId()
                    TwinLog.i("manager.start source=$activeKind session=$sessionId")
                    try {
                        active.start(sessionId)
                    } catch (t: Throwable) {
                        TwinLog.e("manager.start failed source=$activeKind", t)
                    }
                } else if (!captureWanted && running) {
                    TwinLog.i("manager.stop source=$activeKind")
                    stopQuietly(active)
                } else {
                    TwinLog.d("manager.reconcile no-op captureWanted=$captureWanted running=$running status=${active.status.value}")
                }
                publishState()
            }
        }
    }

    private fun forwardFrames() {
        forwardJob?.cancel()
        forwardJob = scope.launch {
            active.frames.collect { framesFlow.tryEmit(it) }
        }
    }

    private fun isRunning(source: HandDataSource): Boolean =
        source.status.value.let { it is SourceStatus.Running || it is SourceStatus.Starting }

    private suspend fun stopQuietly(source: HandDataSource) {
        try {
            source.stop()
        } catch (t: Throwable) {
            TwinLog.e("manager.stop failed source=${source.sourceValue}", t)
        }
    }

    private fun sourceFor(kind: DataSourceKind): HandDataSource = when (kind) {
        DataSourceKind.VISION -> vision
        DataSourceKind.MOCK_GLOVE -> mockGlove
        DataSourceKind.BLE_GLOVE -> bleGlove
    }

    private fun publishState() {
        val status = active.status.value
        val state = BridgeConnectionState(
            mode = MODE_STANDALONE,
            wsConnected = false,
            cameraFacing = vision.facing.value.wireValue,
            activeSource = active.sourceValue,
            captureActive = status is SourceStatus.Running || status is SourceStatus.Starting,
        )
        stateFlow.value = state
        TwinLog.i("manager.state ${HandFrameJson.toJson(state)} status=$status")
        reportIssueIfNeeded(status)
    }

    /** 采集异常只提示一次，避免 30Hz 级别刷屏。 */
    private fun reportIssueIfNeeded(status: SourceStatus) {
        val message = when (status) {
            is SourceStatus.Error -> status.message
            is SourceStatus.NotConnected -> status.message
            else -> null
        }
        if (message != null && message != lastReportedIssue) {
            lastReportedIssue = message
            TwinLog.w("manager.issue $message")
            tipsFlow.tryEmit(CoachTip(level = "warn", text = message))
        }
    }

    companion object {
        const val MODE_STANDALONE = "standalone"
        private const val FRAME_BUFFER = 8
        private const val TIP_BUFFER = 8
    }
}
