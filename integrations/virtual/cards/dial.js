/**
 * The example of a custom card: the rotation of the virtual box, on a dial. It runs in the browser as it is,
 * without a build. What it must export, and what it is given, is in `@nexumplus/sdk/card`.
 *
 * @import { CardCommandError, CardContext, CardElement } from '@nexumplus/sdk/card'
 */

const CAPABILITY = 'rotation';
/** The needle goes that far on each side, in degrees. */
const SWEEP = 135;
const SEND_EVERY_MS = 100;

const TEMPLATE = `
  <style>
    :host { display: block; }
    label { display: grid; justify-items: center; gap: 8px; }
    svg { width: 128px; max-width: 100%; }
    circle { fill: none; stroke: var(--nexum-outline, currentColor); stroke-width: 4; }
    line { stroke: var(--nexum-accent, currentColor); stroke-width: 6; stroke-linecap: round; }
    input { width: 100%; accent-color: var(--nexum-accent, auto); }
    p { margin: 0; min-height: 1.5em; text-align: center; color: var(--nexum-muted, inherit); }
  </style>
  <label>
    <span></span>
    <svg viewBox="-50 -50 100 100" aria-hidden="true">
      <circle r="44"></circle>
      <line y1="0" y2="-34"></line>
    </svg>
    <output></output>
    <input type="range">
  </label>
  <p role="status"></p>
`;

/**
 * Not registered here: the interface does it, under a name of its own.
 *
 * @implements {CardElement}
 */
export default class DialCard extends HTMLElement {
  /** @type {CardContext | undefined} */
  #context;
  /** What was asked and is not reported yet. @type {number | undefined} */
  #asked;
  #error = '';
  #lastSentAt = -Infinity;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #timer;
  #root = this.attachShadow({ mode: 'open' });

  constructor() {
    super();
    // Never put a text of the device, of a user or of the config in markup: use textContent, as below.
    this.#root.innerHTML = TEMPLATE;
    this.#input.addEventListener('input', () => this.#ask(this.#input.valueAsNumber));
  }

  /** @param {CardContext} context */
  set context(context) {
    this.#context = context;
    this.#draw();
  }

  /** The dashboard was left, or is being rearranged: nothing may leave later on its own. */
  disconnectedCallback() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#asked = undefined;
  }

  get #input() {
    return /** @type {HTMLInputElement} */ (this.#root.querySelector('input'));
  }

  #draw() {
    if (!this.#context) return;
    const { device, state, access, config, translate } = this.#context;
    const capability = device.capabilities.find(({ key }) => key === CAPABILITY);
    // The interface then shows the plain card of the device.
    if (capability?.kind !== 'level') throw new Error(`${device.id} has no ${CAPABILITY}`);
    const { min, max, step, unit = '', name } = capability;
    const { refusal = 'forbidden', max: highest = null } = access[CAPABILITY] ?? {};
    const reported = state[`capability.${CAPABILITY}`];
    const value = this.#asked ?? (typeof reported === 'number' ? reported : null);

    this.#text('span', name);
    this.#text('output', value === null ? '–' : `${value} ${unit}`.trim());
    const line = /** @type {SVGLineElement} */ (this.#root.querySelector('line'));
    line.setAttribute('transform', `rotate(${((value ?? 0) / max) * SWEEP})`);
    // The config is written by whoever composes the dashboard: only take from it what is understood.
    line.style.stroke = typeof config.color === 'string' && /^#[0-9a-f]{6}$/i.test(config.color) ? config.color : '';

    const input = this.#input;
    const reach = highest ?? max;
    Object.assign(input, { min: Math.max(min, -reach), max: reach, step, disabled: refusal !== null || !state.available });
    input.value = String(value ?? 0);
    this.#text('p', this.#error || (refusal !== null ? translate('Not allowed') : state.available ? '' : translate('Unreachable')));
  }

  /** @param {number} value */
  #ask(value) {
    this.#asked = value;
    this.#error = '';
    this.#draw();
    // The first value leaves at once, then the latest one ten times a second.
    this.#timer ??= setTimeout(() => this.#send(), Math.max(0, this.#lastSentAt + SEND_EVERY_MS - performance.now()));
  }

  async #send() {
    this.#timer = undefined;
    const value = this.#asked;
    if (value === undefined || !this.#context) return;
    this.#lastSentAt = performance.now();
    try {
      await this.#context.send({ capability: CAPABILITY, value });
    } catch (error) {
      const { code, message } = /** @type {CardCommandError} */ (error);
      if (code !== 'cancelled') this.#error = message;
    }
    // From now on, what the device reports.
    if (this.#asked === value) this.#asked = undefined;
    this.#draw();
  }

  /**
   * @param {string} selector
   * @param {string} text
   */
  #text(selector, text) {
    const element = this.#root.querySelector(selector);
    if (element && element.textContent !== text) element.textContent = text;
  }
}
