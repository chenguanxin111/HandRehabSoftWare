package com.handrehab.twin.bridge

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.SystemClock
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.math.abs

/** One mic owner and one playback queue. PCM never enters the WebView. */
class RealtimeVoiceSession(private val emit: (String) -> Unit) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(4, TimeUnit.SECONDS)
        .pingInterval(15, TimeUnit.SECONDS)
        .followRedirects(false).followSslRedirects(false).build()
    @Volatile private var current: Call? = null
    val active: Boolean get() = current != null

    @Synchronized
    fun start(url: String, token: String, id: String): Boolean {
        if (active || id.length !in 1..80 || token.isBlank()) return false
        return runCatching {
            val request = Request.Builder().url(url).header("Authorization", "Bearer $token").build()
            val remote = request.url
            require(remote.isHttps || remote.host in setOf("127.0.0.1", "localhost", "10.0.2.2"))
            require(remote.encodedPath.endsWith("/ws/agent/realtime"))
            val call = Call(id)
            current = call
            call.socket = client.newWebSocket(request, call)
            true
        }.getOrElse { current = null; false }
    }

    fun send(id: String, json: String) {
        val call = current?.takeIf { it.id == id && json.length <= 2048 } ?: return
        val parsed = runCatching { JSONObject(json) }.getOrNull()
        when (parsed?.optString("type")) {
            "local_mute" -> {
                call.muted = parsed.optBoolean("muted", false)
                return
            }
            "flush" -> {
                call.flush()
                return
            }
        }
        call.socket?.send(json)
    }

    @Synchronized
    fun stop(id: String? = null, reason: String? = null) {
        val call = current ?: return
        if (id != null && id != call.id) return
        current = null
        if (reason == null) call.socket?.close(1000, "closed") else call.socket?.cancel()
        call.flush()
        call.workers.forEach { it.interrupt() }
        if (reason != null) call.event(JSONObject().put("type", reason))
    }

    private inner class Call(val id: String) : WebSocketListener() {
        var socket: WebSocket? = null
        val workers = mutableListOf<Thread>()
        val queue = LinkedBlockingQueue<Pair<Long, ByteString>>(120)
        @Volatile var epoch = 0L
        @Volatile var muted = false
        @Volatile var playingUntilMs = 0L
        @Volatile var pendingDone: JSONObject? = null
        @Volatile var player: AudioTrack? = null
        fun event(json: JSONObject) {
            val data = JSONObject.quote(json.put("clientId", id).toString())
            emit("window.dispatchEvent(new CustomEvent('handrehab-voice',{detail:JSON.parse($data)}))")
        }

        @Synchronized
        fun flush() {
            epoch++
            queue.clear()
            playingUntilMs = 0L
            pendingDone = null
            runCatching { player?.apply { pause(); flush(); if (current === this@Call) play() } }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (current !== this) return
            val now = SystemClock.elapsedRealtime()
            val wasIdle = now >= playingUntilMs + DRAIN_MARGIN_MS && queue.isEmpty()
            val durMs = bytes.size * 1000L / 48000L
            playingUntilMs = maxOf(playingUntilMs, now) + durMs
            if (!queue.offer(epoch to bytes)) {
                stop(id, "fallback")
                return
            }
            if (wasIdle) {
                event(JSONObject().put("type", "audio_start"))
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (current !== this) return
            val data = runCatching { JSONObject(text) }.getOrNull() ?: return
            when (data.optString("type")) {
                "ready" -> synchronized(this@RealtimeVoiceSession) {
                    if (current !== this) return
                    if (workers.isEmpty()) {
                        workers += worker("playback", ::playback)
                        workers += worker("capture", ::capture)
                    }
                }
                "speech_started", "notice", "ui_command" -> flush()
                "done" -> {
                    if (queue.isNotEmpty() || SystemClock.elapsedRealtime() < playingUntilMs + DRAIN_MARGIN_MS) {
                        pendingDone = data
                        return
                    }
                }
                "fallback" -> { stop(id, "fallback"); return }
            }
            if (current === this) event(data)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = stop(id, "fallback")
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = stop(id, "fallback")
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
            stop(id, if (response?.code in listOf(401, 403)) "unauthorized" else "fallback")

        fun worker(name: String, block: () -> Unit) = thread(name = "rehab-$name", isDaemon = true) {
            try { block() } catch (_: Exception) {
                if (current === this) stop(id, "fallback")
            }
        }

        private fun playback() {
            val format = AudioFormat.Builder().setSampleRate(24000)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build()
            val minSize = AudioTrack.getMinBufferSize(24000, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
            val out = AudioTrack.Builder().setAudioFormat(format)
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setBufferSizeInBytes(maxOf(4800, minSize)).setTransferMode(AudioTrack.MODE_STREAM).build()
            try {
                player = out
                out.play()
                while (current === this) {
                    val item = queue.poll(40, TimeUnit.MILLISECONDS)
                    if (item == null) {
                        val done = pendingDone
                        if (done != null && queue.isEmpty() && SystemClock.elapsedRealtime() >= playingUntilMs + DRAIN_MARGIN_MS) {
                            playingUntilMs = 0L
                            pendingDone = null
                            event(done)
                        }
                        continue
                    }
                    val (seq, packet) = item
                    val bytes = packet.toByteArray()
                    val now = SystemClock.elapsedRealtime()
                    playingUntilMs = maxOf(playingUntilMs, now + (bytes.size * 1000L / 48000L))
                    var offset = 0
                    while (offset < bytes.size && current === this && seq == epoch) {
                        val n = synchronized(this) {
                            if (seq != epoch || current !== this) 0
                            else out.write(bytes, offset, bytes.size - offset, AudioTrack.WRITE_NON_BLOCKING)
                        }
                        check(n >= 0)
                        if (n == 0) Thread.sleep(5) else offset += n
                    }
                }
            } finally {
                player = null
                out.release()
            }
        }

        @SuppressLint("MissingPermission")
        private fun capture() {
            val mono = AudioFormat.CHANNEL_IN_MONO
            val pcm = AudioFormat.ENCODING_PCM_16BIT
            val recorder = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000,
                mono, pcm, maxOf(12800, AudioRecord.getMinBufferSize(16000, mono, pcm)))
            val aec = runCatching { AcousticEchoCanceler.create(recorder.audioSessionId) }.getOrNull()
            val ns = runCatching { NoiseSuppressor.create(recorder.audioSessionId) }.getOrNull()
            try {
                runCatching { aec?.enabled = true; ns?.enabled = true }
                if (current !== this) return
                recorder.startRecording()
                check(recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING)
                val frame = ByteArray(1600) // 50 ms at 16 kHz, mono, signed PCM16 LE
                val preRoll = ArrayDeque<ByteString>()
                var silence = 0
                while (current === this) {
                    val n = recorder.read(frame, 0, frame.size, AudioRecord.READ_BLOCKING)
                    check(n > 0)
                    if (current !== this) break
                    if (muted || SystemClock.elapsedRealtime() < playingUntilMs + DRAIN_MARGIN_MS) {
                        preRoll.clear()
                        silence = 48001
                        continue
                    }
                    var level = 0L
                    for (i in 0 until n - 1 step 2) {
                        level += abs((frame[i].toInt() and 255) or (frame[i+1].toInt() shl 8))
                    }
                    silence = if (level > n / 2 * 95L) 0 else silence + n
                    val packet = frame.toByteString(0, n)
                    if (silence > 48000) {
                        preRoll.addLast(packet)
                        if (preRoll.size > 6) preRoll.removeFirst()
                        continue
                    }
                    val ws = socket ?: break
                    check(ws.queueSize() < 64000)
                    while (preRoll.isNotEmpty()) check(ws.send(preRoll.removeFirst()))
                    check(ws.send(packet))
                }
            } finally {
                runCatching { recorder.stop() }
                aec?.release()
                ns?.release()
                recorder.release()
            }
        }
    }

    companion object {
        private const val DRAIN_MARGIN_MS = 220L
    }
}
