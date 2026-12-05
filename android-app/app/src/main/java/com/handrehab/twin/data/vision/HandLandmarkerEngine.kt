package com.handrehab.twin.data.vision

import android.content.Context
import android.graphics.Bitmap
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarker
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarkerResult
import com.handrehab.twin.util.TwinLog

/**
 * MediaPipe Hand Landmarker 封装：模型只加载一次，随采集启停复用，仅在 release 时关闭。
 *
 * 运行模式选用 VIDEO + 同步 `detectForVideo`：带时间戳的连续帧跟踪更稳定，
 * 且结果同步返回，输入位图可安全复用，无需额外双缓冲。
 */
class HandLandmarkerEngine(private val context: Context) {

    @Volatile
    private var landmarker: HandLandmarker? = null
    @Volatile
    private var activeDelegate: Delegate = Delegate.CPU
    private var detectErrorCount = 0
    private var gpuFallbackTried = false

    val isInitialized: Boolean
        get() = landmarker != null

    /** 幂等初始化；必须在与推理相同的线程上调用（满足 GPU Delegate 线程亲和约束）。 */
    fun ensureInitialized() {
        if (landmarker != null) return
        val startedAt = System.currentTimeMillis()
        // 优先启用硬件 GPU Delegate（延迟通常比 CPU 低 3-4 倍），不支持时无缝回退 CPU
        if (!gpuFallbackTried && tryCreate(Delegate.GPU)) {
            activeDelegate = Delegate.GPU
            TwinLog.i(
                "landmarker initialized model=$MODEL_ASSET_PATH delegate=GPU mode=VIDEO " +
                    "took=${System.currentTimeMillis() - startedAt}ms"
            )
            return
        }
        if (tryCreate(Delegate.CPU)) {
            activeDelegate = Delegate.CPU
            TwinLog.i(
                "landmarker initialized model=$MODEL_ASSET_PATH delegate=CPU mode=VIDEO " +
                    "took=${System.currentTimeMillis() - startedAt}ms"
            )
            return
        }
        error("HandLandmarker initialization failed on both GPU and CPU delegates")
    }

    private fun tryCreate(delegate: Delegate): Boolean {
        val baseOptions = BaseOptions.builder()
            .setDelegate(delegate)
            .setModelAssetPath(MODEL_ASSET_PATH)
            .build()
        val options = HandLandmarker.HandLandmarkerOptions.builder()
            .setBaseOptions(baseOptions)
            .setRunningMode(RunningMode.VIDEO)
            .setNumHands(MAX_HANDS)
            .setMinHandDetectionConfidence(MIN_DETECTION_CONFIDENCE)
            .setMinHandPresenceConfidence(MIN_PRESENCE_CONFIDENCE)
            .setMinTrackingConfidence(MIN_TRACKING_CONFIDENCE)
            .build()
        return try {
            landmarker = HandLandmarker.createFromOptions(context, options)
            true
        } catch (t: Throwable) {
            TwinLog.w("landmarker init with delegate=$delegate failed: ${t.message}")
            landmarker = null
            false
        }
    }

    /**
     * 对单帧做推理；[timestampMs] 必须单调递增。
     *
     * [bitmap] 由调用方持有并复用：MediaPipe 的 `BitmapImageContainer.close()` 会直接
     * recycle 传入的位图，因此这里绝不能对 MPImage 调用 close()。
     */
    fun detect(bitmap: Bitmap, timestampMs: Long): HandLandmarkerResult? {
        val current = landmarker ?: return null
        val mpImage = BitmapImageBuilder(bitmap).build()
        return try {
            current.detectForVideo(mpImage, timestampMs)
        } catch (e: RuntimeException) {
            // 若 GPU 推理异常，自动降级至 CPU 重建并重试本帧
            if (activeDelegate == Delegate.GPU && !gpuFallbackTried) {
                gpuFallbackTried = true
                TwinLog.w("landmarker GPU detect failed, falling back to CPU: ${e.message}")
                runCatching { current.close() }
                landmarker = null
                if (tryCreate(Delegate.CPU)) {
                    activeDelegate = Delegate.CPU
                    val retryImage = BitmapImageBuilder(bitmap).build()
                    return runCatching { landmarker?.detectForVideo(retryImage, timestampMs) }.getOrNull()
                }
            }
            // 时间戳回退或推理异常时丢弃该帧，不中断采集
            detectErrorCount += 1
            if (detectErrorCount <= MAX_ERROR_LOGS) {
                TwinLog.e("landmarker.detectForVideo failed (#$detectErrorCount) ts=$timestampMs", e)
            }
            null
        }
    }

    fun release() {
        TwinLog.i("landmarker.release initialized=${landmarker != null}")
        landmarker?.close()
        landmarker = null
    }

    companion object {
        const val MODEL_ASSET_PATH = "hand_landmarker.task"
        private const val MAX_HANDS = 1
        private const val MIN_DETECTION_CONFIDENCE = 0.5f
        private const val MIN_PRESENCE_CONFIDENCE = 0.5f
        private const val MIN_TRACKING_CONFIDENCE = 0.5f
        private const val MAX_ERROR_LOGS = 5
    }
}
