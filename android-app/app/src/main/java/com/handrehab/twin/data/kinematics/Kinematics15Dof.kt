package com.handrehab.twin.data.kinematics

import kotlin.math.acos
import kotlin.math.atan2
import kotlin.math.sqrt

/**
 * MediaPipe 21 点 `worldLandmarks`（米）-> 15-DOF 屈曲角 + `palmQuat` + `wristPos`。
 *
 * 坐标约定（输入为 MediaPipe 相机系 C：x 向右、y 向下、z 远离相机）：
 * - 屈曲角对每组三点 (A, B, C) 取向量 u = B - A、v = C - B 的夹角偏差，0° 表示伸直。
 * - `palmQuat` 输出到展示系 S（x 向右、y 向上、z 朝向观众），即 C 绕 x 轴旋转 180°。
 *   单位四元数表示“模型标准姿态（掌心朝向观众、手指朝上）-> 实际手掌朝向”的旋转。
 */
object Kinematics15Dof {
    /** 每个自由度的三点定义，顺序与 angles15 的 15 个分量一一对应。 */
    private val JOINT_TRIPLES = arrayOf(
        intArrayOf(0, 1, 2), intArrayOf(1, 2, 3), intArrayOf(2, 3, 4),          // 拇指 CMC / MCP / IP
        intArrayOf(0, 5, 6), intArrayOf(5, 6, 7), intArrayOf(6, 7, 8),          // 食指 MCP / PIP / DIP
        intArrayOf(0, 9, 10), intArrayOf(9, 10, 11), intArrayOf(10, 11, 12),    // 中指
        intArrayOf(0, 13, 14), intArrayOf(13, 14, 15), intArrayOf(14, 15, 16),  // 无名指
        intArrayOf(0, 17, 18), intArrayOf(17, 18, 19), intArrayOf(18, 19, 20),  // 小指
    )

    /** 生理极限（度）：拇指 [70, 80, 90]，其余四指 [95, 110, 80]。 */
    val MAX_FLEXION_DEG = floatArrayOf(
        70f, 80f, 90f,
        95f, 110f, 80f, 95f, 110f, 80f, 95f, 110f, 80f, 95f, 110f, 80f,
    )

    const val WRIST = 0
    const val THUMB_TIP = 4
    const val INDEX_MCP = 5
    const val INDEX_TIP = 8
    const val MIDDLE_MCP = 9
    const val MIDDLE_TIP = 12
    const val RING_TIP = 16
    const val PINKY_MCP = 17
    const val PINKY_TIP = 20

    private const val EPSILON = 1e-8f
    private const val RAD_TO_DEG = 180.0 / Math.PI

    /** 三点屈曲角：u = B - A、v = C - B 均指向远端，二者夹角即屈曲角，0° 伸直。 */
    fun flexionAngleDeg(world: FloatArray, a: Int, b: Int, c: Int): Float {
        val ux = world[b * 3] - world[a * 3]
        val uy = world[b * 3 + 1] - world[a * 3 + 1]
        val uz = world[b * 3 + 2] - world[a * 3 + 2]
        val vx = world[c * 3] - world[b * 3]
        val vy = world[c * 3 + 1] - world[b * 3 + 1]
        val vz = world[c * 3 + 2] - world[b * 3 + 2]
        val uLen = sqrt(ux * ux + uy * uy + uz * uz)
        val vLen = sqrt(vx * vx + vy * vy + vz * vz)
        if (uLen < EPSILON || vLen < EPSILON) return 0f
        val cosine = ((ux * vx + uy * vy + uz * vz) / (uLen * vLen)).coerceIn(-1f, 1f)
        return (acos(cosine.toDouble()) * RAD_TO_DEG).toFloat()
    }

    /**
     * 解算 15 个屈曲角并做生理限幅，返回行优先的 15 维数组。
     *
     * 当传入 [isLeftHand] 且手掌关键点构成有效三维平面时：
     * - 四指 MCP 按手掌矢状面 `(eY, eZ)` 投影计算有符号屈曲角，彻底消除五指张开外展时被误算为 25°–35° 屈曲的误差；
     * - 四指 PIP / DIP 使用手掌横向轴 `eX` 判别正反屈曲，轻微过伸归零；
     * - 拇指 CMC 按掌内径向-掌向对掌角解算，伸直外展为 0°、向掌心对掌平滑增至 70°。
     * 当 [isLeftHand] 为 null 或手掌退化共线时，回退至三点向量夹角以兼容合成测试数据。
     */
    fun computeAngles15(world: FloatArray, isLeftHand: Boolean? = null): FloatArray {
        require(world.size >= 63) { "worldLandmarks must contain 21 x 3 values" }
        val angles = FloatArray(15)
        val basis = if (isLeftHand != null) computePalmBasis(world, isLeftHand) else null
        if (basis == null) {
            for (dof in angles.indices) {
                val triple = JOINT_TRIPLES[dof]
                val raw = flexionAngleDeg(world, triple[0], triple[1], triple[2])
                angles[dof] = raw.coerceIn(0f, MAX_FLEXION_DEG[dof])
            }
            return angles
        }

        // Thumb CMC (0): opposition sweep in palm (radial, palmar) plane relative to abducted rest
        val radialSign = if (isLeftHand == true) -1f else 1f
        val t1x = toStage(world, 2, 0) - toStage(world, 1, 0)
        val t1y = toStage(world, 2, 1) - toStage(world, 1, 1)
        val t1z = toStage(world, 2, 2) - toStage(world, 1, 2)
        val t1r = radialSign * (t1x * basis[0] + t1y * basis[1] + t1z * basis[2])
        val t1zPalm = t1x * basis[6] + t1y * basis[7] + t1z * basis[8]
        val thumbCmcDeg = ((atan2(t1zPalm.toDouble(), t1r.toDouble()) - THUMB_REST_AZIMUTH_RAD) * RAD_TO_DEG).toFloat()
        angles[0] = thumbCmcDeg.coerceIn(0f, MAX_FLEXION_DEG[0])
        angles[1] = flexionAngleDeg(world, 1, 2, 3).coerceIn(0f, MAX_FLEXION_DEG[1])
        angles[2] = flexionAngleDeg(world, 2, 3, 4).coerceIn(0f, MAX_FLEXION_DEG[2])

        // Four fingers: signed MCP flexion in palm sagittal plane (eY, eZ) + signed PIP/DIP hinge
        for (finger in 1..4) {
            val mcp = 1 + finger * 4 // 5, 9, 13, 17
            val px = toStage(world, mcp + 1, 0) - toStage(world, mcp, 0)
            val py = toStage(world, mcp + 1, 1) - toStage(world, mcp, 1)
            val pz = toStage(world, mcp + 1, 2) - toStage(world, mcp, 2)
            val distal = px * basis[3] + py * basis[4] + pz * basis[5]
            val palmar = px * basis[6] + py * basis[7] + pz * basis[8]
            val mcpDeg = (atan2(palmar.toDouble(), distal.toDouble()) * RAD_TO_DEG).toFloat()
            angles[finger * 3] = mcpDeg.coerceIn(0f, MAX_FLEXION_DEG[finger * 3])

            angles[finger * 3 + 1] = signedFingerHingeDeg(world, mcp, mcp + 1, mcp + 2, basis)
                .coerceIn(0f, MAX_FLEXION_DEG[finger * 3 + 1])
            angles[finger * 3 + 2] = signedFingerHingeDeg(world, mcp + 1, mcp + 2, mcp + 3, basis)
                .coerceIn(0f, MAX_FLEXION_DEG[finger * 3 + 2])
        }
        return angles
    }

    private fun toStage(world: FloatArray, point: Int, axis: Int): Float {
        val value = world[point * 3 + axis]
        return if (axis == 0) value else -value
    }

    /** 判别四指 PIP/DIP 屈曲方向（与手掌横向轴 eX 同向为掌侧屈曲，反向为背侧过伸归零）。 */
    private fun signedFingerHingeDeg(
        world: FloatArray,
        a: Int,
        b: Int,
        c: Int,
        basis: FloatArray,
    ): Float {
        val ux = toStage(world, b, 0) - toStage(world, a, 0)
        val uy = toStage(world, b, 1) - toStage(world, a, 1)
        val uz = toStage(world, b, 2) - toStage(world, a, 2)
        val vx = toStage(world, c, 0) - toStage(world, b, 0)
        val vy = toStage(world, c, 1) - toStage(world, b, 1)
        val vz = toStage(world, c, 2) - toStage(world, b, 2)
        val uLen = sqrt(ux * ux + uy * uy + uz * uz)
        val vLen = sqrt(vx * vx + vy * vy + vz * vz)
        if (uLen < EPSILON || vLen < EPSILON) return 0f
        // u x v 与 eX 点积 < 0 表示向手背方向过伸
        val cx = uy * vz - uz * vy
        val cy = uz * vx - ux * vz
        val cz = ux * vy - uy * vx
        val signDot = cx * basis[0] + cy * basis[1] + cz * basis[2]
        if (signDot < 0f) return 0f
        val cosine = ((ux * vx + uy * vy + uz * vz) / (uLen * vLen)).coerceIn(-1f, 1f)
        return (acos(cosine.toDouble()) * RAD_TO_DEG).toFloat()
    }

    /** 构建手掌正交基 [eX(0..2), eY(3..5), eZ(6..8)]（展示系 S），退化时返回 null。 */
    private fun computePalmBasis(world: FloatArray, isLeftHand: Boolean): FloatArray? {
        val ux = toStage(world, MIDDLE_MCP, 0) - toStage(world, WRIST, 0)
        val uy = toStage(world, MIDDLE_MCP, 1) - toStage(world, WRIST, 1)
        val uz = toStage(world, MIDDLE_MCP, 2) - toStage(world, WRIST, 2)
        val mirror = if (isLeftHand) 1f else -1f
        val ax = mirror * (toStage(world, PINKY_MCP, 0) - toStage(world, INDEX_MCP, 0))
        val ay = mirror * (toStage(world, PINKY_MCP, 1) - toStage(world, INDEX_MCP, 1))
        val az = mirror * (toStage(world, PINKY_MCP, 2) - toStage(world, INDEX_MCP, 2))

        val uLen = sqrt(ux * ux + uy * uy + uz * uz)
        val aLen = sqrt(ax * ax + ay * ay + az * az)
        if (uLen < EPSILON || aLen < EPSILON) return null

        val e1x = ux / uLen
        val e1y = uy / uLen
        val e1z = uz / uLen
        val dot = ax * e1x + ay * e1y + az * e1z
        var e0x = ax - dot * e1x
        var e0y = ay - dot * e1y
        var e0z = az - dot * e1z
        val e0Len = sqrt(e0x * e0x + e0y * e0y + e0z * e0z)
        if (e0Len < EPSILON) return null
        e0x /= e0Len; e0y /= e0Len; e0z /= e0Len
        val e2x = e0y * e1z - e0z * e1y
        val e2y = e0z * e1x - e0x * e1z
        val e2z = e0x * e1y - e0y * e1x
        return floatArrayOf(e0x, e0y, e0z, e1x, e1y, e1z, e2x, e2y, e2z)
    }

    /**
     * 由腕部 0、食指根 5、小指根 17、中指根 9 构建手掌正交基并转为单位四元数 [x, y, z, w]。
     *
     * 手部局部系与 three.js 左右手模型的静置姿态一一对应：+Y 指向手指、+Z 为掌心法线；
     * +X 右手取桡侧（小指根 -> 食指根，即拇指一侧），左手取尺侧（食指根 -> 小指根）。
     * 因此单位四元数表示“掌心朝向观众、手指朝上”，右手模型拇指在观众右侧、左手在左侧。
     * [isLeftHand] 必须是“所输入画面几何里的手别”（前置画面已镜像，故直接取 MediaPipe 标签）。
     */
    fun computePalmQuat(world: FloatArray, isLeftHand: Boolean): FloatArray {
        require(world.size >= 63) { "worldLandmarks must contain 21 x 3 values" }
        val b = computePalmBasis(world, isLeftHand) ?: return identityQuat()
        return normalizeQuat(quatFromColumns(b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8]))
    }

    private val THUMB_REST_AZIMUTH_RAD = atan2(0.35, 0.55)

    /** 以列向量为基的旋转矩阵 -> 四元数（Shepperd 法，数值稳定）。 */
    private fun quatFromColumns(
        c0x: Float, c0y: Float, c0z: Float,
        c1x: Float, c1y: Float, c1z: Float,
        c2x: Float, c2y: Float, c2z: Float,
    ): FloatArray {
        // m[rc][c]：列 c 为第 c 个基向量在展示系下的坐标
        val m00 = c0x; val m01 = c1x; val m02 = c2x
        val m10 = c0y; val m11 = c1y; val m12 = c2y
        val m20 = c0z; val m21 = c1z; val m22 = c2z
        val trace = m00 + m11 + m22
        return if (trace > 0f) {
            val s = sqrt(trace + 1f) * 2f
            floatArrayOf((m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25f * s)
        } else if (m00 > m11 && m00 > m22) {
            val s = sqrt(1f + m00 - m11 - m22) * 2f
            floatArrayOf(0.25f * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s)
        } else if (m11 > m22) {
            val s = sqrt(1f + m11 - m00 - m22) * 2f
            floatArrayOf((m01 + m10) / s, 0.25f * s, (m12 + m21) / s, (m02 - m20) / s)
        } else {
            val s = sqrt(1f + m22 - m00 - m11) * 2f
            floatArrayOf((m02 + m20) / s, (m12 + m21) / s, 0.25f * s, (m10 - m01) / s)
        }
    }

    fun identityQuat(): FloatArray = floatArrayOf(0f, 0f, 0f, 1f)

    fun normalizeQuat(q: FloatArray): FloatArray {
        val len = sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3])
        if (len < EPSILON) return identityQuat()
        return floatArrayOf(q[0] / len, q[1] / len, q[2] / len, q[3] / len)
    }

    /** 两点在 worldLandmarks 中的欧氏距离（米），用于对指捏合的指尖间距判定。 */
    fun distance(world: FloatArray, p: Int, q: Int): Float {
        val dx = world[p * 3] - world[q * 3]
        val dy = world[p * 3 + 1] - world[q * 3 + 1]
        val dz = world[p * 3 + 2] - world[q * 3 + 2]
        return sqrt(dx * dx + dy * dy + dz * dz)
    }

    /**
     * 手在画面中的绝对位置跟踪：手移到哪里，孪生就跟到哪里。
     */
    class PalmPositionTracker {
        private var refPalmWidth = 0f
        private var hasReference = false

        fun reset() {
            hasReference = false
        }

        /**
         * 输入 `normalizedXy` 为 MediaPipe normalizedLandmarks 的 21x2 展开（[0,1]，y 向下）。
         * 输出 `[x, y, z]`：x 由画面左缘 -1 到右缘 +1，y 由画面下缘 -1 到上缘 +1，
         * z 以掌宽相对首帧的比例作为远近提示（越近越大）。手在画面里的绝对位置，孪生原样跟随。
         */
        fun update(normalizedXy: FloatArray): FloatArray {
            val palmWidth = palmWidth(normalizedXy)
            if (!hasReference && palmWidth > EPSILON) {
                refPalmWidth = palmWidth
                hasReference = true
            }
            var cx = 0f
            var cy = 0f
            for (point in PALM_CENTER_POINTS) {
                cx += normalizedXy[point * 2]
                cy += normalizedXy[point * 2 + 1]
            }
            cx /= PALM_CENTER_POINTS.size
            cy /= PALM_CENTER_POINTS.size
            val scale = if (refPalmWidth > EPSILON) refPalmWidth else 1f
            val dz = if (palmWidth > EPSILON) palmWidth / scale - 1f else 0f
            return floatArrayOf(
                ((cx - 0.5f) * 2f).coerceIn(-1f, 1f),
                ((0.5f - cy) * 2f).coerceIn(-1f, 1f),
                dz.coerceIn(-1f, 1f),
            )
        }

        private fun palmWidth(normalizedXy: FloatArray): Float {
            val dx = normalizedXy[INDEX_MCP * 2] - normalizedXy[PINKY_MCP * 2]
            val dy = normalizedXy[INDEX_MCP * 2 + 1] - normalizedXy[PINKY_MCP * 2 + 1]
            return sqrt(dx * dx + dy * dy)
        }

        /** 掌心取腕与食指/中指/小指掌指关节的中心，比单用腕点更贴近“手在画面里的位置”。 */
        private companion object {
            val PALM_CENTER_POINTS = intArrayOf(WRIST, INDEX_MCP, MIDDLE_MCP, PINKY_MCP)
        }
    }
}
