package com.handrehab.twin.bridge

import android.os.SystemClock
import android.webkit.WebView
import com.handrehab.twin.data.source.HandSourceManager
import com.handrehab.twin.domain.protocol.HandFrameJson
import com.handrehab.twin.util.TwinLog
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Android -> Web 低延迟事件驱动推送：把最新手部帧、连接状态与提示注入 `window.__HANDREHAB_BRIDGE__`。
 *
 * - 事件驱动即时推送：MediaPipe 推理一完成即刻投递到 WebView，消除旧版 33ms 轮询等待延迟；
 * - 回调背压与自动合并：通过 `evaluateJavascript` 完成回调控制并发，WebView 忙碌期间只保留最新帧，
 *   一旦上一帧执行完毕立即投递最新帧，永不积压队列；
 * - 连接状态与提示立即投递，不受帧背压阻塞；
 * - 页面尚未注册桥接对象时静默跳过，不抛异常。
 */
class TwinBridgeDispatcher(
    private val scope: CoroutineScope,
    private val manager: HandSourceManager,
    private val webViewProvider: () -> WebView?,
) {
    private val latestFrame = AtomicReference<String?>(null)
    private val pendingState = AtomicReference<String?>(null)
    private val pendingTips = ConcurrentLinkedQueue<String>()
    private val frameInFlight = AtomicBoolean(false)
    private val flushScheduled = AtomicBoolean(false)

    @Volatile
    private var hostVisible = true

    @Volatile
    private var inFlightSinceMs = 0L

    private var watchdogJob: Job? = null

    // 分发统计（仅用于日志）
    private var framesReceived = 0L
    private var framesDispatched = 0L
    private var framesCoalesced = 0L
    private var statesDispatched = 0L
    private var tipsDispatched = 0L
    private var statsStartedMs = System.currentTimeMillis()

    fun start() {
        TwinLog.i("dispatcher.start mode=event-driven")
        scope.launch(Dispatchers.Default) {
            manager.frames.collect { frame ->
                framesReceived += 1
                if (latestFrame.getAndSet(HandFrameJson.toJson(frame)) != null) framesCoalesced += 1
                requestFlush()
            }
        }
        scope.launch {
            manager.connectionState.collect { state ->
                pendingState.set(HandFrameJson.toJson(state))
                requestFlush()
            }
        }
        scope.launch {
            manager.tips.collect { tip ->
                pendingTips.add(HandFrameJson.toJson(tip))
                requestFlush()
            }
        }
        // 看门狗：极少数情况下 WebView 重载/切页可能吞掉 evaluateJavascript 回调，超时自动复位背压锁
        watchdogJob = scope.launch {
            while (true) {
                delay(WATCHDOG_INTERVAL_MS)
                if (frameInFlight.get() && SystemClock.elapsedRealtime() - inFlightSinceMs > IN_FLIGHT_TIMEOUT_MS) {
                    frameInFlight.set(false)
                    requestFlush()
                }
            }
        }
    }

    fun setHostVisible(visible: Boolean) {
        TwinLog.i("dispatcher.hostVisible=$visible")
        hostVisible = visible
        if (!visible) {
            latestFrame.set(null)
            pendingTips.clear()
            frameInFlight.set(false)
        } else {
            requestFlush()
        }
    }

    /**
     * 重新投递当前连接状态。网页刚加载完时桥接对象可能尚未注册，
     * 首次状态会丢失，因此页面加载完成后需要补发。
     */
    fun resendState() {
        TwinLog.i("dispatcher.resendState")
        pendingState.set(HandFrameJson.toJson(manager.connectionState.value))
        frameInFlight.set(false)
        requestFlush()
    }

    fun stop() {
        TwinLog.i("dispatcher.stop")
        watchdogJob?.cancel()
        watchdogJob = null
        frameInFlight.set(false)
    }

    /** 将 flush 合并调度到主线程，避免多线程重复触发。 */
    private fun requestFlush() {
        if (!hostVisible) return
        if (!flushScheduled.compareAndSet(false, true)) return
        scope.launch {
            flushScheduled.set(false)
            flushOnMain()
        }
    }

    private fun flushOnMain() {
        if (!hostVisible) return
        val webView = webViewProvider()
        if (webView == null) {
            logStats(coalesceOnly = true)
            return
        }

        pendingState.getAndSet(null)?.let { json ->
            webView.evaluateJavascript(
                "window.__HANDREHAB_BRIDGE__?.onConnectionState($json)", null
            )
            statesDispatched += 1
        }
        while (true) {
            val tip = pendingTips.poll() ?: break
            webView.evaluateJavascript(
                "window.__HANDREHAB_BRIDGE__?.onCoachTip($tip)", null
            )
            tipsDispatched += 1
        }
        if (frameInFlight.compareAndSet(false, true)) {
            val json = latestFrame.getAndSet(null)
            if (json == null) {
                frameInFlight.set(false)
            } else {
                inFlightSinceMs = SystemClock.elapsedRealtime()
                framesDispatched += 1
                webView.evaluateJavascript(
                    "window.__HANDREHAB_BRIDGE__?.onHandFrame($json)"
                ) {
                    frameInFlight.set(false)
                    if (latestFrame.get() != null) {
                        requestFlush()
                    }
                }
            }
        }
        logStats(coalesceOnly = false)
    }

    /** 每 5 秒一行分发统计：收到/注入/合并丢弃的帧数、状态与提示条数。 */
    private fun logStats(coalesceOnly: Boolean) {
        val now = System.currentTimeMillis()
        if (now - statsStartedMs < STATS_INTERVAL_MS) return
        val elapsedSec = (now - statsStartedMs) / 1000f
        TwinLog.i(
            "dispatcher.stats received=$framesReceived " +
                "dispatched=$framesDispatched (${"%.1f".format(framesDispatched / elapsedSec)}/s over ${"%.0f".format(elapsedSec)}s) " +
                "coalesced=$framesCoalesced states=$statesDispatched tips=$tipsDispatched " +
                "webViewAttached=${!coalesceOnly}"
        )
        statsStartedMs = now
    }

    companion object {
        private const val WATCHDOG_INTERVAL_MS = 250L
        private const val IN_FLIGHT_TIMEOUT_MS = 250L
        private const val STATS_INTERVAL_MS = 5_000L
    }
}
