import { useRouter } from 'expo-router';
import { connection, useClient } from '../state/app';
import { useResource } from '../state/use-resource';
import { useStore } from '../state/use-store';
import { Card } from '../ui/Glass';
import { Label } from '../ui/Label';
import { Row } from '../ui/Row';
import { cardParams } from './source';

const REFRESH_MS = 4_000;
const ago = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

function ageOf(at: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60_000));
  if (minutes < 1) return ago.format(0, 'second');
  if (minutes < 60) return ago.format(-minutes, 'minute');
  if (minutes < 1_440) return ago.format(-Math.floor(minutes / 60), 'hour');
  return ago.format(-Math.floor(minutes / 1_440), 'day');
}

export function DecisionInbox() {
  const client = useClient();
  const router = useRouter();
  const { reach } = useStore(connection.store);
  const { data, error } = useResource(client.decisions, REFRESH_MS);
  const stale = Boolean(error) || reach.status === 'offline';
  return (
    <Card>
      <Label variant="strong" accessibilityRole="header">Decision inbox</Label>
      {stale && (
        <Label variant="small" color="warn" accessibilityLiveRegion="polite">
          {data ? 'Decision list may be out of date.' : 'Decision list unavailable.'}
        </Label>
      )}
      {!stale && !data && <Label variant="small" color="textSoft">Loading decisions…</Label>}
      {!stale && data?.length === 0 && <Label variant="small" color="textSoft">No pending decisions</Label>}
      {data?.map((decision) => (
        <Row
          key={JSON.stringify([decision.kind, decision.source.sessionId, decision.source.callId])}
          title={decision.reason}
          detail={`${decision.bot.name} · ${ageOf(decision.openedAt)}`}
          onPress={() => router.push({ pathname: '/chat/[id]', params: cardParams(decision) })}
        />
      ))}
    </Card>
  );
}
