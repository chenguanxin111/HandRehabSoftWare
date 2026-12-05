package com.handrehab.twin.data.vision

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import androidx.camera.core.ImageProxy
import java.nio.ByteBuffer

/**
 * CameraX `RGBA_8888` 帧 -> 可复用的正向位图。
 *
 * 直接按像素拷贝（不走 YUV -> JPEG -> 解码），按 `rotationDegrees` 转正；
 * 仅前置摄像头做水平镜像，后置摄像头保持原样。返回的位图在下一次调用前有效，调用方不得回收。
 */
class RgbaFrameConverter {

    private class Slot {
        var raw: Bitmap? = null
        var upright: Bitmap? = null
        var uprightCanvas: Canvas? = null
        var rawWidth = 0
        var rawHeight = 0
        var uprightWidth = 0
        var uprightHeight = 0
    }

    private val slot = Slot()
    private val matrix = Matrix()
    // 0/90/180/270 正交旋转与水平镜像为逐像素精确映射，无需双线性插值过滤，CPU 耗时更低
    private val paint = Paint()
    private var packedRow: ByteArray = EmptyByteArray
    private var packedFrame: ByteArray = EmptyByteArray

    // 最近一帧的转换信息，仅供日志排查
    private var lastRawWidth = 0
    private var lastRawHeight = 0
    private var lastRotation = 0
    private var lastRowStride = 0
    private var lastMirror = false
    private var lastStridePadded = false

    /** 最近一帧的转换参数描述（原始尺寸、旋转、行跨距、是否镜像）。 */
    fun describeLastFrame(): String =
        "raw=${lastRawWidth}x${lastRawHeight} rotation=$lastRotation rowStride=$lastRowStride " +
            "stridePadded=$lastStridePadded mirror=$lastMirror"

    /**
     * 将 [image] 转为正向位图。本方法只读取像素，[image] 由调用方负责关闭。
     */
    fun toUpright(image: ImageProxy, mirror: Boolean): Bitmap {
        val width = image.width
        val height = image.height
        val rotation = image.imageInfo.rotationDegrees
        lastRawWidth = width
        lastRawHeight = height
        lastRotation = rotation
        lastMirror = mirror
        val raw = obtainRaw(width, height)
        copyPixels(image, raw)

        val swapAxes = rotation == 90 || rotation == 270
        val uprightWidth = if (swapAxes) height else width
        val uprightHeight = if (swapAxes) width else height
        val upright = obtainUpright(uprightWidth, uprightHeight)

        matrix.reset()
        when (rotation) {
            90 -> {
                matrix.postRotate(90f)
                matrix.postTranslate(height.toFloat(), 0f)
            }
            180 -> {
                matrix.postRotate(180f)
                matrix.postTranslate(width.toFloat(), height.toFloat())
            }
            270 -> {
                matrix.postRotate(270f)
                matrix.postTranslate(0f, width.toFloat())
            }
        }
        if (mirror) {
            matrix.postScale(-1f, 1f, uprightWidth / 2f, uprightHeight / 2f)
        }
        val canvas = slot.uprightCanvas ?: Canvas(upright).also { slot.uprightCanvas = it }
        canvas.drawBitmap(raw, matrix, paint)
        return upright
    }

    /** 释放内部复用位图。 */
    fun release() {
        slot.raw?.recycle()
        slot.upright?.recycle()
        slot.raw = null
        slot.upright = null
        slot.uprightCanvas = null
        slot.rawWidth = 0
        slot.rawHeight = 0
        slot.uprightWidth = 0
        slot.uprightHeight = 0
    }

    private fun obtainRaw(width: Int, height: Int): Bitmap {
        val existing = slot.raw
        if (existing != null && !existing.isRecycled && slot.rawWidth == width && slot.rawHeight == height) return existing
        existing?.recycle()
        val created = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        slot.raw = created
        slot.rawWidth = width
        slot.rawHeight = height
        return created
    }

    private fun obtainUpright(width: Int, height: Int): Bitmap {
        val existing = slot.upright
        if (existing != null && !existing.isRecycled && slot.uprightWidth == width && slot.uprightHeight == height) return existing
        existing?.recycle()
        val created = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        slot.upright = created
        slot.uprightCanvas = Canvas(created)
        slot.uprightWidth = width
        slot.uprightHeight = height
        return created
    }

    /** 按 rowStride 逐行拷贝，兼容带行末对齐填充的相机缓冲。 */
    private fun copyPixels(image: ImageProxy, raw: Bitmap) {
        val plane = image.planes[0]
        val buffer = plane.buffer
        buffer.rewind()
        val width = image.width
        val height = image.height
        val rowBytes = width * BYTES_PER_PIXEL
        val rowStride = plane.rowStride
        lastRowStride = rowStride
        lastStridePadded = rowStride != rowBytes
        if (!lastStridePadded && buffer.remaining() == rowBytes * height) {
            raw.copyPixelsFromBuffer(buffer)
            return
        }
        val frameSize = rowBytes * height
        if (packedFrame.size != frameSize) packedFrame = ByteArray(frameSize)
        if (packedRow.size != rowStride) packedRow = ByteArray(rowStride)
        var offset = 0
        for (row in 0 until height) {
            val readable = minOf(rowStride, buffer.remaining())
            if (readable < rowBytes) break
            buffer.get(packedRow, 0, readable)
            System.arraycopy(packedRow, 0, packedFrame, offset, rowBytes)
            offset += rowBytes
        }
        raw.copyPixelsFromBuffer(ByteBuffer.wrap(packedFrame))
    }

    private companion object {
        const val BYTES_PER_PIXEL = 4
        private val EmptyByteArray = ByteArray(0)
    }
}
