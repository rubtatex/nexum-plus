/**
 * What the module of a custom card is written against. Types only: the module runs in the browser and cannot
 * import anything from here.
 *
 * The module is one JavaScript file whose default export is a class extending `HTMLElement` that implements
 * `CardElement`. The interface registers it, under a tag of its choice, and creates one element per card shown.
 * It also sets on the element the colours `--nexum-accent`, `--nexum-muted`, `--nexum-outline` and `--nexum-raised`,
 * as CSS custom properties. The font and the text colour are inherited.
 *
 * The guide is the part "Cards" of `integrations/README.md`, and `integrations/virtual/cards/dial.js` the example.
 */
import type { Attribute, Capability, CapabilityValue, DeviceInfo } from './device.ts';
import type { JsonObject } from './json.ts';

/** What the class must implement, besides being an `HTMLElement` whose constructor takes nothing. */
export interface CardElement {
  /**
   * Set before the element is first put in the page, then each time anything in it changes, by a new object.
   * What did not change inside is the same object as before, so `===` tells what to draw again. It may be set
   * while the element is out of the page. Throwing here replaces the card by the plain card of the device.
   */
  context: CardContext;
}

/** Everything a card is given. It must rely on nothing else of the page, whose content changes at any time. */
export interface CardContext {
  readonly device: CardDevice;
  readonly state: CardState;
  /** By capability key. What the caller may do changes live, and so does this. */
  readonly access: Readonly<Record<string, CardAccess>>;
  /** What the dashboard keeps for this card. Empty when nothing was chosen. Anyone may have written it: check it. */
  readonly config: Readonly<JsonObject>;
  /** Two lower case letters. */
  readonly language: string;
  /**
   * Says a text of the integration in `language`, from its translation files; the English text when it has none.
   * What `device` holds is already translated.
   */
  readonly translate: (english: string) => string;
  /**
   * Drives the device of the card, exactly as the controls of the interface do: same rights, limits, general stop,
   * and confirmation asked to the user where there is one. Resolves once the command has left. Rejects with a
   * `CardCommandError`, which the interface does not show: the card does. While something is dragged, call it at
   * most every 100 ms: for each capability, only the latest value waiting is sent.
   */
  readonly send: (command: CardCommand) => Promise<CardCommandResult>;
}

/** The description of the device, in the chosen language, except its name which is that of the user. */
export interface CardDevice {
  readonly id: string;
  readonly name: string;
  readonly info: Readonly<DeviceInfo>;
  readonly attributes: readonly Attribute[];
  /** With the safe values and sensitivities in force. */
  readonly capabilities: readonly Capability[];
}

/**
 * The live topic `device/<id>`, whole: `available`, `attribute.<key>`, `capability.<key>`, `limit.<key>.max`,
 * `pattern.<key>`… A value nobody knows is null, as all of them are while the device is not available. An action has none.
 */
export type CardState = Readonly<Record<string, string | number | boolean | null>>;

export interface CardAccess {
  /** Null: the caller may drive it. Otherwise show it, disabled. */
  readonly refusal: 'forbidden' | 'device_not_allowed' | 'sensitivity_too_high' | null;
  /** The highest value the caller would get; null when it is not a number. */
  readonly max: number | null;
  /** Whose ceiling `max` is; null when it is not a number. */
  readonly maxFrom: 'device' | 'account' | 'token' | null;
}

export interface CardCommand {
  capability: string;
  /** Absent for an action. */
  value?: CapabilityValue;
  /** For a position, or an action that has a duration. */
  durationMs?: number;
}

export interface CardCommandResult {
  readonly requested: CapabilityValue;
  /** After limits. */
  readonly applied: CapabilityValue;
  readonly limited: boolean;
  readonly limitedBy: 'device' | 'account' | 'token' | null;
  readonly durationMs: number | null;
  /** `ramping`: rising to `applied`. `superseded`: a later command replaced it before it left. */
  readonly delivery: 'confirmed' | 'sent' | 'ramping' | 'superseded';
}

export interface CardCommandError extends Error {
  /**
   * The code of the API, such as `device_unavailable` or `general_stop_active`; `cancelled` when the user did not
   * confirm; `disconnected` when the server could not be reached.
   */
  readonly code: string;
  /** In the chosen language, ready to be shown. */
  readonly message: string;
}
