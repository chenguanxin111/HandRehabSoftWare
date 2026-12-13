package com.handrehab.twin.ui

import android.app.Activity
import android.graphics.Bitmap
import android.webkit.WebView
import android.widget.ImageView
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import com.handrehab.twin.R
import kotlinx.coroutines.flow.StateFlow

/** 宿主层配色：与 P01 浅色 / P02 深色沉浸两套页面基调一致。 */
private data class HostPalette(val background: Color, val navigationBar: Color, val text: Color)

private val LightPalette = HostPalette(
    background = Color(0xFFF4F7FC),
    navigationBar = Color(0xFFFFFFFF),
    text = Color(0xFF64748B),
)
private val DarkPalette = HostPalette(
    background = Color(0xFF071224),
    navigationBar = Color(0xFF0E1F3D),
    text = Color(0xFFCBD5E1),
)

/** Web 视口坐标系下“实况”小窗的目标位置（单位 dp）。 */
data class PreviewRectDp(
    val left: Float,
    val top: Float,
    val width: Float,
    val height: Float,
)

/**
 * 全屏宿主：WebView 与相机小窗共享同一块扣除系统栏后的安全容器，
 * 使 CSS `getBoundingClientRect()` 与 Compose 坐标 1:1 对齐；未指定自定义矩形时退回右上角默认小窗。
 */
@Composable
fun TwinHostScreen(
    immersive: Boolean,
    previewVisible: Boolean,
    previewRect: PreviewRectDp?,
    previewFrames: StateFlow<Bitmap?>,
    bundleReady: Boolean,
    webViewGeneration: Int,
    canGoBack: Boolean,
    createWebView: (android.content.Context) -> WebView,
    onBack: () -> Unit,
) {
    val palette = if (immersive) DarkPalette else LightPalette
    val density = LocalDensity.current
    val navigationBarHeight = with(density) { WindowInsets.systemBars.getBottom(density).toDp() }

    ApplySystemBarsStyle(darkIcons = !immersive)
    BackHandler(enabled = canGoBack, onBack = onBack)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.background)
    ) {
        // 底部系统导航条区域：与页面底栏同色
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .height(navigationBarHeight)
                .background(palette.navigationBar)
        )

        Box(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.systemBars)
        ) {
            if (!bundleReady) {
                MissingBundle(text = palette.text)
            } else {
                key(webViewGeneration) {
                    AndroidView(
                        factory = { context -> createWebView(context) },
                        modifier = Modifier.fillMaxSize(),
                        onRelease = { view -> view.destroy() },
                    )
                }
            }

            if (immersive && previewVisible) {
                val pipModifier = if (previewRect != null) {
                    Modifier
                        .align(Alignment.TopStart)
                        .offset(x = previewRect.left.dp, y = previewRect.top.dp)
                        .size(width = previewRect.width.dp, height = previewRect.height.dp)
                } else {
                    Modifier
                        .align(Alignment.TopEnd)
                        .padding(top = 60.dp, end = 12.dp)
                        .size(width = 96.dp, height = 128.dp)
                }
                CameraPip(
                    previewFrames = previewFrames,
                    modifier = pipModifier,
                )
            }
        }
    }
}

@Composable
private fun MissingBundle(text: Color) {
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Text(
            text = stringResource(R.string.web_bundle_missing),
            color = text,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(horizontal = 32.dp)
        )
    }
}

/** 相机小窗：在独立作用域内订阅缩图流，避免每帧触发宿主根视图与 WebView 重组。 */
@Composable
private fun CameraPip(previewFrames: StateFlow<Bitmap?>, modifier: Modifier = Modifier) {
    val bitmap by previewFrames.collectAsState()
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .background(Color(0xFF0B1A34))
            .border(1.dp, Color(0x6693C5FD), RoundedCornerShape(14.dp))
    ) {
        AndroidView(
            factory = { context ->
                ImageView(context).apply {
                    scaleType = ImageView.ScaleType.CENTER_CROP
                    contentDescription = "相机预览"
                }
            },
            update = { view -> view.setImageBitmap(bitmap?.takeUnless { it.isRecycled }) },
            modifier = Modifier.fillMaxSize(),
        )
    }
}

/** 系统状态栏/导航栏图标明暗随页面主题切换（沉浸页为浅色图标）。 */
@Composable
private fun ApplySystemBarsStyle(darkIcons: Boolean) {
    val view = LocalView.current
    SideEffect {
        val window = (view.context as? Activity)?.window ?: return@SideEffect
        val controller = WindowCompat.getInsetsController(window, view)
        controller.isAppearanceLightStatusBars = darkIcons
        controller.isAppearanceLightNavigationBars = darkIcons
    }
}
