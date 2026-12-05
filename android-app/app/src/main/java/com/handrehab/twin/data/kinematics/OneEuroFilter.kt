package com.handrehab.twin.data.kinematics

import kotlin.math.abs
import kotlin.math.PI
import kotlin.math.sqrt

/**
 * One Euro Filter：低延迟自适应低通滤波器。
 * - 静止时截止频率低（minCutoff），强力抑制抖动；
 * - 快速运动时按速度线性抬高截止频率（beta），避免拖影延迟。
 * 默认参数与 M2 计划一致：minCutoff = 1.2, beta = 0.015, dCutoff = 1.0。
 */
class OneEuroFilter(
    var minCutoff: Float = DEFAULT_MIN_CUTOFF,
    var beta: Float = DEFAULT_BETA,
    var dCutoff: Float = DEFAULT_D_CUTOFF,
) {
    private var initialized = false
    private var xPrev = 0f
    private var dxPrev = 0f
    private var tPrev = 0f

    val isInitialized: Boolean get() = initialized

    fun reset() {
        initialized = false
        xPrev = 0f
        dxPrev = 0f
        tPrev = 0f
    }

    /** @param timestampSec 单调递增的时间戳（秒）。 */
    fun filter(value: Float, timestampSec: Float): Float {
        if (!initialized) {
            initialized = true
            xPrev = value
            dxPrev = 0f
            tPrev = timestampSec
            return value
        }
        val dt = (timestampSec - tPrev).coerceAtLeast(MIN_DT)
        tPrev = timestampSec
        val dx = (value - xPrev) / dt
        val adx = dxPrev + alpha(dCutoff, dt) * (dx - dxPrev)
        dxPrev = adx
        val cutoff = minCutoff + beta * abs(adx)
        val estimate = xPrev + alpha(cutoff, dt) * (value - xPrev)
        xPrev = estimate
        return estimate
    }

    private fun alpha(cutoff: Float, dt: Float): Float {
        val tau = 1f / (2f * PI.toFloat() * cutoff)
        return 1f / (1f + tau / dt)
    }

    companion object {
        const val DEFAULT_MIN_CUTOFF = 1.2f
        const val DEFAULT_BETA = 0.015f
        const val DEFAULT_D_CUTOFF = 1.0f
        private const val MIN_DT = 1e-4f
    }
}

/**
 * 多通道 One Euro 滤波组：一次性处理 15 维角度、4 维四元数分量与 3 维腕部偏移。
 * 四元数分量滤波前做符号对齐，滤波后重新归一化，保证始终输出单位四元数。
 */
class OneEuroFilterBank(
    private val channelCount: Int,
    minCutoff: Float = OneEuroFilter.DEFAULT_MIN_CUTOFF,
    beta: Float = OneEuroFilter.DEFAULT_BETA,
    dCutoff: Float = OneEuroFilter.DEFAULT_D_CUTOFF,
) {
    private val filters = Array(channelCount) { OneEuroFilter(minCutoff, beta, dCutoff) }

    fun reset() = filters.forEach { it.reset() }

    /** 原地滤波 [input] 并返回同一数组。 */
    fun filterInPlace(input: FloatArray, timestampSec: Float): FloatArray {
        require(input.size == channelCount) { "channel count mismatch" }
        for (i in input.indices) input[i] = filters[i].filter(input[i], timestampSec)
        return input
    }

    /** 滤波一组数组（角度 15 / 四元数 4 / 腕部 3），返回新数组。 */
    fun filter(values: FloatArray, timestampSec: Float): FloatArray =
        filterInPlace(values.copyOf(), timestampSec)
}

/** 15 维角度 + 4 维四元数 + 3 维手部位置 + 21x3 关键点的专用滤波器组。 */
class HandStateOneEuroFilter(
    minCutoff: Float = OneEuroFilter.DEFAULT_MIN_CUTOFF,
    beta: Float = OneEuroFilter.DEFAULT_BETA,
    dCutoff: Float = OneEuroFilter.DEFAULT_D_CUTOFF,
) {
    private val angles = OneEuroFilterBank(15, minCutoff, beta, dCutoff)

    // 四元数分量与手部位置是 0~1 量级，速度数值远小于以“度”计的角度，
    // beta 必须按量纲放大，否则截止频率几乎不随运动抬高：静止抖动滤不掉、快速转动又跟不上。
    private val unitBeta = beta * UNIT_BETA_SCALE
    private val quat = OneEuroFilterBank(4, minCutoff, unitBeta, dCutoff)
    private val wrist = OneEuroFilterBank(3, minCutoff, unitBeta, dCutoff)

    // 世界坐标关键点以米计，beta 同样按量纲换算
    private val landmarks = OneEuroFilterBank(
        LANDMARK_COMPONENTS,
        minCutoff,
        beta * LANDMARK_BETA_SCALE,
        dCutoff,
    )
    private var hasPrevQuat = false
    private var prevQuat = FloatArray(4) { 0f }.also { it[3] = 1f }

    fun reset() {
        angles.reset()
        quat.reset()
        wrist.reset()
        landmarks.reset()
        hasPrevQuat = false
    }

    fun filterAngles(input: FloatArray, timestampSec: Float): FloatArray =
        angles.filter(input, timestampSec)

    /** 平滑 21 个关键点的世界坐标（行优先 63 维，米），返回新数组。 */
    fun filterLandmarks(input: FloatArray, timestampSec: Float): FloatArray {
        require(input.size == LANDMARK_COMPONENTS) { "landmarks must contain 21 x 3 values" }
        return landmarks.filter(input, timestampSec)
    }

    fun filterQuaternion(input: FloatArray, timestampSec: Float): FloatArray {
        // 符号对齐：q 与 -q 表示同一朝向，取与上次输出同号的一侧避免插值绕远路
        var sign = 1f
        if (hasPrevQuat && dot(input, prevQuat) < 0f) sign = -1f
        val aligned = FloatArray(4) { i -> input[i] * sign }
        val filtered = quat.filter(aligned, timestampSec)
        val len = sqrt(filtered[0] * filtered[0] + filtered[1] * filtered[1] +
            filtered[2] * filtered[2] + filtered[3] * filtered[3])
        if (len > 1e-6f) {
            for (i in filtered.indices) filtered[i] /= len
        } else {
            filtered[0] = 0f; filtered[1] = 0f; filtered[2] = 0f; filtered[3] = 1f
        }
        System.arraycopy(filtered, 0, prevQuat, 0, 4)
        hasPrevQuat = true
        return filtered
    }

    fun filterWristPos(input: FloatArray, timestampSec: Float): FloatArray =
        wrist.filter(input, timestampSec)

    private fun dot(a: FloatArray, b: FloatArray): Float =
        a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]

    private companion object {
        /** 1 rad/s ≈ 57.3°/s：把以“度”计的 beta 换算到 0~1 量纲的通道。 */
        const val UNIT_BETA_SCALE = 60f

        /** 以“度”计的 beta 换算到以米/秒计的关键点坐标：手指快速屈伸约 0.5 m/s 时截止频率抬高约 4Hz。 */
        const val LANDMARK_BETA_SCALE = 530f
        const val LANDMARK_COMPONENTS = 63
    }
}
