import { DarkTheme, DefaultTheme, SplashScreen, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { DeviceHooks } from '../notifications/DeviceHooks';
import { useConnection } from '../state/app';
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
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="chat/[id]" />
          <Stack.Screen name="routine/[id]" />
          <Stack.Screen name="goals/index" />
          <Stack.Screen name="goals/[id]" />
          <Stack.Screen name="goals/source" />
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
    </ThemeProvider>
  );
}
