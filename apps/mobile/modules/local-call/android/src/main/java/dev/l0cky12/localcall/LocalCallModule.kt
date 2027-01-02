package dev.l0cky12.localcall

import android.Manifest.permission.RECORD_AUDIO
import android.content.Context
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.SpeechRecognizer
import android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
import androidx.annotation.RequiresApi
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** A headset wins over the speaker. */
private val OUTPUTS = listOf(
  AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_WIRED_HEADSET,
  AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER,
)

class LocalCallModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var call: Call? = null

  override fun definition() = ModuleDefinition {
    Name("LocalCall")
    Events("input")
    AsyncFunction("start") { promise: Promise -> begin { promise.resolve(it) } }.runOnQueue(Queues.MAIN)
    AsyncFunction("speak") { text: String -> call?.speaker?.speak(text) ?: Unit }.runOnQueue(Queues.MAIN)
    AsyncFunction("interrupt") { call?.speaker?.stop() ?: Unit }.runOnQueue(Queues.MAIN)
    AsyncFunction("stop") { finish() }.runOnQueue(Queues.MAIN)
    OnActivityEntersBackground { main.post { if (call != null) fail("interrupted") } }
    OnDestroy { main.post { finish() } }
  }

  private fun begin(answer: (String) -> Unit) {
    finish()
    val context = appContext.reactContext ?: return answer("unavailable")
    if (context.checkSelfPermission(RECORD_AUDIO) != PERMISSION_GRANTED) return answer("denied")
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || !SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) return answer("unavailable")
    val next = Call(context) { result ->
      if (result != "ready") finish()
      answer(result)
    }
    call = next
    next.open()
  }

  private fun fail(reason: String) {
    finish()
    sendEvent("input", mapOf("kind" to "error", "reason" to reason))
  }

  private fun finish() {
    val old = call ?: return
    call = null
    old.close()
  }

  /** Everything that one call holds. `answer` runs once, also when the call closes before it is ready. */
  @RequiresApi(Build.VERSION_CODES.TIRAMISU)
  private inner class Call(private val context: Context, private val answer: (String) -> Unit) {
    private val manager = context.getSystemService(AudioManager::class.java)
    private val modeBefore = manager.mode
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
      .setAudioAttributes(CALL_AUDIO)
      .setOnAudioFocusChangeListener({ change ->
        if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) ifCurrent { fail("interrupted") }
      }, main)
      .build()
    private val microphone = Microphone(
      onLevel = { rms, ms -> main.post { ifCurrent { sendEvent("input", mapOf("kind" to "level", "rms" to rms, "ms" to ms, "playing" to speaker.isPlaying)) } } },
      onFailure = { main.post { ifCurrent { fail("interrupted") } } },
    )
    private val listener = Listener(
      context, microphone,
      onText = { text, isFinal -> sendEvent("input", mapOf("kind" to "text", "text" to text, "final" to isFinal)) },
      onNoSpeech = { sendEvent("input", mapOf("kind" to "noSpeech")) },
      onFailure = { fail(it) },
    )
    lateinit var speaker: Speaker
      private set
    private var isAnswered = false
    private var hasAudio = false

    private fun ifCurrent(work: () -> Unit) {
      if (call === this) work()
    }

    private fun settle(result: String) {
      if (isAnswered) return
      isAnswered = true
      answer(result)
    }

    fun open() {
      speaker = Speaker(context) { canSpeak ->
        // An engine that is missing answers before the constructor returns.
        main.post {
          ifCurrent {
            if (!canSpeak) settle("unavailable") else listener.prepare { result -> settle(if (result == "ready") startAudio() else result) }
          }
        }
      }
    }

    private fun startAudio(): String {
      if (manager.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return "busy"
      hasAudio = true
      manager.mode = AudioManager.MODE_IN_COMMUNICATION
      val devices = manager.availableCommunicationDevices
      OUTPUTS.firstNotNullOfOrNull { type -> devices.firstOrNull { it.type == type } }?.let(manager::setCommunicationDevice)
      if (!microphone.start()) return "busy"
      keepScreenOn(true)
      listener.listen()
      return "ready"
    }

    fun close() {
      listener.close()
      microphone.close()
      speaker.close()
      if (hasAudio) {
        keepScreenOn(false)
        manager.clearCommunicationDevice()
        manager.mode = modeBefore
        manager.abandonAudioFocusRequest(focus)
      }
      settle("interrupted")
    }
  }

  /** A call needs no touch, so the screen would go dark and end it. */
  private fun keepScreenOn(isOn: Boolean) {
    val window = appContext.currentActivity?.window ?: return
    if (isOn) window.addFlags(FLAG_KEEP_SCREEN_ON) else window.clearFlags(FLAG_KEEP_SCREEN_ON)
  }
}
