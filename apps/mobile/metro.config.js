const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.watchFolders.push(path.resolve(__dirname, '../../app/src/lib/chat-status'));
config.watchFolders.push(path.resolve(__dirname, '../../app/src/lib/draft-send'));
module.exports = config;
