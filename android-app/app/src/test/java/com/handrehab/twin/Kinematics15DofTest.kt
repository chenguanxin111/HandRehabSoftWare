package com.handrehab.twin

import com.handrehab.twin.data.kinematics.Kinematics15Dof
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

class Kinematics15DofTest {

    /**
     * 以给定 15 个关节屈曲角构造合成 worldLandmarks（相机系，单位米，手指朝上、掌心朝镜头）。
     * 掌骨与近节指骨共线，因此三点夹角偏差恰好等于设定的关节屈曲角。
     */
    private fun buildHand(jointFlexDeg: FloatArray): FloatArray {
        require(jointFlexDeg.size == 15)
        val world = FloatArray(63)
        val segment = 0.03f
        val metacarpal = 0.09f

        fun put(point: Int, x: Float, y: Float, z: Float) {
            world[point * 3] = x
            world[point * 3 + 1] = y
            world[point * 3 + 2] = z
        }

        fun direction(flexDeg: Float): FloatArray {
            val rad = Math.toRadians(flexDeg.toDouble())
            return floatArrayOf(0f, (-cos(rad)).toFloat(), (-sin(rad)).toFloat())
        }

        fun chain(startPoint: Int, startX: Float, startY: Float, startZ: Float, flex: List<Float>, outPoints: IntArray) {
            var x = startX
            var y = startY
            var z = startZ
            var cumulative = 0f
            flex.forEachIndexed { index, jointFlex ->
                cumulative += jointFlex
                val dir = direction(cumulative)
                x += dir[0] * segment
                y += dir[1] * segment
                z += dir[2] * segment
                put(outPoints[index], x, y, z)
            }
        }

        put(0, 0f, 0f, 0f)
        val thumbFlex = jointFlexDeg.slice(0..2)
        chain(0, 0f, 0f, 0f, listOf(0f) + thumbFlex, intArrayOf(1, 2, 3, 4))

        val mcpPoints = intArrayOf(5, 9, 13, 17)
        for (finger in 1..4) {
            val mcp = mcpPoints[finger - 1]
            val metacarpalDir = direction(0f)
            val mcpX = metacarpalDir[0] * metacarpal
            val mcpY = metacarpalDir[1] * metacarpal
            val mcpZ = metacarpalDir[2] * metacarpal
            put(mcp, mcpX, mcpY, mcpZ)
            val flex = (0 until 3).map { jointFlexDeg[finger * 3 + it] }
            val outPoints = intArrayOf(1, 2, 3).map { mcp + it }.toIntArray()
            chain(mcp, mcpX, mcpY, mcpZ, flex, outPoints)
        }
        return world
    }

    @Test
    fun `straight hand yields zero flexion on all 15 joints`() {
        val angles = Kinematics15Dof.computeAngles15(buildHand(FloatArray(15)))
        angles.forEachIndexed { index, value ->
            assertEquals("joint $index", 0.0, abs(value.toDouble()), 1.0)
        }
    }

    @Test
    fun `half flexed hand solves 15 angles within 1 degree`() {
        val expected = floatArrayOf(
            30f, 40f, 45f,      // 拇指 CMC / MCP / IP
            40f, 55f, 30f,      // 食指
            45f, 60f, 35f,      // 中指
            38f, 52f, 28f,      // 无名指
            35f, 50f, 25f,      // 小指
        )
        val angles = Kinematics15Dof.computeAngles15(buildHand(expected))
        angles.forEachIndexed { index, value ->
            assertEquals("joint $index", expected[index].toDouble(), value.toDouble(), 1.0)
            assertTrue("joint $index within physiological limit", value <= Kinematics15Dof.MAX_FLEXION_DEG[index])
        }
    }

    @Test
    fun `hyper extension and over-limit flexion are clamped to physiological range`() {
        val overLimit = FloatArray(15) { 150f }
        val angles = Kinematics15Dof.computeAngles15(buildHand(overLimit))
        for (index in angles.indices) {
            assertEquals("joint $index clamp", Kinematics15Dof.MAX_FLEXION_DEG[index], angles[index], 1e-4f)
            assertTrue(angles[index] >= 0f)
        }
    }

    @Test
    fun `palm quaternion is identity for palm facing camera fingers up and unit length`() {
        fun palmHand(indexX: Float, pinkyX: Float): FloatArray {
            val world = FloatArray(63)
            fun put(point: Int, x: Float, y: Float) {
                world[point * 3] = x
                world[point * 3 + 1] = y
            }
            put(0, 0f, 0.05f)
            put(9, 0f, -0.03f)
            put(5, indexX, 0f)
            put(17, pinkyX, 0f)
            return world
        }

        // 掌心朝镜头、手指朝上：未镜像画面里右手拇指在画面右侧、左手拇指在画面左侧。
        // 单位四元数对应模型的静置展示姿态（掌心朝观众、手指朝上）。
        val rightQuat = Kinematics15Dof.computePalmQuat(palmHand(indexX = 0.02f, pinkyX = -0.02f), isLeftHand = false)
        val leftQuat = Kinematics15Dof.computePalmQuat(palmHand(indexX = -0.02f, pinkyX = 0.02f), isLeftHand = true)
        for (quat in listOf(rightQuat, leftQuat)) {
            assertEquals(0f, quat[0], 1e-5f)
            assertEquals(0f, quat[1], 1e-5f)
            assertEquals(0f, quat[2], 1e-5f)
            assertEquals(1f, quat[3], 1e-5f)
        }
    }

    @Test
    fun `palm quaternion has unit norm for arbitrary poses`() {
        val poses = listOf(
            floatArrayOf(-0.02f, 0.02f, 0f, 0f, -0.03f, 0.01f, 0f),
            floatArrayOf(0.02f, -0.02f, 0f, 0f, -0.03f, 0.01f, 0f),
            floatArrayOf(0.01f, 0.03f, -0.02f, 0.02f, -0.01f, 0.03f, 0.02f),
        )
        for (pose in poses) {
            val world = FloatArray(63)
            world[0] = pose[0]; world[1] = pose[1]; world[2] = pose[2]
            world[9 * 3] = pose[3]; world[9 * 3 + 1] = pose[4]; world[9 * 3 + 2] = pose[5]
            world[5 * 3] = -0.02f; world[5 * 3 + 1] = 0f; world[5 * 3 + 2] = 0.02f
            world[17 * 3] = 0.02f; world[17 * 3 + 1] = 0.01f; world[17 * 3 + 2] = -0.01f
            val quat = Kinematics15Dof.computePalmQuat(world, isLeftHand = false)
            val norm = sqrt(quat[0] * quat[0] + quat[1] * quat[1] + quat[2] * quat[2] + quat[3] * quat[3])
            assertEquals("palmQuat norm", 1.0, norm.toDouble(), 1e-4)
        }
    }

    @Test
    fun `palm quaternion tracks a 90 degree clockwise roll in the camera plane`() {
        val world = FloatArray(63)
        fun put(point: Int, x: Float, y: Float) {
            world[point * 3] = x
            world[point * 3 + 1] = y
        }
        // 右手指向画面右侧、掌心朝镜头：整只手顺时针转了 90°，拇指一侧（食指根）转到下方
        put(0, -0.05f, 0f)
        put(9, 0.03f, 0f)
        put(5, 0f, 0.02f)
        put(17, 0f, -0.02f)
        val quat = Kinematics15Dof.computePalmQuat(world, isLeftHand = false)
        assertEquals(0f, quat[0], 1e-4f)
        assertEquals(0f, quat[1], 1e-4f)
        assertEquals(-sin(PI / 4).toFloat(), quat[2], 1e-4f)
        assertEquals(cos(PI / 4).toFloat(), quat[3], 1e-4f)
    }

    @Test
    fun `splayed flat open hand with palm basis yields near zero finger flexion`() {
        // Real anatomical 3D right hand (camera coords: +X right, +Y down, +Z away):
        // palm facing camera, fingers pointing up (-Y) AND splayed sideways (+-20° in X)!
        val world = FloatArray(63)
        fun put(p: Int, x: Float, y: Float, z: Float) {
            world[p * 3] = x; world[p * 3 + 1] = y; world[p * 3 + 2] = z
        }
        put(0, 0f, 0.08f, 0f)
        // Abducted open thumb
        put(1, 0.025f, 0.045f, -0.01f)
        put(2, 0.047f, 0.015f, -0.024f)
        put(3, 0.068f, -0.012f, -0.036f)
        put(4, 0.086f, -0.035f, -0.046f)
        // Four splayed flat fingers (z = 0, so zero palmar flexion despite 20° lateral splay)
        val mcpX = floatArrayOf(0.032f, 0.0f, -0.028f, -0.052f)
        val splayX = floatArrayOf(0.35f, 0.05f, -0.15f, -0.35f)
        for (f in 0..3) {
            val base = 5 + f * 4
            val mx = mcpX[f]
            put(base, mx, 0f, 0f)
            val dx = splayX[f]
            val dy = -sqrt(1f - dx * dx)
            put(base + 1, mx + dx * 0.04f, dy * 0.04f, 0f)
            put(base + 2, mx + dx * 0.065f, dy * 0.065f, 0f)
            put(base + 3, mx + dx * 0.085f, dy * 0.085f, 0f)
        }

        val angles = Kinematics15Dof.computeAngles15(world, isLeftHand = false)
        for (dof in 3 until 15) {
            assertEquals("splayed flat joint $dof should be 0 deg", 0.0, angles[dof].toDouble(), 1.5)
        }
        assertTrue("open thumb CMC should be near 0 deg, got ${angles[0]}", angles[0] < 5f)
    }

    @Test
    fun `real 3D palm basis solves finger flexion accurately and clamps dorsal hyperextension`() {
        val world = FloatArray(63)
        fun put(p: Int, x: Float, y: Float, z: Float) {
            world[p * 3] = x; world[p * 3 + 1] = y; world[p * 3 + 2] = z
        }
        put(0, 0f, 0.08f, 0f)
        put(5, 0.03f, 0f, 0f)
        put(9, 0f, 0f, 0f)
        put(13, -0.025f, 0f, 0f)
        put(17, -0.05f, 0f, 0f)
        // Index: MCP flexed 60° palmarly (-Z in camera coords), PIP flexed 80°, DIP 40°
        val rad60 = Math.toRadians(60.0)
        val rad140 = Math.toRadians(140.0)
        val rad180 = Math.toRadians(180.0)
        put(6, 0.03f, (-cos(rad60) * 0.04).toFloat(), (-sin(rad60) * 0.04).toFloat())
        put(7, 0.03f, world[6 * 3 + 1] + (-cos(rad140) * 0.025).toFloat(), world[6 * 3 + 2] + (-sin(rad140) * 0.025).toFloat())
        put(8, 0.03f, world[7 * 3 + 1] + (-cos(rad180) * 0.02).toFloat(), world[7 * 3 + 2] + (-sin(rad180) * 0.02).toFloat())

        // Middle: dorsally hyperextended -15° (+Z in camera coords) -> must clamp to 0°
        val radHyp = Math.toRadians(15.0)
        put(10, 0f, (-cos(radHyp) * 0.04).toFloat(), (sin(radHyp) * 0.04).toFloat())
        put(11, 0f, world[10 * 3 + 1] + (-cos(radHyp * 2) * 0.025).toFloat(), world[10 * 3 + 2] + (sin(radHyp * 2) * 0.025).toFloat())
        put(12, 0f, world[11 * 3 + 1] + (-cos(radHyp * 2) * 0.02).toFloat(), world[11 * 3 + 2] + (sin(radHyp * 2) * 0.02).toFloat())

        val angles = Kinematics15Dof.computeAngles15(world, isLeftHand = false)
        assertEquals("index MCP", 60.0, angles[3].toDouble(), 1.0)
        assertEquals("index PIP", 80.0, angles[4].toDouble(), 1.0)
        assertEquals("index DIP", 40.0, angles[5].toDouble(), 1.0)
        assertEquals("middle hyperextended MCP", 0.0, angles[6].toDouble(), 0.5)
        assertEquals("middle hyperextended PIP", 0.0, angles[7].toDouble(), 0.5)
    }

    @Test
    fun `palm position tracker maps normalized center to unit range and tracks depth scale`() {
        val tracker = Kinematics15Dof.PalmPositionTracker()
        val centered = FloatArray(42)
        fun setPt(p: Int, x: Float, y: Float) {
            centered[p * 2] = x; centered[p * 2 + 1] = y
        }
        // Centered palm at (0.5, 0.5) with palm width = 0.2
        setPt(0, 0.5f, 0.6f)
        setPt(5, 0.4f, 0.4f)
        setPt(9, 0.5f, 0.4f)
        setPt(17, 0.6f, 0.6f)
        val first = tracker.update(centered)
        assertEquals(0f, first[0], 1e-4f)
        assertEquals(0f, first[1], 1e-4f)
        assertEquals(0f, first[2], 1e-4f)

        // Move hand right (+0.25 -> x = +0.5) and up (-0.25 -> y = +0.5), 25% closer (width 0.2 -> 0.25)
        val moved = FloatArray(42)
        fun setMoved(p: Int, x: Float, y: Float) {
            moved[p * 2] = x; moved[p * 2 + 1] = y
        }
        setMoved(0, 0.75f, 0.35f)
        setMoved(5, 0.625f, 0.15f)
        setMoved(9, 0.75f, 0.15f)
        setMoved(17, 0.875f, 0.35f)
        val second = tracker.update(moved)
        assertEquals(0.5f, second[0], 1e-3f)
        assertEquals(0.5f, second[1], 1e-3f)
        assertTrue("closer palm should yield positive z", second[2] > 0.1f)
    }
}
