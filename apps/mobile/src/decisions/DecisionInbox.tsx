import { useRouter } from 'expo-router';
import { isUnsupported } from '../api/client';
import { relativeTime } from '../lib/when';
import { connection, useClient } from '../state/app';
import { useResource } from '../state/use-resource';
import { useStore } from '../state/use-store';
import { Card } from '../ui/Glass';
import { Label } from '../ui/Label';
import { Row } from '../ui/Row';
import { cardParams } from './source';

const REFRESH_MS = 4_000;

export function DecisionInbox() {
  const client = useClient();
  const router = useRouter();
  const { reach } = useStore(connection.store);
  const { data, error } = useResource(client.decisions, REFRESH_MS);
  if (isUnsupported(error)) return null;
  const stale = Boolean(error) || reach.status === 'offline';
  const now = Date.now();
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
          detail={`${decision.bot.name} · ${relativeTime(Math.min(Date.parse(decision.openedAt), now), now, Infinity)}`}
          onPress={() => router.push({ pathname: '/chat/[id]', params: cardParams(decision) })}
        />
      ))}
    </Card>
  );
}
