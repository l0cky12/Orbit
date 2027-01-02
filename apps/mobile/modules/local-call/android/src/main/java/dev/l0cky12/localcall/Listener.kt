package dev.l0cky12.localcall

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import java.util.Locale

private const val END_OF_SPEECH_MS = 900L
private const val SUPPORT_MS = 5_000L
private const val RETRY_MS = 250L
/** A session that ends sooner did not listen, and this many of them in a row mean that recognition does not work. */
private const val SHORT_MS = 500L
private const val MOST_SHORT = 6

/** Turns the audio of the microphone into text with the recognizer on the phone, one phrase after the other. It runs on the main thread. */
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
internal class Listener(
  context: Context,
  private val microphone: Microphone,
  private val onText: (text: String, isFinal: Boolean) -> Unit,
  private val onNoSpeech: () -> Unit,
  private val onFailure: (reason: String) -> Unit,
) : RecognitionListener {
  private val main = Handler(Looper.getMainLooper())
  private val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
  private val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
    .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
    .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
    .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, SAMPLE_RATE)
  private val endOfSpeech = Runnable { microphone.disconnect() }
  private var source: ParcelFileDescriptor? = null
  /** The phrase so far. Some recognizers end with an empty result or with an error when the audio ends, and then this is the whole phrase. */
  private var phrase = ""
  private var startedAt = 0L
  private var short = 0
  private var isOpen = true

  /** Answers `ready`, `unavailable`, or `model` when Android must download the language first. */
  fun prepare(answer: (String) -> Unit) {
    var isAnswered = false
    fun once(result: String) {
      if (isAnswered || !isOpen) return
      isAnswered = true
      answer(result)
    }
    main.postDelayed({ once("unavailable") }, SUPPORT_MS)
    val wanted = Locale.getDefault()
    val inLanguage = Intent(intent).putExtra(RecognizerIntent.EXTRA_LANGUAGE, wanted.toLanguageTag())
    recognizer.checkRecognitionSupport(inLanguage, { main.post(it) }, object : RecognitionSupportCallback {
      override fun onSupportResult(support: RecognitionSupport) {
        val installed = closest(wanted, support.installedOnDeviceLanguages)
        val offered = closest(wanted, support.pendingOnDeviceLanguages + support.supportedOnDeviceLanguages)
        if (isAnswered || !isOpen) return
        if (installed != null) {
          intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, installed)
          once("ready")
        } else if (offered != null) {
          recognizer.triggerModelDownload(Intent(intent).putExtra(RecognizerIntent.EXTRA_LANGUAGE, offered))
          once("model")
        } else {
          once("unavailable")
        }
      }

      override fun onError(error: Int) = once("unavailable")
    })
  }

  fun listen() {
    if (!isOpen) return
    main.removeCallbacks(endOfSpeech)
    source?.close()
    val audio = microphone.connect()
    source = audio
    phrase = ""
    startedAt = SystemClock.elapsedRealtime()
    recognizer.setRecognitionListener(this)
    recognizer.startListening(Intent(intent).putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, audio))
  }

  fun close() {
    isOpen = false
    main.removeCallbacksAndMessages(null)
    microphone.disconnect()
    recognizer.destroy()
    source?.close()
    source = null
  }

  private fun textOf(results: Bundle?) = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

  override fun onPartialResults(results: Bundle?) {
    val text = textOf(results)
    if (!isOpen || text.isBlank()) return
    phrase = text
    onText(text, false)
    main.removeCallbacks(endOfSpeech)
    main.postDelayed(endOfSpeech, END_OF_SPEECH_MS)
  }

  override fun onResults(results: Bundle?) {
    if (isOpen) end(textOf(results))
  }

  override fun onError(error: Int) {
    if (!isOpen) return
    when (error) {
      SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> onFailure("denied")
      SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> onFailure("unavailable")
      else -> end("")
    }
  }

  private fun end(result: String) {
    val text = result.ifBlank { phrase }
    if (text.isNotBlank()) {
      short = 0
      onText(text, true)
      return listen()
    }
    onNoSpeech()
    short = if (SystemClock.elapsedRealtime() - startedAt < SHORT_MS) short + 1 else 0
    if (short >= MOST_SHORT) return onFailure("unavailable")
    if (short == 0) listen() else main.postDelayed(::listen, RETRY_MS)
  }

  override fun onReadyForSpeech(params: Bundle?) {}
  override fun onBeginningOfSpeech() {}
  override fun onRmsChanged(rmsdB: Float) {}
  override fun onBufferReceived(buffer: ByteArray?) {}
  override fun onEndOfSpeech() {}
  override fun onEvent(eventType: Int, params: Bundle?) {}
}

/** The tag of `wanted` in `tags`, or else one of the same language. */
internal fun closest(wanted: Locale, tags: List<String>): String? {
  val locales = tags.associateWith(Locale::forLanguageTag)
  return tags.firstOrNull { locales[it]?.toLanguageTag() == wanted.toLanguageTag() }
    ?: tags.firstOrNull { locales[it]?.language == wanted.language && locales[it]?.country == wanted.country }
    ?: tags.firstOrNull { locales[it]?.language == wanted.language }
}
