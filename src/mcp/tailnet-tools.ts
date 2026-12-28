import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { checkBeforeSend } from '../mcp.js';
import { picked, tool, type Service } from './services.js';
import type { Tailnets } from './tailnets.js';

const Host = z.string().min(1).max(253).describe('The name, the DNS name or the address of a device, from status.');
const tailnet = z.string().max(320).optional().describe('The tailnet, the login or the ID of an account, from status. Leave it out for the default account.');

const Device = z.object({ name: z.string(), dnsName: z.string(), addresses: z.array(z.string()), os: z.string(), online: z.boolean(), lastSeen: z.string().optional() });
const Status = z.object({ magicDNS: z.boolean(), health: z.array(z.string()), self: Device, devices: z.array(Device) });
const Reached = z.object({ device: Device, port: z.number().optional(), reachable: z.boolean(), latencyMs: z.number().optional(), path: z.string().optional(), error: z.string().optional() });
const Records = z.object({ name: z.string(), type: z.string(), code: z.string(), answers: z.array(z.string()) });

/** `check_host` and `ping` run on the device of Skydocked, so they reach only what the tailnet lets it reach. */
export function tailnetService(tailnets: Tailnets, setDefault: (id: string) => void): Service {
  const asks = <Input extends z.ZodObject<{ tailnet: typeof tailnet }>>(name: string, description: string, input: Input, answer: z.ZodObject) =>
    tool(name, description, input, async ({ tailnet: account, ...params }: { tailnet?: string | undefined }, signal) => {
      const asked = await tailnets.ask(account, name, params, signal);
      return { account: asked.login, tailnet: asked.tailnet, ...picked('Tailscale', answer, asked.answer) };
    });
  const accounts = () => tailnets.view().map((account, index) => ({ ...account, isDefault: index === 0 }));
  const status = asks('status', 'Shows the devices in a tailnet, the device of Skydocked in it, and the Tailscale accounts that are connected.', z.object({ tailnet }), Status);
  return {
    check: (signal) => tailnets.ready(signal),
    tools: [
      { ...status, run: async (input, signal) => ({ ...((await status.run(input, signal)) as object), accounts: accounts() }) },
      asks('check_host', 'Says whether Skydocked can reach a device in a tailnet, and optionally whether a TCP port on it is open.', z.object({ host: Host, port: z.number().int().min(1).max(65_535).optional(), tailnet }), Reached),
      asks('dns_query', 'Looks up a name with the DNS of a tailnet.', z.object({ name: z.string().min(1).max(253), type: z.enum(['A', 'AAAA', 'CNAME', 'MX', 'NS', 'PTR', 'SRV', 'TXT']).default('A'), tailnet }), Records),
      asks('ping', 'Pings a device in a tailnet, and shows the time and the path that the packets take.', z.object({ host: Host, tailnet }), Reached),
      tool(
        'add_tailnet',
        'Opens the Tailscale sign-in page in the browser of the person at this computer, to connect one more account. They finish it there.',
        z.object({}),
        async (_, signal) => {
          checkBeforeSend();
          const attempt = randomUUID();
          const cancel = () => tailnets.cancelSignIn(attempt);
          signal.addEventListener('abort', cancel, { once: true });
          await tailnets.signIn(undefined, attempt).finally(() => signal.removeEventListener('abort', cancel));
          return { opened: true, next: 'The person signs in on the page that opened. After that, status lists the new account.' };
        },
        false,
      ),
      tool(
        'set_default',
        'Changes which Tailscale account the other tools use when they get no tailnet.',
        z.object({ tailnet: tailnet.unwrap() }),
        async ({ tailnet: account }) => {
          checkBeforeSend();
          setDefault(tailnets.find(account).id);
          return { accounts: accounts() };
        },
        false,
      ),
    ],
  };
}
