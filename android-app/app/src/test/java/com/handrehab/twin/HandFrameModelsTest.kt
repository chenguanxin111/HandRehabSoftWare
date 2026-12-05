package com.handrehab.twin

import com.handrehab.twin.data.kinematics.Kinematics15Dof
import com.handrehab.twin.data.source.BleGloveHandSource
import com.handrehab.twin.data.source.MockGloveHandSource
import com.handrehab.twin.data.source.SessionIdGenerator
import com.handrehab.twin.data.source.SourceStatus
import com.handrehab.twin.data.source.VisionHandSource
import com.handrehab.twin.domain.protocol.BridgeConnectionState
import com.handrehab.twin.domain.protocol.CoachTip
import com.handrehab.twin.domain.protocol.HandFrameContract
import com.handrehab.twin.domain.protocol.HandFrameJson
import com.handrehab.twin.domain.protocol.HandStateFrame
import com.handrehab.twin.domain.protocol.ImuData
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

class HandFrameModelsTest {

    private val sampleAngles = FloatArray(15) { index -> (index * 5 + 4).toFloat() }
    private val sampleQuat = floatArrayOf(0.02f, -0.11f, 0.04f, 0.99f)

    private fun visionFrame(source: String = HandFrameContract.SOURCE_VISION_REAR) = HandStateFrame(
        ts = 1_733_315_200_123L,
        seq = 1024L,
        sessionId = "sess_20261204_001",
        source = source,
        handedness = HandFrameContract.HAND_RIGHT,
        confidence = 0.94f,
        angles15 = sampleAngles,
        palmQuat = sampleQuat,
        wristPos = floatArrayOf(0f, 0f, 0f),
    )

    private fun gloveFrame(source: String) = HandStateFrame(
        ts = 1_733_315_200_123L,
        seq = 1L,
        sessionId = "sess_20261204_001",
        source = source,
        handedness = HandFrameContract.HAND_RIGHT,
        confidence = 0.98f,
        angles15 = sampleAngles,
        palmQuat = sampleQuat,
        wristPos = floatArrayOf(0.1f, -0.2f, 0.05f),
        landmarks21 = null,
        tension5 = floatArrayOf(1.2f, 2.4f, 3.6f, 4.8f, 6f),
        imu = ImuData(acc = floatArrayOf(0f, 9.81f, 0f), gyro = floatArrayOf(0f, 0f, 0f)),
    )

    private fun loadSchema(): JSONObject {
        var dir: File? = File(System.getProperty("user.dir")).absoluteFile
        val relative = "protocol/schema/hand_state_frame.schema.json"
        while (dir != null) {
            val candidate = File(dir, relative)
            if (candidate.isFile) return JSONObject(candidate.readText())
            dir = dir.parentFile
        }
        fail("hand_state_frame.schema.json not found from ${System.getProperty("user.dir")}")
        throw IllegalStateException()
    }

    @Test
    fun `pure vision frame keeps tension5 and imu null`() {
        val frame = visionFrame()
        assertNull(frame.tension5)
        assertNull(frame.imu)
        assertNull(frame.landmarks21)
        val front = visionFrame(HandFrameContract.SOURCE_VISION_FRONT)
        assertNull(front.tension5)
        assertNull(front.imu)
    }

    @Test
    fun `vision frame refuses fabricated sensor values`() {
        try {
            HandStateFrame(
                ts = 1L, seq = 1L, sessionId = null,
                source = HandFrameContract.SOURCE_VISION_REAR,
                handedness = HandFrameContract.HAND_RIGHT,
                confidence = 0.9f,
                angles15 = sampleAngles, palmQuat = sampleQuat, wristPos = FloatArray(3),
                tension5 = floatArrayOf(1f, 1f, 1f, 1f, 1f),
            )
            fail("expected IllegalArgumentException for fabricated tension5")
        } catch (e: IllegalArgumentException) {
            assertTrue(e.message!!.contains("tension5"))
        }
        try {
            HandStateFrame(
                ts = 1L, seq = 1L, sessionId = null,
                source = HandFrameContract.SOURCE_VISION_FRONT,
                handedness = HandFrameContract.HAND_RIGHT,
                confidence = 0.9f,
                angles15 = sampleAngles, palmQuat = sampleQuat, wristPos = FloatArray(3),
                imu = ImuData(floatArrayOf(0f, 9.8f, 0f), FloatArray(3)),
            )
            fail("expected IllegalArgumentException for fabricated imu")
        } catch (e: IllegalArgumentException) {
            assertTrue(e.message!!.contains("imu"))
        }
    }

    @Test
    fun `serialized frames validate against hand_state_frame schema for every source`() {
        val schema = loadSchema()
        val frames = listOf(
            visionFrame(),
            visionFrame(HandFrameContract.SOURCE_VISION_FRONT),
            gloveFrame(HandFrameContract.SOURCE_MOCK_GLOVE),
            gloveFrame(HandFrameContract.SOURCE_BLE_GLOVE),
            gloveFrame(HandFrameContract.SOURCE_FUSION),
            HandStateFrame.noHand(ts = 5L, seq = 6L, source = HandFrameContract.SOURCE_VISION_REAR, sessionId = null),
        )
        for (frame in frames) {
            val json = JSONObject(HandFrameJson.toJson(frame))
            val errors = SchemaChecker.validate(schema, json)
            assertTrue("schema violations for ${frame.source}: $errors", errors.isEmpty())
        }
    }

    @Test
    fun `serialized keys match schema required list exactly and in order`() {
        val required = loadSchema().getJSONArray("required")
        val json = HandFrameJson.toJson(visionFrame())
        val parsed = JSONObject(json)
        assertEquals(required.length(), parsed.length())

        var lastPosition = -1
        for (i in 0 until required.length()) {
            val key = required.getString(i)
            val marker = "\"$key\":"
            val position = json.indexOf(marker)
            assertTrue("missing key $key", position > lastPosition)
            lastPosition = position
        }
    }

    @Test
    fun `vision frame with landmarks serializes a 21x3 payload`() {
        val frame = HandStateFrame(
            ts = 1L, seq = 1L, sessionId = null,
            source = HandFrameContract.SOURCE_VISION_REAR,
            handedness = HandFrameContract.HAND_RIGHT,
            confidence = 0.9f,
            angles15 = sampleAngles, palmQuat = sampleQuat, wristPos = FloatArray(3),
            landmarks21 = FloatArray(HandStateFrame.LANDMARK_COMPONENTS) { it * 0.001f },
        )
        val json = JSONObject(HandFrameJson.toJson(frame))
        val landmarks = json.getJSONArray("landmarks21")
        assertEquals(21, landmarks.length())
        assertEquals(3, landmarks.getJSONArray(20).length())
        assertTrue(SchemaChecker.validate(loadSchema(), json).isEmpty())
    }

    @Test
    fun `numbers are rounded for a compact bridge payload`() {
        val json = HandFrameJson.toJson(visionFrame())
        assertTrue(json.contains("\"confidence\":0.94"))
        assertTrue(json.contains("\"palmQuat\":[0.02,-0.11,0.04,0.99]"))
        assertTrue(!json.contains("NaN") && !json.contains("Infinity"))
        // 每帧负载保持在 KB 以内，满足 30Hz 桥接注入的轻量要求
        assertTrue("payload ${json.length} chars", json.length < 1500)
    }

    @Test
    fun `no-hand frame reports zero confidence and unknown handedness`() {
        val frame = HandStateFrame.noHand(ts = 5L, seq = 6L, source = HandFrameContract.SOURCE_VISION_REAR, sessionId = null)
        assertEquals(0f, frame.confidence, 0f)
        assertEquals(HandFrameContract.HAND_UNKNOWN, frame.handedness)
        assertEquals(1f, frame.palmQuat[3], 0f) // 单位四元数，避免除零
        assertEquals(0f, frame.angles15.sum(), 0f)
    }

    @Test
    fun `twin handedness uses the MediaPipe label as the handedness of the fed frame`() {
        // 标签描述的是输入画面几何里的手别，孪生按同一画面几何还原，因此不做左右对调
        assertEquals(HandFrameContract.HAND_LEFT, VisionHandSource.twinHandedness("Left"))
        assertEquals(HandFrameContract.HAND_RIGHT, VisionHandSource.twinHandedness("Right"))
        assertEquals(HandFrameContract.HAND_UNKNOWN, VisionHandSource.twinHandedness(null))
        assertEquals(HandFrameContract.HAND_UNKNOWN, VisionHandSource.twinHandedness("Portrait"))
    }

    @Test
    fun `mock glove pattern stays within physiological limits and is labelled as mock`() {
        for (t in listOf(0f, 0.4f, 1.7f, 5.25f, 60f)) {
            val angles = MockGloveHandSource.patternAngles(t)
            assertEquals(15, angles.size)
            for (dof in angles.indices) {
                assertTrue("dof $dof lower bound", angles[dof] >= 0f)
                assertTrue("dof $dof upper bound", angles[dof] <= Kinematics15Dof.MAX_FLEXION_DEG[dof] + 1e-4f)
            }
            for (finger in 0 until 5) {
                val tension = MockGloveHandSource.simulateTension(angles, finger)
                assertTrue(tension in 0f..MockGloveHandSource.MAX_SIMULATED_TENSION_N)
            }
        }
        assertEquals(HandFrameContract.SOURCE_MOCK_GLOVE, MockGloveHandSource().sourceValue)
    }

    @Test
    fun `ble glove stub reports not connected and emits no frames`() = runBlocking {
        val source = BleGloveHandSource()
        source.start("sess_20261205_001")
        val status = source.status.value
        assertTrue(status is SourceStatus.NotConnected)
        assertEquals(BleGloveHandSource.NOT_CONNECTED_MESSAGE, (status as SourceStatus.NotConnected).message)
        assertEquals(HandFrameContract.SOURCE_BLE_GLOVE, source.sourceValue)
        source.stop()
        assertEquals(SourceStatus.Idle, source.status.value)
    }

    @Test
    fun `connection state and coach tip serialize with protocol field names`() {
        val state = BridgeConnectionState(
            mode = "standalone",
            wsConnected = false,
            cameraFacing = "front",
            activeSource = HandFrameContract.SOURCE_VISION_FRONT,
            captureActive = true,
        )
        val json = JSONObject(HandFrameJson.toJson(state))
        assertEquals("standalone", json.getString("mode"))
        assertEquals(false, json.getBoolean("wsConnected"))
        assertEquals("front", json.getString("cameraFacing"))
        assertEquals("vision_front", json.getString("activeSource"))
        assertEquals(true, json.getBoolean("captureActive"))

        val tip = JSONObject(HandFrameJson.toJson(CoachTip(level = "warn", text = "需要相机权限")))
        assertEquals("warn", tip.getString("level"))
        assertEquals("需要相机权限", tip.getString("text"))
    }

    @Test
    fun `session id follows the protocol sample format`() {
        assertEquals("sess_20261205_001", SessionIdGenerator.format("20261205", 1))
        assertEquals("sess_20261205_042", SessionIdGenerator.format("20261205", 42))
        assertEquals("sess_20261205_1000", SessionIdGenerator.format("20261205", 1000))
    }
}
