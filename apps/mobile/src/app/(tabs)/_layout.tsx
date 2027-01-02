import { Tabs } from 'expo-router/js-tabs';
import { BottomBar } from '../../bots/BottomBar';
import { BotRowsContext, useBotRows } from '../../bots/use-bot-rows';

export default function TabsLayout() {
  const list = useBotRows();
  const waiting = list.rows.filter(({ status, isHidden }) => status === 'Needs you' && !isHidden).length;
  return (
    <BotRowsContext value={list}>
      <Tabs backBehavior="initialRoute" screenOptions={{ headerShown: false }} tabBar={(props) => <BottomBar {...props} waiting={waiting} />}>
        <Tabs.Screen name="index" />
        <Tabs.Screen name="settings" />
        <Tabs.Screen name="routines" />
        <Tabs.Screen name="memory" />
        <Tabs.Screen name="skills" />
      </Tabs>
    </BotRowsContext>
  );
}
