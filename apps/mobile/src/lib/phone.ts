/** What the app calls the device it runs on. Babel replaces EXPO_OS when it builds the app, so each build has only its own word. */
export const IS_ANDROID = process.env.EXPO_OS === 'android';
export const PHONE = IS_ANDROID ? 'phone' : 'iPhone';
