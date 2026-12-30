import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { answerTo, type Question, type QuestionCard, type Settlement } from "../../core/question-card";
import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { native, useStatus } from "../../ui/session";
import { answersIn, isAnswered, pickOf, saveDraft, useDraft, withCustom, withOption, type Draft } from "./draft";
import "./question-card.css";

interface CardProps {
  readonly botId: string;
  readonly guided?: { validate(question: Question, custom: string): string | undefined };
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
  if (props.guided && card.settlement) return <Review card={card} />;
  return card.settlement ? <Settled card={card} dismissed={card.settlement.state === "dismissed"} /> : <Open {...props} />;
};

function Open({ botId, card: { callId, questions }, source, guided }: CardProps) {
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

  const problem = pick.custom?.trim() ? guided?.validate(question, pick.custom.trim()) : undefined;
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
    const answer = pickOf(from, question);
    if (busy || !isAnswered(answer) || (answer.custom && problem)) return;
    if (last) void settle({ state: "answered", answers: answersIn(from, questions) });
    else saveDraft(key, { ...from, step: from.step + 1 });
  };
  const choose = (optionId: string) => {
    const next = withOption(draft, question, optionId);
    saveDraft(key, next);
    if (!multiple && !(stepped && last)) goOn(next);
  };
  const skip = (
    <button className={guided ? "pill is-quiet" : "pill is-bare question-skip"} data-action="skip-question" disabled={busy} onClick={() => void settle({ state: "dismissed" })}>
      {stepped && !guided ? "Skip all" : "Skip"}
    </button>
  );
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    goOn(draft);
  };

  return (
    <section className="card question question-card" data-state="open" aria-label={guided ? "Routine setup" : "Question"} aria-busy={sending}>
      {stepped && !guided && <p className="question-step">Question {draft.step + 1} of {questions.length}</p>}
      <h3 className="card-title" ref={title} tabIndex={-1}>{prompt}</h3>
      {multiple && <p className="card-subtitle">{guided ? "Choose all that apply" : "Pick as many as you like"}</p>}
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
                placeholder={guided ? "Something else" : "Other"}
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
      {problem && <p role="alert">{problem}</p>}
      <footer className="card-actions">
        {guided ? <Dots step={draft.step} questions={questions} /> : skip}
        {draft.step > 0 && (
          <button className="pill is-quiet" data-action="question-back" disabled={busy} onClick={() => saveDraft(key, { ...draft, step: draft.step - 1 })}>
            Back
          </button>
        )}
        {guided && skip}
        {(stepped || multiple || allowCustom) && (
          <button className="pill is-solid" data-action="question-next" disabled={busy || !!problem || !isAnswered(pick)} onClick={() => goOn(draft)}>
            {sending && guided ? "Creating…" : last ? (guided ? "Done" : "Submit") : "Next"}
          </button>
        )}
      </footer>
    </section>
  );
}

const Settled = ({ card, dismissed, children }: { card: QuestionCard; dismissed: boolean; children?: ReactNode }) => (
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
    {children}
    {dismissed && <p className="card-subtitle">Skipped</p>}
  </section>
);

function Dots({ step, questions }: { step: number; questions: QuestionCard["questions"] }) {
  return <span className="setup-steps" role="img" aria-label={`Question ${step + 1} of ${questions.length}`}>
    {questions.map(({ id }, index) => <i key={id} data-current={index === step} />)}
  </span>;
}

function Review({ card }: { card: QuestionCard }) {
  const [step, setStep] = useState(0);
  const question = card.questions[step];
  if (!question) return null;
  return (
    <Settled card={{ ...card, questions: [question] }} dismissed={false}>
      <footer className="card-actions setup-review">
        <Dots step={step} questions={card.questions} />
        <button className="pill is-quiet" disabled={!step} onClick={() => setStep(step - 1)}>Back</button>
        <button className="pill is-quiet" disabled={step === card.questions.length - 1} onClick={() => setStep(step + 1)}>Next</button>
      </footer>
    </Settled>
  );
}
