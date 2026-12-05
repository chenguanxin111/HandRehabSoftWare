package com.handrehab.twin.data.source

import com.handrehab.twin.data.kinematics.Kinematics15Dof
import com.handrehab.twin.domain.protocol.HandFrameContract
import com.handrehab.twin.domain.protocol.HandStateFrame
import com.handrehab.twin.domain.protocol.ImuData
import com.handrehab.twin.util.TwinLog
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * 仿真手套测试源：按固定节律生成带“模拟张力 + IMU”的测试帧。
 * 所有帧 `source = "mock_glove"`，界面必须显式标注“仿真测试”，不得与真实传感器数据混淆。
 */
class MockGloveHandSource(
    private val handedness: String = HandFrameContract.HAND_RIGHT,
) : HandDataSource {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val framesFlow = MutableSharedFlow<HandStateFrame>(
        extraBufferCapacity = 4,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    private val statusFlow = MutableStateFlow<SourceStatus>(SourceStatus.Idle)
    private var tickerJob: Job? = null
    private var seq = 0L
    private var sessionId: String? = null

    override val sourceValue: String get() = HandFrameContract.SOURCE_MOCK_GLOVE

    override val frames: SharedFlow<HandStateFrame> = framesFlow.asSharedFlow()
    override val status: StateFlow<SourceStatus> = statusFlow.asStateFlow()

    override suspend fun start(sessionId: String) {
        if (tickerJob?.isActive == true) {
            TwinLog.i("mock.start ignored: already running")
            return
        }
        this.sessionId = sessionId
        seq = 0
        statusFlow.value = SourceStatus.Running
        val startMs = System.currentTimeMillis()
        TwinLog.i("mock.start session=$sessionId handedness=$handedness interval=${FRAME_INTERVAL_MS}ms")
        tickerJob = scope.launch {
            while (true) {
                emitFrame((System.currentTimeMillis() - startMs) / 1000f)
                delay(FRAME_INTERVAL_MS)
            }
        }
    }

    override suspend fun stop() {
        TwinLog.i("mock.stop emitted=$seq")
        tickerJob?.cancel()
        tickerJob = null
        statusFlow.value = SourceStatus.Idle
    }

    override fun release() {
        TwinLog.i("mock.release")
        scope.cancel()
        statusFlow.value = SourceStatus.Idle
    }

    private suspend fun emitFrame(timeSec: Float) {
        val angles = patternAngles(timeSec)
        framesFlow.emit(
            HandStateFrame(
                ts = System.currentTimeMillis(),
                seq = seq++,
                sessionId = sessionId,
                source = sourceValue,
                handedness = handedness,
                confidence = MOCK_CONFIDENCE,
                angles15 = angles,
                palmQuat = swayQuat(timeSec),
                wristPos = FloatArray(3),
                landmarks21 = null,
                tension5 = FloatArray(HandStateFrame.FINGER_COUNT) { simulateTension(angles, it) },
                imu = ImuData(
                    acc = floatArrayOf(
                        0.04f * sin(3f * timeSec),
                        9.81f,
                        0.03f * cos(2f * timeSec),
                    ),
                    gyro = floatArrayOf(0.02f * sin(timeSec), 0.01f * cos(timeSec), 0f),
                ),
            )
        )
    }

    companion object {
        const val FRAME_INTERVAL_MS = 33L
        const val CYCLE_HZ = 0.4f
        const val MAX_SIMULATED_TENSION_N = 8f
        private const val MOCK_CONFIDENCE = 0.98f

        /** 整手缓慢“张开 -> 握拳 -> 张开”循环，拇指相位略微超前。 */
        fun patternAngles(timeSec: Float): FloatArray {
            val phase = 0.5f * (1f - cos(2f * PI.toFloat() * CYCLE_HZ * timeSec))
            val thumbPhase = 0.5f * (1f - cos(2f * PI.toFloat() * CYCLE_HZ * timeSec - 0.5f))
            val angles = FloatArray(HandStateFrame.ANGLES_COUNT)
            val ranges = floatArrayOf(40f, 28f, 36f, 76f, 88f, 58f, 78f, 90f, 60f, 74f, 86f, 56f, 70f, 82f, 54f)
            val rests = floatArrayOf(8f, 6f, 6f, 8f, 10f, 5f, 8f, 10f, 5f, 8f, 10f, 5f, 8f, 10f, 5f)
            for (dof in angles.indices) {
                val p = if (dof < 3) thumbPhase else phase
                angles[dof] = (rests[dof] + ranges[dof] * p)
                    .coerceIn(0f, Kinematics15Dof.MAX_FLEXION_DEG[dof])
            }
            return angles
        }

        /** 由屈曲程度线性映射出模拟腱线张力（N），仅用于演示通道结构。 */
        fun simulateTension(angles: FloatArray, finger: Int): Float {
            var sum = 0f
            for (joint in 0 until HandStateFrame.JOINTS_PER_FINGER) {
                val dof = finger * HandStateFrame.JOINTS_PER_FINGER + joint
                sum += angles[dof] / Kinematics15Dof.MAX_FLEXION_DEG[dof]
            }
            return MAX_SIMULATED_TENSION_N * sum / HandStateFrame.JOINTS_PER_FINGER
        }

        /** 手掌朝向的轻微左右摆动（绕展示系 z 轴）。 */
        fun swayQuat(timeSec: Float): FloatArray {
            val halfAngle = 0.06f * sin(timeSec * 1.4f) / 2f
            return floatArrayOf(0f, 0f, sin(halfAngle), cos(halfAngle))
        }
    }
}
