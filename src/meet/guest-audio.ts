// Runs only in the isolated Electron preload. Read streams already attached
// to the meeting's media elements. Never request a device or capture the desktop.
export const GUEST_AUDIO = String.raw`
  let consent = false;
  let context, processor, lastRead = 0;
  const sources = new Map();
  const buffer = new Int16Array(16_000 * 8);
  let length = 0, voiced = 0, quiet = 0;

  let consecutive = 0, lastPulse = -Infinity;
  function clearAudio() {
    length = voiced = quiet = 0;
    buffer.fill(0);
  }
  function stopAudio() {
    if (!context) return;
    clearAudio();
    consecutive = 0;
    lastPulse = -Infinity;
    sources.clear();
    if (processor) {
      processor.onaudioprocess = null;
      processor.disconnect();
      processor = undefined;
    }
    if (context) context.close().catch(() => {});
    context = undefined;
  }
  ipcRenderer.on('speech-consent', (_, value) => {
    consent = value === true;
    if (!consent) stopAudio();
  });
  window.addEventListener('pagehide', stopAudio, {once: true});

  function collect(event) {
    if (event.target !== processor) return;
    if (!consent || performance.now() - lastRead > 2500 || !reader.canListen()) {
      stopAudio();
      return;
    }
    const samples = event.inputBuffer.getChannelData(0);
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    const speech = energy > samples.length * 0.000016;
    // Two consecutive 128 ms blocks filter brief clicks. This uses the
    // already consented incoming stream and never changes Whisper chunking.
    consecutive = speech ? consecutive + 1 : 0;
    if (reader.hasMotion() && consecutive >= 2 && performance.now() - lastPulse >= 500) {
      lastPulse = performance.now();
      port.postMessage({ voice: true });
    }
    if (!speech && !length) return;
    if (speech) voiced += samples.length;
    quiet = speech ? 0 : quiet + samples.length;
    for (const sample of samples) {
      if (length === buffer.length) break;
      buffer[length++] = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
    }
    // Output is left silent. The graph never feeds an outgoing stream.
  }

  function speechChunk(final) {
    if (!processor || !sources.size || context.state !== 'running') return {};
    const result = { listening: true };
    if (length >= 16_000 * 7 || quiet >= 9600 || final) {
      if (voiced >= 4096) {
        let raw = '';
        const bytes = new Uint8Array(buffer.buffer, 0, length * 2);
        for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
        result.pcm = btoa(raw);
      }
      clearAudio();
    }
    return result;
  }
  function speechStep(view) {
    if (!consent || view.state !== 'live' || view.enabled || view.captions.length || !reader.canListen()) {
      stopAudio();
      return {};
    }
    lastRead = performance.now();
    const tracks = new Set();
    for (const element of document.querySelectorAll('audio,video')) {
      if (!(element.srcObject instanceof MediaStream)) continue;
      for (const track of element.srcObject.getAudioTracks()) {
        if (track.readyState === 'live' && track.enabled) tracks.add(track);
      }
    }
    if (!tracks.size) {
      stopAudio();
      return {};
    }
    if (!context) {
      context = new AudioContext({sampleRate: 16000});
      // A local processor works even on pages that prohibit loading worklet scripts.
      processor = context.createScriptProcessor(2048, 1, 1);
      processor.onaudioprocess = collect;
      processor.connect(context.destination);
      context.resume().catch(() => {});
    }
    for (const [track, source] of sources) {
      if (!tracks.has(track)) {
        source.disconnect();
        sources.delete(track);
      }
    }
    for (const track of tracks) {
      if (sources.has(track)) continue;
      const source = context.createMediaStreamSource(new MediaStream([track]));
      source.connect(processor);
      sources.set(track, source);
    }
    return speechChunk(false);
  }
  function speechResult(view, final) {
    try {
      return final ? (consent && reader.canListen() ? speechChunk(true) : {}) : speechStep(view);
    } catch {
      stopAudio();
      return {};
    } finally {
      if (final) stopAudio();
    }
  }
`;
