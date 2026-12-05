package com.handrehab.twin.data.source

import android.content.SharedPreferences
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 训练会话 ID 生成器，格式与协议样例一致：`sess_yyyyMMdd_NNN`。
 * 当日序号持久化在 SharedPreferences，跨进程重启仍保持当日唯一。
 */
class SessionIdGenerator(private val prefs: SharedPreferences) {

    fun next(): String {
        val today = DATE_FORMAT.get()!!.format(Date())
        val storedDate = prefs.getString(KEY_DATE, null)
        val seq = if (storedDate == today) prefs.getInt(KEY_SEQ, 0) + 1 else 1
        prefs.edit()
            .putString(KEY_DATE, today)
            .putInt(KEY_SEQ, seq)
            .apply()
        return format(today, seq)
    }

    companion object {
        private const val KEY_DATE = "session_date"
        private const val KEY_SEQ = "session_seq"
        private val DATE_FORMAT = object : ThreadLocal<SimpleDateFormat>() {
            override fun initialValue() = SimpleDateFormat("yyyyMMdd", Locale.US)
        }

        fun format(date: String, seq: Int): String = "sess_${date}_${seq.toString().padStart(3, '0')}"
    }
}
