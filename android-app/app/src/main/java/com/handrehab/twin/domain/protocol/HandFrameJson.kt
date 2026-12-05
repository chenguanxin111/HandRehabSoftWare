package com.handrehab.twin.domain.protocol

import kotlin.math.abs
import kotlin.math.roundToLong

/**
 * HandStateFrame 的紧凑 JSON 序列化（30Hz 高频调用，避免反射与额外依赖）。
 * 字段顺序与 `hand_state_frame.schema.json` 的 required 列表一致，浮点按固定精度取整以压缩桥接负载。
 */
object HandFrameJson {
    const val ANGLE_DECIMALS = 2
    const val QUAT_DECIMALS = 4
    const val POSITION_DECIMALS = 4

    private fun Float.fixed(decimals: Int): String {
        if (isNaN() || isInfinite()) return "0"
        val scale = pow10(decimals)
        val scaled = (this * scale).roundToLong()
        if (scaled == 0L) return "0"
        val negative = scaled < 0
        val digits = abs(scaled).toString()
        val text = if (decimals == 0) {
            digits
        } else {
            val padded = digits.padStart(decimals + 1, '0')
            padded.dropLast(decimals) + "." + padded.takeLast(decimals).trimEnd('0')
        }
        return if (negative) "-$text" else text
    }

    private fun pow10(exp: Int): Float {
        var value = 1f
        repeat(exp) { value *= 10f }
        return value
    }

    private fun StringBuilder.appendFloatArray(values: FloatArray, decimals: Int) {
        append('[')
        for (i in values.indices) {
            if (i > 0) append(',')
            append(values[i].fixed(decimals))
        }
        append(']')
    }

    private fun StringBuilder.appendNestedAngles(angles: FloatArray) {
        append('[')
        for (finger in 0 until HandStateFrame.FINGER_COUNT) {
            if (finger > 0) append(',')
            append('[')
            for (joint in 0 until HandStateFrame.JOINTS_PER_FINGER) {
                if (joint > 0) append(',')
                append(angles[finger * HandStateFrame.JOINTS_PER_FINGER + joint].fixed(ANGLE_DECIMALS))
            }
            append(']')
        }
        append(']')
    }

    private fun StringBuilder.appendLandmarks(landmarks: FloatArray) {
        append('[')
        for (point in 0 until HandStateFrame.LANDMARK_COUNT) {
            if (point > 0) append(',')
            append('[')
            for (axis in 0 until 3) {
                if (axis > 0) append(',')
                append(landmarks[point * 3 + axis].fixed(POSITION_DECIMALS))
            }
            append(']')
        }
        append(']')
    }

    private fun StringBuilder.appendString(value: String) {
        append('"').append(value.replace("\\", "\\\\").replace("\"", "\\\"")).append('"')
    }

    /** 序列化为单行 JSON，可直接作为 `window.__HANDREHAB_BRIDGE__.onHandFrame(...)` 的入参。 */
    fun toJson(frame: HandStateFrame): String = buildString(capacity = 768) {
        append("{\"v\":").append(HandFrameContract.PROTOCOL_VERSION)
        append(",\"type\":")
        appendString(HandFrameContract.FRAME_TYPE)
        append(",\"ts\":").append(frame.ts)
        append(",\"seq\":").append(frame.seq)
        append(",\"sessionId\":")
        frame.sessionId?.let { appendString(it) } ?: append("null")
        append(",\"source\":")
        appendString(frame.source)
        append(",\"handedness\":")
        appendString(frame.handedness)
        append(",\"confidence\":")
        append(frame.confidence.fixed(QUAT_DECIMALS))
        append(",\"angles15\":")
        appendNestedAngles(frame.angles15)
        append(",\"palmQuat\":")
        appendFloatArray(frame.palmQuat, QUAT_DECIMALS)
        append(",\"wristPos\":")
        appendFloatArray(frame.wristPos, POSITION_DECIMALS)
        append(",\"landmarks21\":")
        frame.landmarks21?.let { appendLandmarks(it) } ?: append("null")
        append(",\"tension5\":")
        frame.tension5?.let { appendFloatArray(it, ANGLE_DECIMALS) } ?: append("null")
        append(",\"imu\":")
        if (frame.imu != null) {
            append("{\"acc\":")
            appendFloatArray(frame.imu.acc, QUAT_DECIMALS)
            append(",\"gyro\":")
            appendFloatArray(frame.imu.gyro, QUAT_DECIMALS)
            append('}')
        } else {
            append("null")
        }
        append('}')
    }

    fun toJson(state: BridgeConnectionState): String = buildString(capacity = 192) {
        append("{\"mode\":")
        appendString(state.mode)
        append(",\"wsConnected\":").append(state.wsConnected)
        append(",\"cameraFacing\":")
        appendString(state.cameraFacing)
        append(",\"activeSource\":")
        appendString(state.activeSource)
        append(",\"captureActive\":").append(state.captureActive)
        if (state.roomId != null) {
            append(",\"roomId\":")
            appendString(state.roomId)
        }
        append('}')
    }

    fun toJson(tip: CoachTip): String = buildString(capacity = 96) {
        append("{\"level\":")
        appendString(tip.level)
        append(",\"text\":")
        appendString(tip.text)
        append(",\"speak\":").append(tip.speak)
        append('}')
    }
}
