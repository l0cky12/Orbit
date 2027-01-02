package dev.l0cky12.localcall

import android.content.Context
import android.media.AudioAttributes
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

internal val CALL_AUDIO: AudioAttributes = AudioAttributes.Builder()
  .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
  .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
  .build()

/** Reads replies aloud with a voice that is on the phone. A voice that needs the network would send the reply to its maker. */
internal class Speaker(context: Context, private val onReady: (Boolean) -> Unit) {
  @Volatile var isPlaying = false
    private set
  private var reply = 0
  @Volatile private var last = ""
  private val engine: TextToSpeech = TextToSpeech(context) { status -> onReady(status == TextToSpeech.SUCCESS && prepare()) }

  private fun prepare(): Boolean {
    val locale = Locale.getDefault()
    if (engine.setLanguage(locale) < TextToSpeech.LANG_AVAILABLE) return false
    fun isLocal(voice: android.speech.tts.Voice) = !voice.isNetworkConnectionRequired && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in voice.features
    val chosen = engine.voice?.takeIf(::isLocal)
      ?: engine.voices.orEmpty().filter { isLocal(it) && it.locale.language == locale.language }.maxByOrNull { if (it.locale.country == locale.country) 1 else 0 }
      ?: return false
    engine.voice = chosen
    engine.setAudioAttributes(CALL_AUDIO)
    engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
      override fun onStart(id: String) {}
      override fun onDone(id: String) = ended(id)
      @Deprecated("Android still calls it for an engine that gives no reason") override fun onError(id: String) = ended(last)
      override fun onError(id: String, code: Int) = ended(last)
    })
    return true
  }

  private fun ended(id: String) {
    if (id == last) isPlaying = false
  }

  fun speak(text: String) {
    stop()
    val parts = partsOf(text, TextToSpeech.getMaxSpeechInputLength())
    if (parts.isEmpty()) return
    reply += 1
    last = "$reply:${parts.lastIndex}"
    isPlaying = true
    val isQueued = parts.withIndex().all { (index, part) -> engine.speak(part, TextToSpeech.QUEUE_ADD, null, "$reply:$index") == TextToSpeech.SUCCESS }
    if (!isQueued) stop()
  }

  fun stop() {
    last = ""
    isPlaying = false
    engine.stop()
  }

  fun close() {
    stop()
    engine.shutdown()
  }
}

/** An engine refuses a text that is longer than `most`, so a long reply goes in parts that end at a space where there is one. */
internal fun partsOf(text: String, most: Int): List<String> {
  val parts = mutableListOf<String>()
  var rest = text.trim()
  while (rest.length > most) {
    val space = rest.lastIndexOfAny(charArrayOf(' ', '\n'), most)
    val end = if (space > 0) space else most
    parts += rest.substring(0, end)
    rest = rest.substring(end).trimStart()
  }
  if (rest.isNotEmpty()) parts += rest
  return parts
}
