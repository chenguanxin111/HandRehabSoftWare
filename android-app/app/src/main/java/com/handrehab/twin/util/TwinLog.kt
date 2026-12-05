package com.handrehab.twin.util

import android.util.Log

/**
 * 原生侧统一日志入口（tag: HandRehab）。
 * Debug 包输出完整诊断日志，Release 包仅保留 warn/error，避免高频日志开销。
 */
object TwinLog {
    const val TAG = "HandRehab"

    @Volatile
    var verbose: Boolean = false

    fun i(message: String) {
        if (verbose) Log.i(TAG, message)
    }

    fun w(message: String, throwable: Throwable? = null) {
        if (throwable == null) Log.w(TAG, message) else Log.w(TAG, message, throwable)
    }

    fun e(message: String, throwable: Throwable? = null) {
        if (throwable == null) Log.e(TAG, message) else Log.e(TAG, message, throwable)
    }

    fun d(message: String) {
        if (verbose) Log.d(TAG, message)
    }
}
