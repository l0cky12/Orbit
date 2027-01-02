package dev.l0cky12.localcall

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.os.ParcelFileDescriptor
import android.os.Process
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import kotlin.concurrent.thread
import kotlin.math.sqrt

internal const val SAMPLE_RATE = 16_000
private const val FRAME_MS = 20
private const val FRAME = SAMPLE_RATE * FRAME_MS / 1000

/** Records without the echo of the speaker, measures each frame, and writes it to the recognizer of the moment. No audio reaches JavaScript. */
@SuppressLint("MissingPermission")
internal class Microphone(private val onLevel: (rms: Double, ms: Int) -> Unit, private val onFailure: () -> Unit) {
  private val record = AudioRecord(
    MediaRecorder.AudioSource.VOICE_COMMUNICATION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
    maxOf(AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), FRAME * 2 * 8),
  )
  private var echo: AcousticEchoCanceler? = null
  private var target: ParcelFileDescriptor? = null
  @Volatile private var isOpen = true

  /** False when another app holds the microphone. */
  fun start(): Boolean {
    if (record.state != AudioRecord.STATE_INITIALIZED) return false
    if (AcousticEchoCanceler.isAvailable()) echo = AcousticEchoCanceler.create(record.audioSessionId)?.apply { enabled = true }
    record.startRecording()
    if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) return false
    thread(name = "LocalCall microphone") { pump() }
    return true
  }

  /** Gives the audio from now on to a new reader, and ends the stream of the one before. */
  fun connect(): ParcelFileDescriptor {
    val (read, write) = ParcelFileDescriptor.createPipe()
    // A recognizer that stops reading must not stop the levels, which are how a person interrupts.
    Os.fcntlInt(write.fileDescriptor, OsConstants.F_SETFL, OsConstants.O_NONBLOCK)
    replace(write)
    return read
  }

  fun disconnect() = replace(null)

  fun close() {
    isOpen = false
    disconnect()
    // Releasing waits for the thread, which still reads the last frame.
    if (record.recordingState == AudioRecord.RECORDSTATE_RECORDING) record.stop() else release()
  }

  private fun release() {
    echo?.release()
    echo = null
    record.release()
  }

  @Synchronized private fun replace(next: ParcelFileDescriptor?) {
    target?.close()
    target = next
  }

  @Synchronized private fun write(bytes: ByteArray) {
    val pipe = target ?: return
    try {
      Os.write(pipe.fileDescriptor, bytes, 0, bytes.size)
    } catch (error: ErrnoException) {
      if (error.errno != OsConstants.EAGAIN) replace(null)
    }
  }

  private fun pump() {
    Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
    val samples = ShortArray(FRAME)
    val bytes = ByteArray(FRAME * 2)
    while (isOpen) {
      val count = record.read(samples, 0, FRAME)
      if (!isOpen) break
      if (count < FRAME) {
        onFailure()
        break
      }
      var sum = 0.0
      for (i in 0 until FRAME) {
        val sample = samples[i].toInt()
        bytes[i * 2] = sample.toByte()
        bytes[i * 2 + 1] = (sample shr 8).toByte()
        sum += sample.toDouble() * sample
      }
      write(bytes)
      onLevel(sqrt(sum / FRAME) / Short.MAX_VALUE, FRAME_MS)
    }
    release()
  }
}
