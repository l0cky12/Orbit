import { statusOf, callsOf, type Transcript } from '../state/transcript';
import { Button } from '../ui/Button';
import { Label } from '../ui/Label';
import { Notice } from '../ui/Screen';
import { Sheet } from '../ui/Sheet';
import { ApprovalCard, CallDetails, type Decide } from './CallCard';

type Props = { transcript: Transcript; deciding: readonly string[]; isStopping: boolean; isOpen: boolean; onClose: () => void; onDecide: Decide; onStop: () => void };

export function ActivitySheet({ transcript, deciding, isStopping, isOpen, onClose, onDecide, onStop }: Props) {
  const calls = [...callsOf(transcript)].reverse();
  const status = statusOf(transcript);
  return (
    <Sheet title="Activity" isOpen={isOpen} onClose={onClose}>
      {status && (
        <>
          <Label color="textSoft">{status}</Label>
          <Button label="Stop" icon="stop.fill" kind="stop" feel="stop" isBusy={isStopping} onPress={onStop} />
        </>
      )}
      {calls.length === 0 && <Notice icon="list.bullet.rectangle" title="No activity yet" text="Each tool that Orbit uses in this chat shows up here as it happens." />}
      {calls.map((call) =>
        call.state === 'needs_approval' ? (
          <ApprovalCard key={call.id} call={call} isDeciding={deciding.includes(call.id)} onDecide={onDecide} />
        ) : (
          <CallDetails key={call.id} call={call} />
        ),
      )}
    </Sheet>
  );
}
