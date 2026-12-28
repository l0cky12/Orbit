import { join } from 'node:path';
import { Attachments } from '../src/attachments.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { Engine } from '../src/engine.js';
import { EventLog } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import { McpServers } from '../src/mcp.js';
import { MemoryStore } from '../src/memory.js';
import { Routines, type Routine, type RunOutcome } from '../src/routines/routines.js';
import { Secrets } from '../src/secrets.js';
import { SkillStore } from '../src/skills/skills.js';
import { builtInTools, ToolRegistry } from '../src/tools.js';
import { Workspace } from '../src/workspace.js';
import { makeHome, onFileFinished, until } from './helpers.js';

export function makeClockRig() {
  const home = makeHome();
  const config = loadConfig(home.path);
  const db = openDatabase(join(home.path, 'agentd.sqlite'));
  const secrets = new Secrets({ DEMO: 'Secret/Zone' });
  const log = new EventLog(db, secrets);
  const logged: string[] = [];
  const logger = { info: (message: string) => void logged.push(message), error: (_message: string, fields?: Record<string, unknown>) => void logged.push(String(fields?.error)) };
  const memory = new MemoryStore(db, secrets, config.memoryTokenBudget);
  const skills = new SkillStore(config.home, secrets);
  const provider = new FakeProvider();
  const workspace = new Workspace(config.workspace);
  const tools = new ToolRegistry(
    builtInTools({ config, workspace, secrets, memory, skills, availableSkills: skills, canRunCommands: false }),
    new McpServers({ config, secrets, log: logger, wasApproved: () => false }),
  );
  const engine = new Engine({ log, tools, memory, skills, secrets, providers: { configured: 'fake', resolve: () => provider }, sharing: { refused: () => null, holdsGoogleData: () => false }, attachments: new Attachments(workspace), limits: config, logger });
  onFileFinished(async () => {
    await engine.stop();
    db.close();
  });
  const open = (known = secrets) => new Routines({ db, engine, secrets: known, logger });
  const routines = open();
  const latest = (routine: Routine, outcome: RunOutcome) =>
    until(`a run that is ${outcome}`, () => {
      const [run] = routines.runs(routine.id);
      return run?.outcome === outcome && run;
    });
  const slots = (routine: Routine) => routines.runs(routine.id).map((run) => run.scheduledFor);
  return { log, db, secrets, provider, engine, routines, open, latest, slots, logged };
}
