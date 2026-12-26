import { useRef, useState } from "react";
import type { EventSchedule, TestResult } from "../../../core/triggers/types";
import { troubleOf } from "../../../native/bridge";
import { clock, timeLabel } from "../../../core/text";
import { triggers } from "./client";

type Answer = { readonly results: readonly TestResult[] } | { readonly trouble: string };

const whenOf = ({ receivedAt }: TestResult) => {
  if (receivedAt === null) return "Sample";
  const at = Date.parse(receivedAt);
  return `Received ${timeLabel({ label: clock(at), at })}`;
};

interface TestFilterProps {
  event: EventSchedule;
  /** The routine that is being edited, so that its recent events are tested too. */
  routineId: string | undefined;
}

/** Shows what the filter does with samples and recent events. It starts no run and records no event. */
export function TestFilter({ event, routineId }: TestFilterProps) {
  const [answer, setAnswer] = useState<Answer>();
  const [testing, setTesting] = useState(false);
  const attempts = useRef(0);
  const test = () => {
    const attempt = ++attempts.current;
    setTesting(true);
    triggers.test(event, routineId).then(
      (results) => attempt === attempts.current && setAnswer({ results }),
      (error: unknown) => attempt === attempts.current && setAnswer({ trouble: troubleOf(error) }),
    ).finally(() => attempt === attempts.current && setTesting(false));
  };
  return (
    <div className="event-test">
      <button type="button" className="pill is-quiet" data-action="test-filter" disabled={testing} onClick={test}>
        Test filter
      </button>
      <div aria-live="polite">
        {answer && ("trouble" in answer
          ? <p className="event-problem" role="alert">{answer.trouble}</p>
          : (
            <ul className="event-results">
              {answer.results.map((result, index) => (
                <li key={index} data-matched={result.matched}>
                  <b>{result.matched ? "Matches" : "Filtered out"}</b>
                  <span>{result.type}</span>
                  <small>{whenOf(result)}{result.reason && ` · ${result.reason}`}</small>
                </li>
              ))}
            </ul>
          ))}
      </div>
    </div>
  );
}
