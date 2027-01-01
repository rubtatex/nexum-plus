import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { Accounts } from '../access/accounts.ts';
import type { Audio } from '../audio/audio.ts';
import type { Automations } from '../automations/automations.ts';
import type { Blueprints } from '../blueprints/blueprints.ts';
import type { Dashboards } from '../dashboards/dashboards.ts';
import type { Commands } from '../devices/commands.ts';
import type { DeviceRegistry } from '../devices/registry.ts';
import type { Discovery } from '../discovery/discovery.ts';
import type { History } from '../history/history.ts';
import type { IntegrationCards } from '../integrations/cards.ts';
import type { Flows } from '../integrations/flows.ts';
import type { IntegrationManager } from '../integrations/manager.ts';
import type { IntegrationTranslations } from '../integrations/translations.ts';
import type { GeneralStop } from '../safety/general-stop.ts';
import type { StateStore } from '../state/state-store.ts';
import type { Store } from '../store/store.ts';
import type { NetworkName } from '../system/network-name.ts';
import type { Settings } from '../system/settings.ts';
import type { ServerUpdate } from '../update/update.ts';

/** Fastify instance whose handlers are typed from the TypeBox schemas of their route. */
export type App = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  TypeBoxTypeProvider
>;

/** What routes may use. */
export interface ApiContext {
  accounts: Accounts;
  state: StateStore;
  settings: Settings;
  networkName: NetworkName;
  devices: DeviceRegistry;
  commands: Commands;
  generalStop: GeneralStop;
  integrations: IntegrationManager;
  cards: IntegrationCards;
  dashboards: Dashboards;
  automations: Automations;
  blueprints: Blueprints;
  audio: Audio;
  translations: IntegrationTranslations;
  flows: Flows;
  store: Store;
  discovery: Discovery;
  history: History;
  update: ServerUpdate;
}
