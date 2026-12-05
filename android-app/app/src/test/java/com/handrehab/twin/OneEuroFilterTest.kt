package com.handrehab.twin

import com.handrehab.twin.data.kinematics.HandStateOneEuroFilter
import com.handrehab.twin.data.kinematics.OneEuroFilter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

class OneEuroFilterTest {

    private fun std(values: List<Float>): Float {
        if (values.isEmpty()) return 0f
        val mean = values.sum() / values.size
        return sqrt(values.sumOf { ((it - mean) * (it - mean)).toDouble() } / values.size).toFloat()
    }

    @Test
    fun `default parameters follow the M2 plan`() {
        val filter = OneEuroFilter()
        assertEquals(1.2f, filter.minCutoff, 1e-6f)
        assertEquals(0.015f, filter.beta, 1e-6f)
        assertEquals(1.0f, filter.dCutoff, 1e-6f)
    }

    @Test
    fun `first sample passes through and constant input is preserved exactly`() {
        val filter = OneEuroFilter()
        assertEquals(42.5f, filter.filter(42.5f, 0f), 1e-6f)
        var t = 1f / 30f
        repeat(60) {
            assertEquals(42.5f, filter.filter(42.5f, t), 1e-4f)
            t += 1f / 30f
        }
    }

    @Test
    fun `injected high frequency jitter is reduced by at least 50 percent`() {
        val filter = OneEuroFilter()
        val frames = 450
        val warmUp = 45
        val fps = 30.0
        val noiseAmplitude = 10f
        val clean = ArrayList<Float>(frames)
        val noisy = ArrayList<Float>(frames)
        val filtered = ArrayList<Float>(frames)

        for (i in 0 until frames) {
            val t = i / fps
            val signal = (30.0 * sin(2 * PI * 0.1 * t)).toFloat()
            // 奈奎斯特频率抖动：逐帧正负交替
            val jitter = if (i % 2 == 0) noiseAmplitude else -noiseAmplitude
            val sample = signal + jitter
            clean += signal
            noisy += sample
            filtered += filter.filter(sample, (i / fps).toFloat())
        }

        val window = warmUp until frames
        val noiseStd = std(window.map { noisy[it] - clean[it] })
        val residualStd = std(window.map { filtered[it] - clean[it] })
        val reduction = 1f - residualStd / noiseStd

        assertTrue(
            "jitter std ${noiseStd} -> residual ${residualStd} (reduction ${(reduction * 100).toInt()}%)",
            reduction >= 0.5f,
        )
        // 滤波后的轨迹仍应贴合原始平滑信号，不能以“抹平一切”换取低抖动
        val cleanStd = std(window.map { clean[it] })
        assertTrue("must preserve slow motion", std(window.map { filtered[it] }) > cleanStd * 0.9f)
    }

    @Test
    fun `filter follows fast motion with low lag`() {
        val filter = OneEuroFilter()
        var t = 0f
        val dt = 1f / 30f
        var settledAt = -1
        for (i in 0 until 60) {
            val value = if (i < 10) 0f else 60f
            val out = filter.filter(value, t)
            if (settledAt < 0 && out > 57f) settledAt = i
            t += dt
        }
        // 60° 阶跃应在约 0.3 秒内跟到 95%
        assertTrue("settled frame index $settledAt", settledAt in 10..19)
    }

    @Test
    fun `quaternion filter always outputs a unit quaternion and keeps sign continuity`() {
        val filter = HandStateOneEuroFilter()
        val a = floatArrayOf(0f, 0f, 0.9396926f, 0.3420201f)
        val b = floatArrayOf(0f, 0f, -0.9396926f, -0.3420201f) // 与 a 表示同一朝向的负四元数
        var t = 0f
        val dt = 1f / 30f
        val first = filter.filterQuaternion(a, t)
        t += dt
        val second = filter.filterQuaternion(b, t)
        for (quat in listOf(first, second)) {
            val norm = sqrt(quat[0] * quat[0] + quat[1] * quat[1] + quat[2] * quat[2] + quat[3] * quat[3])
            assertEquals(1.0, norm.toDouble(), 1e-4)
        }
        // 等价四元数不应引发绕远路的插值：输出应保持在 a 附近
        assertTrue(abs(second[3] - first[3]) < 0.01f)
        assertTrue(second[2] > 0.9f)
    }

    @Test
    fun `reset clears history so next sample is taken as is`() {
        val filter = OneEuroFilter()
        filter.filter(10f, 0f)
        filter.filter(10f, 1f / 30f)
        filter.reset()
        assertEquals(80f, filter.filter(80f, 1f), 1e-6f)
    }

    @Test
    fun `filterLandmarks suppresses 63-channel jitter while preserving motion`() {
        val filter = HandStateOneEuroFilter(minCutoff = 1.8f, beta = 0.03f, dCutoff = 1.0f)
        val frames = 180
        val warmUp = 30
        val fps = 30.0
        val cleanX = ArrayList<Float>(frames)
        val noisyX = ArrayList<Float>(frames)
        val outX = ArrayList<Float>(frames)

        for (i in 0 until frames) {
            val t = i / fps
            val sig = (0.04 * sin(2 * PI * 0.25 * t)).toFloat()
            val jitter = if (i % 2 == 0) 0.008f else -0.008f
            val lm = FloatArray(63) { idx -> if (idx == 0) sig + jitter else 0f }
            val filtered = filter.filterLandmarks(lm, t.toFloat())
            cleanX += sig
            noisyX += sig + jitter
            outX += filtered[0]
        }
        val window = warmUp until frames
        val noiseStd = std(window.map { noisyX[it] - cleanX[it] })
        val residualStd = std(window.map { outX[it] - cleanX[it] })
        val reduction = 1f - residualStd / noiseStd
        assertTrue("landmark jitter reduction ${(reduction * 100).toInt()}%", reduction >= 0.5f)
    }
}
