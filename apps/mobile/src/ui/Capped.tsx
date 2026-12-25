import { useState, type ReactNode } from 'react';
import { Button } from './Button';

type CappedProps<T> = { items: readonly T[]; step: number; children: (shown: readonly T[]) => ReactNode };

/** Shows a long list `step` items at a time, because a page draws all that it holds. */
export function Capped<T>({ items, step, children }: CappedProps<T>) {
  const [limit, setLimit] = useState(step);
  const hidden = items.length - limit;
  return (
    <>
      {children(items.slice(0, limit))}
      {hidden > 0 && <Button label={`Show ${Math.min(step, hidden)} more`} icon="chevron.down" kind="soft" feel="tap" onPress={() => setLimit(limit + step)} />}
    </>
  );
}
