const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { IOSConfig, withPlugins } = require('expo/config-plugins');

const INTENTS = join(__dirname, '../native/ios/Intents');

/** App Intents must be in the app target, because Xcode reads their names from it. They need no extension and no entitlement. */
const withIntents = (config) =>
  readdirSync(INTENTS)
    .filter((name) => name.endsWith('.swift'))
    .reduce(
      (current, name) => IOSConfig.XcodeProjectFile.withBuildSourceFile(current, { filePath: name, contents: readFileSync(join(INTENTS, name), 'utf8'), overwrite: true }),
      config,
    );

/** A free Apple Account cannot sign the push entitlement, and expo-notifications adds it unless it is told not to. */
module.exports = (config) =>
  withPlugins(config, [
    ['expo-notifications', { mode: 'production', enableRemoteNotifications: process.env.SKYDOCKED_APNS === '1' }],
    'expo-background-task',
    withIntents,
  ]);
