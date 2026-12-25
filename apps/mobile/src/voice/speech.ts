import { requireOptionalNativeModule } from 'expo';
import type { ExpoSpeechRecognitionModuleType } from 'expo-speech-recognition';
import type { Recognizer } from './dictation';

/** Expo Go has no speech module, so there the composer shows no microphone. */
const native = requireOptionalNativeModule<ExpoSpeechRecognitionModuleType>('ExpoSpeechRecognition');

/** The loudest level iOS reports is 10, and anything below 0 is inaudible. */
const LOUDEST = 10;

export const speech: Recognizer | null = native && {
  requestPermission: async () => (await native.requestPermissionsAsync()).granted,
  start() {
    if (!native.isRecognitionAvailable()) throw new Error('Speech recognition is not available');
    native.start({
      lang: Intl.DateTimeFormat().resolvedOptions().locale,
      interimResults: true,
      continuous: true,
      addsPunctuation: true,
      requiresOnDeviceRecognition: native.supportsOnDeviceRecognition(),
      iosTaskHint: 'dictation',
      volumeChangeEventOptions: { enabled: true, intervalMillis: 80 },
    });
  },
  stop: () => native.stop(),
  abort: () => native.abort(),
  listen(onEvent) {
    const subscriptions = [
      native.addListener('volumechange', ({ value }) => onEvent({ kind: 'level', level: value / LOUDEST })),
      native.addListener('result', ({ isFinal, results }) => onEvent({ kind: 'text', transcript: results[0]?.transcript ?? '', isFinal })),
      native.addListener('error', ({ error }) => onEvent({ kind: 'error', code: error })),
      native.addListener('end', () => onEvent({ kind: 'end' })),
    ];
    return () => subscriptions.forEach((subscription) => subscription.remove());
  },
};
