package com.handrehab.twin.domain.protocol

/**
 * 与 `protocol/schema/hand_state_frame.schema.json` 完全一致的 15-DOF 手部状态帧。
 *
 * 关键约束：
 * - `angles15` 为 5x3 屈曲角（度，0° 伸直，正值掌侧屈曲），按 [拇指, 食指, 中指, 无名指, 小指] 排列。
 * - 纯视觉源（vision_rear / vision_front）下 `tension5` 与 `imu` 强制为 null，构造时即校验，杜绝伪造传感器数值。
 * - 仅 `mock_glove` / `ble_glove` / `fusion` 允许携带张力与 IMU。
 */
object HandFrameContract {
    const val PROTOCOL_VERSION = 1
    const val FRAME_TYPE = "hand_frame"

    const val SOURCE_VISION_REAR = "vision_rear"
    const val SOURCE_VISION_FRONT = "vision_front"
    const val SOURCE_BLE_GLOVE = "ble_glove"
    const val SOURCE_FUSION = "fusion"
    const val SOURCE_MOCK_GLOVE = "mock_glove"

    const val HAND_LEFT = "left"
    const val HAND_RIGHT = "right"
    const val HAND_UNKNOWN = "unknown"

    fun isVisionSource(source: String): Boolean =
        source == SOURCE_VISION_REAR || source == SOURCE_VISION_FRONT
}

/** 手腕 IMU 读数（仅实体/仿真手套携带）。 */
class ImuData(
    val acc: FloatArray,
    val gyro: FloatArray,
)

/**
 * 30Hz 实时手部状态帧。数组按行优先展开：`angles15[finger * 3 + joint]`、
 * `landmarks21[point * 3 + axis]`（米，MediaPipe worldLandmarks 坐标系）。
 */
class HandStateFrame(
    val ts: Long,
    val seq: Long,
    val sessionId: String?,
    val source: String,
    val handedness: String,
    val confidence: Float,
    val angles15: FloatArray,
    val palmQuat: FloatArray,
    val wristPos: FloatArray,
    val landmarks21: FloatArray? = null,
    val tension5: FloatArray? = null,
    val imu: ImuData? = null,
) {
    init {
        require(angles15.size == ANGLES_COUNT) { "angles15 must contain 15 values" }
        require(palmQuat.size == 4) { "palmQuat must contain 4 values" }
        require(wristPos.size == 3) { "wristPos must contain 3 values" }
        require(landmarks21 == null || landmarks21.size == LANDMARK_COMPONENTS) {
            "landmarks21 must be null or 21x3"
        }
        require(tension5 == null || tension5.size == 5) { "tension5 must be null or 5 values" }
        if (HandFrameContract.isVisionSource(source)) {
            require(tension5 == null) { "vision source must not fabricate tension5" }
            require(imu == null) { "vision source must not fabricate imu" }
        }
        require(confidence in 0f..1f) { "confidence must be within [0, 1]" }
    }

    /** 单指三关节角度。 */
    fun fingerAngles(finger: Int): FloatArray =
        angles15.copyOfRange(finger * JOINTS_PER_FINGER, (finger + 1) * JOINTS_PER_FINGER)

    companion object {
        const val FINGER_COUNT = 5
        const val JOINTS_PER_FINGER = 3
        const val ANGLES_COUNT = FINGER_COUNT * JOINTS_PER_FINGER
        const val LANDMARK_COUNT = 21
        const val LANDMARK_COMPONENTS = LANDMARK_COUNT * 3

        /** 未检测到手时下发的空帧：confidence 为 0，角度归零让数字孪生自然回正。 */
        fun noHand(
            ts: Long,
            seq: Long,
            source: String,
            sessionId: String?,
        ) = HandStateFrame(
            ts = ts,
            seq = seq,
            sessionId = sessionId,
            source = source,
            handedness = HandFrameContract.HAND_UNKNOWN,
            confidence = 0f,
            angles15 = FloatArray(ANGLES_COUNT),
            palmQuat = floatArrayOf(0f, 0f, 0f, 1f),
            wristPos = FloatArray(3),
        )
    }
}

/** 桥接层连接状态（01-architecture-and-protocol.md §5.1 `onConnectionState`）。 */
data class BridgeConnectionState(
    val mode: String,
    val wsConnected: Boolean,
    val cameraFacing: String,
    val activeSource: String,
    val captureActive: Boolean,
    val roomId: String? = null,
)

/** 桥接层实时提示（§5.1 `onCoachTip`），可来自原生或远端。 */
data class CoachTip(
    val level: String,
    val text: String,
    val speak: Boolean = false,
)
