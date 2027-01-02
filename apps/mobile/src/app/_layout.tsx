import { DarkTheme, DefaultTheme, SplashScreen, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { IS_ANDROID } from '../lib/phone';
import { DeviceHooks } from '../notifications/DeviceHooks';
import { useConnection } from '../state/app';
import { ChoiceHost } from '../ui/ChoiceHost';
import { useTheme } from '../ui/theme';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const { status } = useConnection();
  const { isDark, sky } = useTheme();
  const isLoading = status === 'loading';

  useEffect(() => {
    if (!isLoading) SplashScreen.hide();
  }, [isLoading]);
  if (isLoading) return null;

  const base = isDark ? DarkTheme : DefaultTheme;
  return (
    <ThemeProvider value={{ ...base, colors: { ...base.colors, background: sky } }}>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Protected guard={status === 'connected'}>
          <Stack.Screen name="index" />
          <Stack.Screen name="chats" />
          <Stack.Screen name="routines" />
          <Stack.Screen name="memory" />
          <Stack.Screen name="skills" />
          <Stack.Screen name="settings/index" />
          <Stack.Screen name="settings/general" />
          <Stack.Screen name="settings/providers" />
          <Stack.Screen name="settings/voice" />
          <Stack.Screen name="settings/account" />
          <Stack.Screen name="settings/usage" />
          <Stack.Screen name="settings/permissions" />
          <Stack.Screen name="chat/[id]" />
          <Stack.Screen name="bot/new" />
          <Stack.Screen name="routine/[id]" />
          <Stack.Screen name="room/new" />
          <Stack.Screen name="room/[id]" />
          <Stack.Screen name="skill/[slug]" />
          <Stack.Screen name="library/index" />
          <Stack.Screen name="library/file" />
          <Stack.Screen name="backup/index" />
          <Stack.Screen name="backup/export" />
          <Stack.Screen name="backup/[id]" />
          <Stack.Screen name="vault/index" />
          <Stack.Screen name="vault/[id]" />
          <Stack.Screen name="vault/import" />
          <Stack.Screen name="vault/backup" />
          <Stack.Screen name="connection" options={{ presentation: 'modal' }} />
        </Stack.Protected>
        <Stack.Protected guard={status === 'none'}>
          <Stack.Screen name="connect" />
        </Stack.Protected>
      </Stack>
      <DeviceHooks />
      {IS_ANDROID && <ChoiceHost />}
    </ThemeProvider>
  );
}
