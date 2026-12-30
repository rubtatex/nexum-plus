import { defineIntegration, keepConnected } from '@nexumplus/sdk';
import { parseEntry } from './entry.ts';
import { ButtplugFlow } from './flow.ts';
import { ServerLink } from './server-link.ts';

/** One entry is one Intiface: a device for the server itself, and one for each toy it ever had. */
export default defineIntegration({
  createFlow: (context) => new ButtplugFlow(context),
  parseEntry,
  setup: (context) => {
    const link = new ServerLink(context);
    let lastProblem = '';
    void keepConnected({
      signal: context.signal,
      // People start Intiface when they need it, and then look at Nexum+.
      maxDelayMs: 10_000,
      connect: async (signal) => {
        const client = await link.connect(signal);
        lastProblem = '';
        return client;
      },
      onError: (error) => {
        const problem = String(error);
        if (problem !== lastProblem) context.log.warn({ err: error }, 'Intiface unreachable');
        lastProblem = problem;
      },
    });
    return () => link.close();
  },
});
