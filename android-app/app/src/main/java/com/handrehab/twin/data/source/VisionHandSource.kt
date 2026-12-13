package com.handrehab.twin.data.source

import android.content.Context
import android.graphics.Bitmap
import android.os.SystemClock
import android.util.Size
import android.view.Surface
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.handrehab.twin.data.kinematics.HandStateOneEuroFilter
import com.handrehab.twin.data.kinematics.Kinematics15Dof
import com.handrehab.twin.data.vision.HandLandmarkerEngine
import com.handrehab.twin.data.vision.PreviewDownsampler
import com.handrehab.twin.data.vision.RgbaFrameConverter
import com.handrehab.twin.domain.protocol.HandFrameContract
import com.handrehab.twin.domain.protocol.HandStateFrame
import com.handrehab.twin.util.TwinLog
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarkerResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors

/**
 * 视觉采集源：CameraX `RGBA_8888` 分析流 -> MediaPipe `worldLandmarks` -> 15-DOF 3D 解算 + One Euro 平滑。
 *
 * - 默认后置摄像头，可一键切换前置；仅前置对画面做水平镜像。
 * - 纯视觉模式下 `tension5` 与 `imu` 恒为 null（由 [HandStateFrame] 构造校验兜底）。
 * - 摄像头与分析线程随 start/stop 启停；MediaPipe 模型只初始化一次并在多次启停间复用。
 */
class VisionHandSource(
    context: Context,
    private val lifecycleOwner: LifecycleOwner,
    private val includeLandmarks: Boolean = true,
) : HandDataSource, CameraPreviewProvider {

    private val appContext = context.applicationContext
    private val engine = HandLandmarkerEngine(appContext)
    private val converter = RgbaFrameConverter()
    private val previewDownsampler = PreviewDownsampler()
    // 高响应低延迟视觉滤波：抑制静止像素抖动同时让手指起止瞬时跟手（tau < 45ms，运动态 < 8ms）
    private val filter = HandStateOneEuroFilter(
        minCutoff = VISION_FILTER_MIN_CUTOFF,
        beta = VISION_FILTER_BETA,
        dCutoff = VISION_FILTER_D_CUTOFF,
    )
    private val positionTracker = Kinematics15Dof.PalmPositionTracker()
    private val cameraExecutor = Executors.newSingleThreadExecutor()
    private val providerFuture = ProcessCameraProvider.getInstance(appContext)

    private val framesFlow = MutableSharedFlow<HandStateFrame>(
        extraBufferCapacity = FRAME_BUFFER,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    private val statusFlow = MutableStateFlow<SourceStatus>(SourceStatus.Idle)
    private val facingFlow = MutableStateFlow(CameraFacing.REAR)
    private val previewFlow = MutableStateFlow<Bitmap?>(null)

    /** 小窗预览是否展开；折叠时跳过缩图绘制以节省分析线程耗时。 */
    @Volatile
    var previewEnabled: Boolean = true

    /** 当前显示旋转角（Surface.ROTATION_*），用于横竖屏切换时保持相机采集与关键点朝向正向。 */
    @Volatile
    private var targetRotation: Int = Surface.ROTATION_0

    private var analysisUseCase: ImageAnalysis? = null
    private var sessionId: String? = null
    private var seq = 0L
    private var lastTimestampMs = 0L
    private var lastNoHandEmitMs = 0L
    private var handLostSinceMs = 0L
    private var filterResetAfterLoss = false
    private var latchedLabel: String? = null
    private var oppositeLabelStreak = 0

    // 运行统计（仅用于日志）
    private var framesIn = 0L
    private var framesWithHand = 0L
    private var inferTotalMs = 0f
    private var captureAgeTotalMs = 0f
    private var captureAgeMaxMs = 0f
    private var analyzeErrorCount = 0
    private var statsWindowStartedMs = System.currentTimeMillis()
    private var statsWindowFramesStart = 0L
    private var lastDetectionSummary = "none"

    override val sourceValue: String
        get() = facingFlow.value.let { if (it == CameraFacing.FRONT) HandFrameContract.SOURCE_VISION_FRONT else HandFrameContract.SOURCE_VISION_REAR }

    override val frames: SharedFlow<HandStateFrame> = framesFlow.asSharedFlow()
    override val status: StateFlow<SourceStatus> = statusFlow.asStateFlow()
    override val previewFrames: StateFlow<Bitmap?> = previewFlow.asStateFlow()

    val facing: StateFlow<CameraFacing> = facingFlow.asStateFlow()

    override suspend fun start(sessionId: String) {
        if (statusFlow.value == SourceStatus.Running || statusFlow.value == SourceStatus.Starting) {
            TwinLog.i("vision.start ignored: already ${statusFlow.value}")
            return
        }
        statusFlow.value = SourceStatus.Starting
        val startedAt = System.currentTimeMillis()
        TwinLog.i("vision.start session=$sessionId facing=${facingFlow.value} includeLandmarks=$includeLandmarks")
        try {
            val provider = withContext(Dispatchers.IO) {
                val engineAlreadyReady = engine.isInitialized
                val engineStarted = System.currentTimeMillis()
                cameraExecutor.submit { engine.ensureInitialized() }.get()
                TwinLog.i(
                    "vision.engine ready (wasInitialized=$engineAlreadyReady, " +
                        "took=${System.currentTimeMillis() - engineStarted}ms)"
                )
                providerFuture.get()
            }
            this.sessionId = sessionId
            bindCamera(provider)
            statusFlow.value = SourceStatus.Running
            TwinLog.i("vision.running facing=${facingFlow.value} totalStartMs=${System.currentTimeMillis() - startedAt}")
        } catch (t: Throwable) {
            val message = causeMessage(t) ?: "相机启动失败"
            TwinLog.e("vision.start failed: $message", t)
            statusFlow.value = SourceStatus.Error(message)
        }
    }

    override suspend fun stop() {
        TwinLog.i("vision.stop status=${statusFlow.value} framesAnalyzed=$framesIn")
        withContext(Dispatchers.Main.immediate) {
            analysisUseCase?.clearAnalyzer()
            analysisUseCase = null
            if (providerFuture.isDone) {
                runCatching { providerFuture.get().unbindAll() }
                    .onFailure { TwinLog.e("vision.stop unbindAll failed", it) }
            }
        }
        statusFlow.value = SourceStatus.Idle
        previewFlow.value = null
        resetTracking()
    }

    override fun release() {
        TwinLog.i("vision.release")
        analysisUseCase?.clearAnalyzer()
        analysisUseCase = null
        runCatching { if (providerFuture.isDone) providerFuture.get().unbindAll() }
        cameraExecutor.execute { engine.release() }
        cameraExecutor.shutdown()
        converter.release()
        previewDownsampler.release()
        previewFlow.value = null
        statusFlow.value = SourceStatus.Idle
    }

    /** 跟随窗口显示旋转更新 CameraX 目标朝向，确保横竖屏切换后相机预览与手部关键点均为正向。 */
    fun updateTargetRotation(rotation: Int) {
        if (targetRotation == rotation && analysisUseCase?.targetRotation == rotation) return
        targetRotation = rotation
        TwinLog.i("vision.targetRotation=$rotation")
        analysisUseCase?.targetRotation = rotation
    }

    /** 切换前后置摄像头；运行中会自动重启采集。 */
    suspend fun switchCamera(next: CameraFacing) {
        if (facingFlow.value == next) {
            TwinLog.i("vision.switchCamera ignored: already $next")
            return
        }
        TwinLog.i("vision.switchCamera ${facingFlow.value} -> $next running=${statusFlow.value}")
        facingFlow.value = next
        if (statusFlow.value == SourceStatus.Running) {
            val currentSession = sessionId
            stop()
            if (currentSession != null) start(currentSession)
        }
    }

    private suspend fun bindCamera(provider: ProcessCameraProvider) {
        val useCase = ImageAnalysis.Builder()
            .setTargetRotation(targetRotation)
            .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
            .setResolutionSelector(
                ResolutionSelector.Builder()
                    .setResolutionStrategy(
                        ResolutionStrategy(
                            TARGET_RESOLUTION,
                            ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER,
                        )
                    )
                    .build()
            )
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .build()
        useCase.setAnalyzer(cameraExecutor) { image -> analyzeSafely(image) }

        withContext(Dispatchers.Main.immediate) {
            provider.unbindAll()
            val selector = if (facingFlow.value == CameraFacing.FRONT) {
                CameraSelector.DEFAULT_FRONT_CAMERA
            } else {
                CameraSelector.DEFAULT_BACK_CAMERA
            }
            val camera = provider.bindToLifecycle(lifecycleOwner, selector, useCase)
            useCase.targetRotation = targetRotation
            analysisUseCase = useCase
            runCatching {
                TwinLog.i(
                    "vision.bound facing=${facingFlow.value} impl=${camera.cameraInfo.implementationType} " +
                        "resolution=${useCase.resolutionInfo}"
                )
            }.onFailure { TwinLog.i("vision.bound facing=${facingFlow.value} (info unavailable: ${it.message})") }
        }
    }

    /**
     * CameraX 分析回调：拷贝像素后立即关闭 ImageProxy，再在自有位图上做推理。
     * 分析线程内的任何异常都必须就地捕获，否则会直接导致进程崩溃。
     */
    private fun analyzeSafely(image: ImageProxy) {
        try {
            analyze(image)
        } catch (t: Throwable) {
            image.close()
            analyzeErrorCount += 1
            if (analyzeErrorCount <= MAX_ANALYZE_ERROR_LOGS) {
                TwinLog.e("vision.analyze error (#$analyzeErrorCount)", t)
            }
        }
    }

    private fun analyze(image: ImageProxy) {
        val mirror = facingFlow.value == CameraFacing.FRONT
        // 相机帧的采集时刻（相对 elapsedRealtimeNanos），用于度量“采集 -> 开始分析”的延迟
        val capturedAtNanos = image.imageInfo.timestamp
        val frame = try {
            converter.toUpright(image, mirror)
        } finally {
            image.close()
        }

        val now = System.currentTimeMillis()
        val captureAgeMs = (SystemClock.elapsedRealtimeNanos() - capturedAtNanos) / 1_000_000f
        captureAgeTotalMs += captureAgeMs
        captureAgeMaxMs = maxOf(captureAgeMaxMs, captureAgeMs)
        framesIn += 1
        if (framesIn == 1L) {
            TwinLog.i(
                "vision.firstFrame raw=${frame.width}x${frame.height} mirror=$mirror " +
                    "preview=${converter.describeLastFrame()}"
            )
        }

        val timestampMs = nextTimestamp(now)
        val inferStarted = System.nanoTime()
        val result = engine.detect(frame, timestampMs)
        val inferMs = (System.nanoTime() - inferStarted) / 1_000_000f
        inferTotalMs += inferMs

        val handFrame = buildFrame(result, timestampMs, now)
        if (handFrame != null) framesWithHand += 1
        if (handFrame != null) framesFlow.tryEmit(handFrame)
        // 小窗缩图仅在展开时按 ~15fps（隔帧）更新，避免与主推理争抢分析线程和主线程重绘
        if (previewEnabled && (framesIn and 1L) == 0L) {
            previewFlow.value = previewDownsampler.downscale(frame)
        }
        logStats(now)
    }

    /** 每 5 秒输出一行轻量推理统计：帧率、检出率与平均耗时。 */
    private fun logStats(now: Long) {
        if (now - statsWindowStartedMs < STATS_INTERVAL_MS) return
        val elapsedSec = (now - statsWindowStartedMs) / 1000f
        val count = framesIn - statsWindowFramesStart
        TwinLog.i(
            "vision.stats ${"%.1f".format(count / elapsedSec)} fps ($count frames) " +
                "handDetected=$framesWithHand inferAvg=${"%.1f".format(inferTotalMs / framesIn)}ms " +
                "captureAgeAvg=${"%.0f".format(captureAgeTotalMs / framesIn)}ms " +
                "captureAgeMax=${"%.0f".format(captureAgeMaxMs)}ms " +
                "last=$lastDetectionSummary errors=$analyzeErrorCount"
        )
        statsWindowStartedMs = now
        statsWindowFramesStart = framesIn
        captureAgeMaxMs = 0f
    }

    private fun buildFrame(result: HandLandmarkerResult?, timestampMs: Long, now: Long): HandStateFrame? {
        val worldList = result?.worldLandmarks().orEmpty()
        if (worldList.isEmpty()) {
            handleHandLost(now)
            return null
        }
        handLostSinceMs = 0L
        filterResetAfterLoss = false

        val world = FloatArray(HandStateFrame.LANDMARK_COMPONENTS)
        val normalizedXy = FloatArray(HandStateFrame.LANDMARK_COUNT * 2)
        val worldLandmarks = worldList[0]
        val normalizedLandmarks = result?.landmarks()?.firstOrNull()
        for (point in 0 until HandStateFrame.LANDMARK_COUNT) {
            val landmark = worldLandmarks[point]
            world[point * 3] = landmark.x()
            world[point * 3 + 1] = landmark.y()
            world[point * 3 + 2] = landmark.z()
            normalizedLandmarks?.getOrNull(point)?.let {
                normalizedXy[point * 2] = it.x()
                normalizedXy[point * 2 + 1] = it.y()
            }
        }

        val category = result?.handednesses()?.firstOrNull()?.firstOrNull()
        val rawLabel = category?.categoryName()
        val confidence = category?.score()?.coerceIn(0f, 1f) ?: 0f
        val label = stableHandLabel(rawLabel, confidence)
        val isLeft = label == MEDIAPIPE_LEFT
        val timestampSec = timestampMs / 1000f
        lastDetectionSummary =
            "label=$rawLabel${if (label != rawLabel) "=>latched:$label" else ""} conf=${"%.2f".format(confidence)}"

        // 关键点仅做一次轻度自适应去抖，angles15 与 palmQuat 直接从同一份关键点导出，
        // 彻底消除旧版“先滤关键点、再滤角度”的二次叠加滞后，与 HandRehab_version2026 同级跟手。
        val smoothedWorld = filter.filterLandmarks(world, timestampSec)
        val palmQuat = Kinematics15Dof.computePalmQuat(smoothedWorld, isLeftHand = isLeft)

        return HandStateFrame(
            ts = now,
            seq = seq++,
            sessionId = sessionId,
            source = sourceValue,
            handedness = twinHandedness(label),
            confidence = confidence,
            angles15 = Kinematics15Dof.computeAngles15(smoothedWorld, isLeftHand = isLeft),
            palmQuat = palmQuat,
            wristPos = filter.filterWristPos(positionTracker.update(normalizedXy), timestampSec),
            landmarks21 = if (includeLandmarks) smoothedWorld else null,
        )
    }

    /**
     * 左右手锁存：手别在一次采集中保持稳定，只有相反标签足够置信且连续出现时才切换，
     * 避免置信度抖动让孪生在左右手模型之间来回跳变。
     */
    private fun stableHandLabel(rawLabel: String?, confidence: Float): String? {
        if (rawLabel != MEDIAPIPE_LEFT && rawLabel != MEDIAPIPE_RIGHT) return latchedLabel
        val current = latchedLabel
        if (current == null) {
            latchedLabel = rawLabel
            TwinLog.i("vision.handLatched label=$rawLabel")
            return rawLabel
        }
        if (rawLabel == current) {
            oppositeLabelStreak = 0
            return current
        }
        oppositeLabelStreak = if (confidence >= HAND_SWITCH_CONFIDENCE) oppositeLabelStreak + 1 else 0
        if (oppositeLabelStreak >= HAND_SWITCH_FRAMES) {
            latchedLabel = rawLabel
            oppositeLabelStreak = 0
            TwinLog.i("vision.handSwitched label=$rawLabel")
        }
        return latchedLabel
    }

    private fun handleHandLost(now: Long) {
        lastDetectionSummary = "noHand"
        if (handLostSinceMs == 0L) {
            handLostSinceMs = now
        }
        // 连续丢手超过 400ms 时复位滤波器与手别锁存，方便用户随时换另一只手训练
        if (!filterResetAfterLoss && now - handLostSinceMs >= FILTER_RESET_LOST_MS) {
            filterResetAfterLoss = true
            latchedLabel = null
            oppositeLabelStreak = 0
            filter.reset()
        }
        if (now - lastNoHandEmitMs >= NO_HAND_EMIT_INTERVAL_MS) {
            lastNoHandEmitMs = now
            val id = sessionId
            framesFlow.tryEmit(
                HandStateFrame.noHand(
                    ts = now,
                    seq = seq++,
                    source = sourceValue,
                    sessionId = id,
                )
            )
        }
    }

    private fun resetTracking() {
        seq = 0
        lastTimestampMs = 0L
        lastNoHandEmitMs = 0L
        handLostSinceMs = 0L
        filterResetAfterLoss = false
        latchedLabel = null
        oppositeLabelStreak = 0
        filter.reset()
        positionTracker.reset()
    }

    /** MediaPipe 时间戳必须单调递增，取系统时间并兜底防回退。 */
    private fun nextTimestamp(now: Long): Long {
        lastTimestampMs = maxOf(now, lastTimestampMs + 1)
        return lastTimestampMs
    }

    private fun causeMessage(t: Throwable): String? =
        (if (t is ExecutionException) t.cause else t)?.message ?: t.message

    companion object {
        // 保持 640x480 清晰输入，避免回退到 320x240 导致手部侧对相机或握拳遮挡时识别精度下降
        private val TARGET_RESOLUTION = Size(640, 480)
        private const val FRAME_BUFFER = 8
        private const val NO_HAND_EMIT_INTERVAL_MS = 200L
        private const val FILTER_RESET_LOST_MS = 400L
        private const val STATS_INTERVAL_MS = 5_000L
        private const val MAX_ANALYZE_ERROR_LOGS = 5
        private const val HAND_SWITCH_CONFIDENCE = 0.55f
        private const val HAND_SWITCH_FRAMES = 8
        // 极轻去抖参数：静止时轻微滤除像素噪点（tau ≈ 20ms），一动即抬高截止频率至 >60Hz（几乎零滞后）
        private const val VISION_FILTER_MIN_CUTOFF = 8.0f
        private const val VISION_FILTER_BETA = 0.50f
        private const val VISION_FILTER_D_CUTOFF = 6.0f

        private const val MEDIAPIPE_LEFT = "Left"
        private const val MEDIAPIPE_RIGHT = "Right"

        /**
         * MediaPipe 标签描述的是“所输入画面几何里的手别”，而孪生按画面几何还原
         * （前置画面在分析前已镜像），所以标签直接使用、不做左右对调。
         * 真机验证：未镜像的后置画面里左手掌心朝镜头 -> 标签 Left。
         */
        fun twinHandedness(mediapipeLabel: String?): String = when (mediapipeLabel) {
            MEDIAPIPE_LEFT -> HandFrameContract.HAND_LEFT
            MEDIAPIPE_RIGHT -> HandFrameContract.HAND_RIGHT
            else -> HandFrameContract.HAND_UNKNOWN
        }
    }
}
