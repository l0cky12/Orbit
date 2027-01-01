import type { Server } from 'node:http';
import { addRoutes, HttpError, ok, param, type Route } from '../../http.js';
import { SlackTriggerChange, SlackTriggerDraft } from '../../triggers/slack-triggers.js';
import { SetDelivery, type SlackApps } from './apps.js';
import { ConnectWorkspace } from './workspaces.js';

function removed(found: boolean, what: string) {
  if (!found) throw new HttpError(404, `there is no such ${what}`);
  return ok({ removed: true });
}

const routes = (slack: SlackApps, onDisconnect: () => void): Route[] => [
  ['GET', '/v1/slack', () => ok(slack.overview())],
  ['POST', '/v1/slack/workspaces', async (request) => ok(await slack.connect(await request.body(ConnectWorkspace)), 201)],
  ['DELETE', '/v1/slack/workspaces/:team', async (request) => {
    const result = removed(await slack.remove(param(request, 'team')), 'Slack workspace');
    if (!slack.overview().workspaces.length) onDisconnect();
    return result;
  }],
  ['PUT', '/v1/slack/workspaces/:team/delivery', async (request) => ok(await slack.setDelivery(param(request, 'team'), await request.body(SetDelivery)))],
  ['POST', '/v1/slack/triggers', async (request) => ok(slack.addTrigger(await request.body(SlackTriggerDraft)), 201)],
  ['PATCH', '/v1/slack/triggers/:id', async (request) => ok(slack.updateTrigger(param(request, 'id'), await request.body(SlackTriggerChange)))],
  ['DELETE', '/v1/slack/triggers/:id', (request) => removed(slack.removeTrigger(param(request, 'id')), 'Slack trigger')],
];

export const addSlackRoutes = (server: Server, slack: SlackApps, onDisconnect: () => void) => addRoutes(server, routes(slack, onDisconnect));
