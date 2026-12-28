import { useState } from 'react';
import { statusOf, callsOf, type Approval, type Call, type Transcript } from '../state/transcript';
import { Button } from '../ui/Button';
import { Choices } from '../ui/Choices';
import { Field } from '../ui/Field';
import { Label } from '../ui/Label';
import { Notice } from '../ui/Screen';
import { Sheet } from '../ui/Sheet';
import { APPROVALS, isFiltering, matching, NO_FILTERS, type Filters, type Shown } from './activity';
import { ApprovalCard, CallDetails, type Decide } from './CallCard';

const KINDS: readonly { value: Shown['kind']; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'approval', label: 'Approvals' },
  { value: 'tool', label: 'Tool calls' },
];
const OUTCOMES = (Object.keys(APPROVALS) as Approval[]).map((value) => ({ value, label: APPROVALS[value] }));

/** The sheet drops this when it closes, so each opening starts without filters and a new approval is never hidden. */
function ActivityList({ calls, deciding, onDecide }: { calls: readonly Call[]; deciding: readonly string[]; onDecide: Decide }) {
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const { shown, query } = filters;
  const show = (next: Shown) => setFilters({ ...filters, shown: next });
  const matches = matching(calls, filters);

  if (calls.length === 0) return <Notice icon="list.bullet.rectangle" title="No activity yet" text="Each tool that Skydocked uses in this chat shows up here as it happens." />;
  return (
    <>
      <Field
        testID="activity-search"
        label="Search"
        value={query}
        onChangeText={(text) => setFilters({ ...filters, query: text })}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        returnKeyType="search"
      />
      <Choices options={KINDS} chosen={[shown.kind]} onPick={(kind) => show(kind === 'approval' ? { kind, outcome: null } : { kind })} />
      {shown.kind === 'approval' && (
        <Choices options={OUTCOMES} chosen={shown.outcome ? [shown.outcome] : []} onPick={(outcome) => show({ kind: 'approval', outcome: outcome === shown.outcome ? null : outcome })} />
      )}
      {matches.length === 0 && <Notice icon="magnifyingglass" title="Nothing matches these filters" />}
      {isFiltering(filters) && <Button label="Clear filters" kind="soft" feel="tap" onPress={() => setFilters(NO_FILTERS)} />}
      {matches.map((call) =>
        call.state === 'needs_approval' ? (
          <ApprovalCard key={call.id} call={call} isDeciding={deciding.includes(call.id)} onDecide={onDecide} />
        ) : (
          <CallDetails key={call.id} call={call} />
        ),
      )}
    </>
  );
}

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
      <ActivityList calls={calls} deciding={deciding} onDecide={onDecide} />
    </Sheet>
  );
}
