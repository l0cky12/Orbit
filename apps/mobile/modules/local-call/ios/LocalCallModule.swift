import Accelerate
import AVFoundation
import ExpoModulesCore
import Speech

// Only the tap and the recognizer share the audio buffer. No PCM crosses the JS bridge.
private final class Microphone {
  private let lock = NSLock()
  private var target: SFSpeechAudioBufferRecognitionRequest?

  func replace(_ request: SFSpeechAudioBufferRecognitionRequest?) {
    lock.lock()
    let old = target
    target = request
    lock.unlock()
    old?.endAudio()
  }

  func append(_ buffer: AVAudioPCMBuffer) {
    lock.lock()
    target?.append(buffer)
    lock.unlock()
  }
}

public final class LocalCallModule: Module {
  private let mic = Microphone()
  private let speaker = AVSpeechSynthesizer()
  private var engine: AVAudioEngine?
  private var recognizer: SFSpeechRecognizer?
  private var task: SFSpeechRecognitionTask?
  private var interruption: NSObjectProtocol?
  private var generation = 0
  private var tapped = false
  private var endpoint: DispatchWorkItem?
  private var restoreSession: (() -> Void)?

  public func definition() -> ModuleDefinition {
    Name("LocalCall")
    Events("input")
    AsyncFunction("start") { () -> String in
      self.begin()
    }.runOnQueue(.main)
    AsyncFunction("speak") { (text: String) in
      guard self.engine != nil else { return }
      self.speaker.stopSpeaking(at: .immediate)
      let phrase = AVSpeechUtterance(string: text)
      phrase.voice = AVSpeechSynthesisVoice(language: Locale.current.identifier.replacingOccurrences(of: "_", with: "-"))
      self.speaker.speak(phrase)
    }.runOnQueue(.main)
    AsyncFunction("interrupt") { () -> Void in
      self.speaker.stopSpeaking(at: .immediate)
    }.runOnQueue(.main)
    AsyncFunction("stop") { () -> Void in
      self.finish()
    }.runOnQueue(.main)
    OnAppEntersBackground {
      DispatchQueue.main.async {
        if self.engine != nil { self.fail("interrupted") }
      }
    }
    OnDestroy { DispatchQueue.main.async { self.finish() } }
  }

  private func begin() -> String {
    finish()
    guard SFSpeechRecognizer.authorizationStatus() == .authorized,
          AVAudioSession.sharedInstance().recordPermission == .granted else { return "denied" }
    guard let recognizer = SFSpeechRecognizer(locale: .current),
          recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else { return "unavailable" }
    self.recognizer = recognizer
    let audio = AVAudioEngine()
    engine = audio
    let session = AVAudioSession.sharedInstance()
    do {
      let category = session.category
      let mode = session.mode
      let options = session.categoryOptions
      try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth])
      restoreSession = {
        guard session.category == .playAndRecord, session.mode == .voiceChat else { return }
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        try? session.setCategory(category, mode: mode, options: options)
      }
      try session.setActive(true)
      let input = audio.inputNode
      try input.setVoiceProcessingEnabled(true)
      let format = input.outputFormat(forBus: 0)
      guard format.sampleRate > 0, format.channelCount > 0 else {
        finish()
        return "busy"
      }
      let token = generation
      interruption = NotificationCenter.default.addObserver(
        forName: AVAudioSession.interruptionNotification, object: session, queue: .main
      ) { [weak self] _ in
        guard let self, self.generation == token else { return }
        self.fail("interrupted")
      }
      listen()
      input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate * 0.02), format: format) { [weak self, mic = self.mic] buffer, _ in
        mic.append(buffer)
        guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
        var rms: Float = 0
        vDSP_rmsqv(samples, 1, &rms, vDSP_Length(buffer.frameLength))
        let level = Double(rms)
        let ms = Double(buffer.frameLength) * 1000 / buffer.format.sampleRate
        DispatchQueue.main.async { [weak self] in
          guard let self, self.generation == token else { return }
          self.sendEvent("input", ["kind": "level", "rms": level, "ms": ms, "playing": self.speaker.isSpeaking])
        }
      }
      tapped = true
      audio.prepare()
      try audio.start()
      return "ready"
    } catch {
      finish()
      return "busy"
    }
  }

  private func listen() {
    guard let recognizer else { return }
    endpoint?.cancel()
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true
    request.taskHint = .dictation
    mic.replace(request)
    task = recognizer.recognitionTask(with: request) { [weak self, weak request] result, error in
      DispatchQueue.main.async { [weak self, weak request] in
        guard let self, let request, self.current === request else { return }
        if let result {
          self.sendEvent("input", ["kind": "text", "text": result.bestTranscription.formattedString, "final": result.isFinal])
          self.endpoint?.cancel()
          if result.isFinal {
            self.listen()
          } else {
            // Some locales never finalize a continuous stream without endAudio.
            let work = DispatchWorkItem { [weak self, weak request] in
              guard let self, let request, self.current === request else { return }
              self.mic.replace(nil)
            }
            self.endpoint = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9, execute: work)
          }
        } else if let error {
          let problem = error as NSError
          if problem.domain == "kAFAssistantErrorDomain" && problem.code == 1110 {
            self.sendEvent("input", ["kind": "noSpeech"])
            self.listen()
          } else {
            self.fail("unavailable")
          }
        }
      }
    }
    current = request
  }

  private var current: SFSpeechAudioBufferRecognitionRequest?

  private func fail(_ reason: String) {
    finish()
    sendEvent("input", ["kind": "error", "reason": reason])
  }

  private func finish() {
    guard let audio = engine else { return }
    generation += 1
    endpoint?.cancel()
    endpoint = nil
    if let interruption { NotificationCenter.default.removeObserver(interruption) }
    interruption = nil
    speaker.stopSpeaking(at: .immediate)
    audio.stop()
    if tapped { audio.inputNode.removeTap(onBus: 0) }
    tapped = false
    mic.replace(nil)
    current = nil
    task?.cancel()
    task = nil
    recognizer = nil
    engine = nil
    restoreSession?()
    restoreSession = nil
  }
}
