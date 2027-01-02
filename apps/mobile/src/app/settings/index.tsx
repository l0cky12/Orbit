import { useRouter, type Href } from 'expo-router';
import { BackButton } from '../../ui/BackButton';
import { Card } from '../../ui/Glass';
import type { IconName } from '../../ui/Icon';
import { Row } from '../../ui/Row';
import { Screen } from '../../ui/Screen';

const PAGES = [
  { title: 'General', icon: 'gearshape', href: '/settings/general' },
  { title: 'Providers', icon: 'globe', href: '/settings/providers' },
  { title: 'Voice', icon: 'mic', href: '/settings/voice' },
  { title: 'Account', icon: 'person', href: '/settings/account' },
  { title: 'Usage', icon: 'chart.bar', href: '/settings/usage' },
  { title: 'Permissions', icon: 'checkmark.shield.fill', href: '/settings/permissions' },
  { title: 'Vault', icon: 'lock.shield', href: '/vault' },
] as const satisfies readonly { title: string; icon: IconName; href: Href }[];

export default function Settings() {
  const router = useRouter();
  return (
    <Screen title="Settings" lead={<BackButton fallback="/" />}>
      <Card>
        {PAGES.map(({ title, icon, href }) => (
          <Row key={title} icon={icon} title={title} onPress={() => router.push(href)} />
        ))}
      </Card>
    </Screen>
  );
}
