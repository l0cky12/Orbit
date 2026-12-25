import { useEffect } from "react";
import { QUESTIONS } from "../../core/interview";
import { lacksProvider } from "../../core/providers/readiness";
import { useIsReachable } from "../../native/desktop";
import { focusComposer } from "../../ui/actions";
import { interview, useQuestion } from "../../ui/interview";
import { providers, useChoice, useProviders } from "../../ui/models";
import { openSettings } from "../dialogs/settings";

export function useNoProvider(): boolean {
  const { overview } = useProviders();
  const choice = useChoice();
  const reachable = useIsReachable();
  const none = overview !== null && lacksProvider(overview, choice);
  const looksAgain = overview === null || none;

  useEffect(() => {
    if (reachable) void providers.load();
  }, [reachable]);

  useEffect(() => {
    if (!reachable || !looksAgain) return;
    const check = () => void providers.load();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [reachable, looksAgain]);

  return none;
}

function InterviewBar({ question }: { question: number }) {
  const skip = (act: () => void) => () => {
    act();
    focusComposer();
  };
  return (
    <div className="setup-bar" id="interview-bar" role="group" aria-label="Interview">
      <span>Question {question + 1} of {QUESTIONS.length}</span>
      <button className="link-button" data-action="skip-question" onClick={skip(interview.skipQuestion)}>Skip question</button>
      <button className="link-button" data-action="skip-interview" onClick={skip(interview.skipAll)}>Skip interview</button>
    </div>
  );
}

export const NoProvider = ({ action, onOpen }: { action: string; onOpen: () => void }) => (
  <div className="setup-bar" id="no-provider" role="status">
    <span>No provider set up</span>
    <button className="link-button" data-action="open-providers" onClick={onOpen}>{action}</button>
  </div>
);

interface Setup {
  noProvider: boolean;
  question: number | null;
}

export const useSetup = (botId: string): Setup => ({ noProvider: useNoProvider(), question: useQuestion(botId) });

export function SetupBars({ noProvider, question }: Setup) {
  return (
    <>
      {noProvider && <NoProvider action="Open Provider settings" onOpen={() => openSettings("providers")} />}
      {question !== null && <InterviewBar question={question} />}
    </>
  );
}
