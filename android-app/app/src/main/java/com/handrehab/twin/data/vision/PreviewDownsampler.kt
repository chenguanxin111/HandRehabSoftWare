package com.handrehab.twin.data.vision

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * 相机小窗预览缩图器：把推理用的正向帧缩小后交给界面绘制。
 * 双缓冲交替写入，采集线程绘制背板时界面仍可安全读取前一张。
 */
class PreviewDownsampler(private val longEdgePx: Int = DEFAULT_LONG_EDGE_PX) {

    private val buffers = arrayOfNulls<Bitmap>(2)
    private var index = 0
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val destination = Rect()

    fun downscale(frame: Bitmap): Bitmap {
        val scale = longEdgePx.toFloat() / max(frame.width, frame.height).toFloat()
        val width = max(1, (frame.width * scale).roundToInt())
        val height = max(1, (frame.height * scale).roundToInt())
        val bitmap = obtain(index, width, height)
        destination.set(0, 0, width, height)
        Canvas(bitmap).drawBitmap(frame, null, destination, paint)
        index = 1 - index
        return bitmap
    }

    fun release() {
        buffers.forEach { it?.recycle() }
        buffers.fill(null)
    }

    private fun obtain(slot: Int, width: Int, height: Int): Bitmap {
        val existing = buffers[slot]
        if (existing != null && existing.width == width && existing.height == height) return existing
        existing?.recycle()
        val created = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        buffers[slot] = created
        return created
    }

    companion object {
        const val DEFAULT_LONG_EDGE_PX = 240
    }
}
