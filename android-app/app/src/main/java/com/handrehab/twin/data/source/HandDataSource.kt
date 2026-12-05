package com.handrehab.twin.data.source

import com.handrehab.twin.domain.protocol.HandStateFrame
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow

/** 摄像头朝向。 */
enum class CameraFacing(val wireValue: String) {
    REAR("rear"),
    FRONT("front");

    companion object {
        fun fromWire(value: String?): CameraFacing = if (value == FRONT.wireValue) FRONT else REAR
    }
}

/** 采集源选择（对应桥接 `AndroidHost.setDataSource` 的入参）。 */
enum class DataSourceKind(val wireValue: String) {
    VISION("vision"),
    MOCK_GLOVE("mock_glove"),
    BLE_GLOVE("ble_glove");

    companion object {
        fun fromWire(value: String?): DataSourceKind =
            entries.firstOrNull { it.wireValue == value } ?: VISION
    }
}

/** 采集源运行状态。 */
sealed interface SourceStatus {
    data object Idle : SourceStatus
    data object Starting : SourceStatus
    data object Running : SourceStatus
    data class NotConnected(val message: String) : SourceStatus
    data class Error(val message: String) : SourceStatus
}

/**
 * 统一采集抽象（01-architecture-and-protocol.md §3）。
 * 业务层与桥接传输层只依赖本接口，不得直接耦合 CameraX / MediaPipe / BLE 具体实现。
 */
interface HandDataSource {
    /** 当前对应的 `HandStateFrame.source` 取值（如 vision_rear / mock_glove）。 */
    val sourceValue: String

    /** 实时手部状态帧流。 */
    val frames: SharedFlow<HandStateFrame>

    /** 采集源运行状态。 */
    val status: StateFlow<SourceStatus>

    /** 启动采集；重复调用安全，已在运行时直接返回。 */
    suspend fun start(sessionId: String)

    /** 暂停采集并释放占用的硬件（摄像头等），实例可再次 start 复用。 */
    suspend fun stop()

    /** 彻底释放全部资源。 */
    fun release()
}

/** 可提供相机预览位图的采集源（仅视觉源实现，供原生画中画小窗使用）。 */
interface CameraPreviewProvider {
    val previewFrames: StateFlow<android.graphics.Bitmap?>
}
