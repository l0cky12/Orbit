import { useEffect } from "react";
import { currentOf } from "../../core/providers/catalog";
import { QUESTIONS } from "../../core/interview";
import { isNative } from "../../native/bridge";
import { useDesktopStatus } from "../../native/desktop";
import { focusComposer } from "../../ui/actions";
import { interview, useQuestion } from "../../ui/interview";
import { chooseModel, providers, useChoice, useProviders } from "../../ui/models";
import { hasChief } from "../../ui/session";
import { openSettings } from "../dialogs/settings";
import { firstModelOf, lacksProvider, readinessOf } from "./readiness";

function useNoProvider(): boolean {
  const { overview } = useProviders();
  const agentd = useDesktopStatus()?.agentd.state;
  const reachable = !isNative || agentd === "connected";
  const choice = useChoice();
  const none = overview !== null && lacksProvider(overview);

  useEffect(() => {
    if (reachable) void providers.load();
  }, [reachable]);

  /* Somebody can sign in or start a provider outside Orbit. */
  useEffect(() => {
    if (!none) return;
    const check = () => void providers.load();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [none]);

  /* A new Orbit uses a signed-in CLI, because the provider that agentd starts with has no key yet. */
  useEffect(() => {
    if (!isNative || !overview || choice || !hasChief()) return;
    const current = currentOf(choice, overview);
    if (current && readinessOf(current.provider, overview).state === "ready") return;
    const model = overview.cli.flatMap((cli) => firstModelOf(cli, overview) ?? [])[0];
    if (model) chooseModel(model, null);
  }, [overview, choice]);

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

interface Setup {
  noProvider: boolean;
  question: number | null;
}

export const useSetup = (botId: string): Setup => ({ noProvider: useNoProvider(), question: useQuestion(botId) });

export function SetupBars({ noProvider, question }: Setup) {
  return (
    <>
      {noProvider && (
        <div className="setup-bar" id="no-provider" role="status">
          <span>No provider set up</span>
          <button className="link-button" data-action="open-providers" onClick={() => openSettings("providers")}>Open Provider settings</button>
        </div>
      )}
      {question !== null && <InterviewBar question={question} />}
    </>
  );
}
