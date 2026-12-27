import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { answerTo, type QuestionCard, type Settlement } from "../../core/question-card";
import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { native, useStatus } from "../../ui/session";
import { answersIn, isAnswered, pickOf, saveDraft, useDraft, withCustom, withOption, type Draft } from "./draft";
import "./question-card.css";

interface CardProps {
  readonly botId: string;
  readonly card: QuestionCard;
  readonly source?: { busy: boolean; settle(settlement: Settlement): Promise<void> };
}

const CUSTOM_LIMIT = 2000;

const Row = ({ at, children }: { at: number; children: ReactNode }) => (
  <>
    <span className="chip" aria-hidden="true">{String.fromCharCode(65 + at)}</span>
    {children}
  </>
);

export const QuestionCardView = (props: CardProps) => {
  const { card } = props;
  return card.settlement ? <Settled card={card} dismissed={card.settlement.state === "dismissed"} /> : <Open {...props} />;
};

function Open({ botId, card: { callId, questions }, source }: CardProps) {
  const key = `${botId} ${callId}`;
  const draft = useDraft(key);
  const [sending, setSending] = useState(false);
  const status = useStatus(botId);
  const busy = (source?.busy ?? (status !== undefined)) || sending;
  const title = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef(draft.step);
  useEffect(() => {
    if (shownStep.current !== draft.step) {
      title.current?.focus({ preventScroll: true });
      title.current?.closest(".card")?.scrollIntoView({ block: "nearest" });
    }
    shownStep.current = draft.step;
  }, [draft.step]);

  const question = questions[draft.step];
  if (!question) return null;
  const { prompt, options, allowCustom } = question;
  const multiple = question.select === "multiple";
  const stepped = questions.length > 1;
  const last = draft.step === questions.length - 1;
  const pick = pickOf(draft, question);

  const settle = async (settlement: Settlement) => {
    setSending(true);
    try {
      if (source) await source.settle(settlement);
      else await native?.settleQuestionCard({ botId, callId, settlement });
    } catch (error) {
      setSending(false);
      toast(troubleOf(error));
    }
  };
  const goOn = (from: Draft) => {
    if (busy || !isAnswered(pickOf(from, question))) return;
    if (last) void settle({ state: "answered", answers: answersIn(from, questions) });
    else saveDraft(key, { ...from, step: from.step + 1 });
  };
  const choose = (optionId: string) => {
    const next = withOption(draft, question, optionId);
    saveDraft(key, next);
    if (!multiple && !(stepped && last)) goOn(next);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    goOn(draft);
  };

  return (
    <section className="card question question-card" data-state="open" aria-label="Question" aria-busy={sending}>
      {stepped && <p className="question-step">Question {draft.step + 1} of {questions.length}</p>}
      <h3 className="card-title" ref={title} tabIndex={-1}>{prompt}</h3>
      {multiple && <p className="card-subtitle">Pick as many as you like</p>}
      <div className="options" role={multiple ? "group" : "radiogroup"} aria-label={prompt}>
        {options.map(({ id, label, style }, i) => (
          <button
            className="option"
            role={multiple ? "checkbox" : "radio"}
            aria-checked={pick.optionIds.includes(id)}
            data-style={style}
            data-option={id}
            disabled={busy}
            key={id}
            onClick={() => choose(id)}
          >
            <Row at={i}>
              <span className="option-label">{label}</span>
              {style === "primary" && <small className="option-note">Recommended</small>}
            </Row>
          </button>
        ))}
        {allowCustom && (
          <label className="option option-other" data-chosen={Boolean(pick.custom?.trim())}>
            <Row at={options.length}>
              <input
                className="option-input"
                placeholder="Other"
                aria-label="Other"
                maxLength={CUSTOM_LIMIT}
                disabled={busy}
                value={pick.custom ?? ""}
                onChange={({ target }) => saveDraft(key, withCustom(draft, question, target.value))}
                onKeyDown={onKeyDown}
              />
            </Row>
          </label>
        )}
      </div>
      <footer className="card-actions">
        <button className="pill is-bare question-skip" data-action="skip-question" disabled={busy} onClick={() => void settle({ state: "dismissed" })}>
          {stepped ? "Skip all" : "Skip"}
        </button>
        {draft.step > 0 && (
          <button className="pill is-quiet" data-action="question-back" disabled={busy} onClick={() => saveDraft(key, { ...draft, step: draft.step - 1 })}>
            Back
          </button>
        )}
        {(stepped || multiple || allowCustom) && (
          <button className="pill is-solid" data-action="question-next" disabled={busy || !isAnswered(pick)} onClick={() => goOn(draft)}>
            {last ? "Submit" : "Next"}
          </button>
        )}
      </footer>
    </section>
  );
}

const Settled = ({ card, dismissed }: { card: QuestionCard; dismissed: boolean }) => (
  <section className="card question question-card" data-state={dismissed ? "skipped" : "answered"} aria-label={dismissed ? "Skipped question" : "Answered question"}>
    {card.questions.map((question) => {
      const answer = answerTo(card, question);
      return (
        <div className="question-summary" key={question.id}>
          <h3 className="card-title">{question.prompt}</h3>
          <div className="options">
            {question.options.map(({ id, label }, i) => answer?.optionIds.includes(id) && (
              <div className="option" data-chosen="true" key={id}><Row at={i}><span className="option-label">{label}</span></Row></div>
            ))}
            {answer?.custom && (
              <div className="option" data-chosen="true"><Row at={question.options.length}><span className="option-label">{answer.custom}</span></Row></div>
            )}
          </div>
        </div>
      );
    })}
    {dismissed && <p className="card-subtitle">Skipped</p>}
  </section>
);
