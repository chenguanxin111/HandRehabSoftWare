package com.handrehab.twin.data.source

import com.handrehab.twin.domain.protocol.HandFrameContract
import com.handrehab.twin.domain.protocol.HandStateFrame
import com.handrehab.twin.util.TwinLog
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * ESP32 BLE 5.0 绳驱手套采集源（预留接口桩）。
 *
 * M2 阶段尚无实体手套硬件：启动后仅上报“未连接”状态，不产生任何帧，
 * 从而保证不会伪造 `tension5` / `imu` 数值。后续接入硬件时在本类内实现 BLE 扫描、
 * 连接与帧解析，下游 3D 孪生、训练与评估无需改动。
 */
class BleGloveHandSource : HandDataSource {

    private val framesFlow = MutableSharedFlow<HandStateFrame>(
        extraBufferCapacity = 4,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    private val statusFlow = MutableStateFlow<SourceStatus>(SourceStatus.Idle)

    override val sourceValue: String get() = HandFrameContract.SOURCE_BLE_GLOVE

    override val frames: SharedFlow<HandStateFrame> = framesFlow.asSharedFlow()
    override val status: StateFlow<SourceStatus> = statusFlow.asStateFlow()

    override suspend fun start(sessionId: String) {
        TwinLog.w("ble.start -> NotConnected (no hardware in M2) session=$sessionId")
        statusFlow.value = SourceStatus.NotConnected(NOT_CONNECTED_MESSAGE)
    }

    override suspend fun stop() {
        TwinLog.i("ble.stop")
        statusFlow.value = SourceStatus.Idle
    }

    override fun release() {
        TwinLog.i("ble.release")
        statusFlow.value = SourceStatus.Idle
    }

    companion object {
        const val NOT_CONNECTED_MESSAGE = "未检测到 BLE 手套"
    }
}
