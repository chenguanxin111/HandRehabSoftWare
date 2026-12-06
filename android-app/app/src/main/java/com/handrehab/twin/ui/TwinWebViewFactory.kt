package com.handrehab.twin.ui

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.webkit.WebResourceErrorCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import com.handrehab.twin.bridge.AndroidHostBridge
import com.handrehab.twin.util.TwinLog
import java.io.IOException

/**
 * 离线 WebView 宿主：通过 `WebViewAssetLoader` 从 assets 承载 `web-twin` 静态产物。
 * 使用 `https://appassets.androidplatform.net/...` 虚拟地址而非 `file://`，
 * 避免 `.glb` 等模型资源被跨域策略拦截，全程无需网络。
 *
 * 本类的加载、拦截、页面生命周期与网页控制台输出全部写入 logcat（tag: TwinWeb）。
 */
object TwinWebViewFactory {

    const val WEB_TWIN_ASSET_DIR = "web-twin"
    const val ENTRY_PATH = "assets/$WEB_TWIN_ASSET_DIR/index.html"
    const val VIRTUAL_HOST = WebViewAssetLoader.DEFAULT_DOMAIN
    const val ENTRY_URL = "https://$VIRTUAL_HOST/$ENTRY_PATH"
    const val LOG_TAG = "TwinWeb"

    /** assets 中是否已同步 web-twin 构建产物。 */
    fun isWebBundleReady(context: Context): Boolean = try {
        val entries = context.assets.list(WEB_TWIN_ASSET_DIR)?.toList().orEmpty()
        val ready = entries.any { it == "index.html" }
        Log.i(LOG_TAG, "web bundle ready=$ready entries=$entries")
        ready
    } catch (e: IOException) {
        Log.e(LOG_TAG, "web bundle check failed", e)
        false
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun create(
        context: Context,
        bridge: AndroidHostBridge,
        onRenderProcessGone: () -> Unit,
        onHistoryChanged: (WebView) -> Unit,
        onPageFinished: () -> Unit,
    ): WebView {
        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(VIRTUAL_HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
            .build()

        return WebView(context).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mediaPlaybackRequiresUserGesture = false
            settings.setSupportMultipleWindows(false)
            settings.javaScriptCanOpenWindowsAutomatically = false
            // 允许虚拟 HTTPS 本地包请求局域网/USB(adb reverse) 的 HTTP 后端服务
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            settings.textZoom = 100
            // 响应式页面必须开启：否则 WebView 忽略 viewport 元数据，视口单位高度可能为 0
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = false
            overScrollMode = WebView.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            setBackgroundColor(0xFFF4F7FC.toInt())
            Log.i(
                LOG_TAG,
                "WebView created: useWideViewPort=${settings.useWideViewPort} " +
                    "loadWithOverviewMode=${settings.loadWithOverviewMode} userAgent=${settings.userAgentString}"
            )

            addOnLayoutChangeListener { v, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
                Log.i(
                    LOG_TAG,
                    "WebView layout ${v.width}x${v.height} (was ${oldRight - oldLeft}x${oldBottom - oldTop})"
                )
            }

            addJavascriptInterface(bridge, "AndroidHost")

            // 网页控制台输出转发到 logcat：Release 仅保留告警与错误，Debug 输出完整日志
            webChromeClient = object : WebChromeClient() {
                override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
                    val level = when (consoleMessage.messageLevel()) {
                        ConsoleMessage.MessageLevel.ERROR -> Log.ERROR
                        ConsoleMessage.MessageLevel.WARNING -> Log.WARN
                        else -> Log.DEBUG
                    }
                    if (level >= Log.WARN || TwinLog.verbose) {
                        Log.println(
                            level,
                            LOG_TAG,
                            "[console.${consoleMessage.messageLevel()}] ${consoleMessage.sourceId()}:" +
                                "${consoleMessage.lineNumber()} ${consoleMessage.message()}"
                        )
                    }
                    return true
                }

                override fun onProgressChanged(view: WebView, newProgress: Int) {
                    if (TwinLog.verbose) Log.i(LOG_TAG, "progress=$newProgress")
                }
            }

            webViewClient = object : WebViewClientCompat() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse? {
                    val response = assetLoader.shouldInterceptRequest(request.url)
                    val outcome = if (response == null) {
                        "NOT SERVED"
                    } else {
                        "mime=${response.mimeType} status=${response.statusCode}"
                    }
                    Log.i(
                        LOG_TAG,
                        "intercept ${request.method} ${request.url.path} -> $outcome " +
                            "(mainFrame=${request.isForMainFrame})"
                    )
                    return response
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    val allowed = request.url.host == VIRTUAL_HOST
                    Log.i(
                        LOG_TAG,
                        "urlLoading ${request.url} mainFrame=${request.isForMainFrame} allowed=$allowed"
                    )
                    // 单机版本不允许跳出受控的本地虚拟域名
                    return !allowed
                }

                override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                    Log.i(LOG_TAG, "pageStarted url=$url viewSize=${view.width}x${view.height}")
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    Log.i(
                        LOG_TAG,
                        "pageFinished url=$url viewSize=${view.width}x${view.height} title=${view.title}"
                    )
                    onPageFinished()
                }

                override fun onReceivedError(
                    view: WebView,
                    request: WebResourceRequest,
                    error: WebResourceErrorCompat,
                ) {
                    Log.e(
                        LOG_TAG,
                        "loadError ${request.url} code=${error.errorCode} desc=${error.description} " +
                            "mainFrame=${request.isForMainFrame}"
                    )
                }

                override fun onReceivedHttpError(
                    view: WebView,
                    request: WebResourceRequest,
                    errorResponse: WebResourceResponse,
                ) {
                    Log.e(
                        LOG_TAG,
                        "httpError ${request.url} status=${errorResponse.statusCode} " +
                            "mainFrame=${request.isForMainFrame}"
                    )
                }

                override fun doUpdateVisitedHistory(
                    view: WebView,
                    url: String?,
                    isReload: Boolean,
                ) {
                    Log.i(
                        LOG_TAG,
                        "historyUpdated url=$url canGoBack=${view.canGoBack()} isReload=$isReload"
                    )
                    onHistoryChanged(view)
                }

                override fun onRenderProcessGone(
                    view: WebView,
                    detail: android.webkit.RenderProcessGoneDetail,
                ): Boolean {
                    Log.e(
                        LOG_TAG,
                        "renderProcessGone crashed=${detail.didCrash()} " +
                            "priority=${detail.rendererPriorityAtExit()}"
                    )
                    onRenderProcessGone()
                    return true
                }
            }

            addOnAttachStateChangeListener(object : android.view.View.OnAttachStateChangeListener {
                override fun onViewAttachedToWindow(v: android.view.View) {
                    Log.i(LOG_TAG, "WebView attached to window, size=${v.width}x${v.height}")
                }

                override fun onViewDetachedFromWindow(v: android.view.View) {
                    Log.i(LOG_TAG, "WebView detached from window")
                }
            })
        }
    }
}
