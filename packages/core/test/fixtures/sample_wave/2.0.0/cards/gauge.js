/** @import { CardContext, CardElement } from '@nexumplus/sdk/card' */

/** @implements {CardElement} */
export default class GaugeCard extends HTMLElement {
  /** @type {HTMLMeterElement} */
  #meter = document.createElement('meter');

  constructor() {
    super();
    this.#meter.max = 10;
    this.#meter.style.width = '100%';
    this.attachShadow({ mode: 'open' }).append(this.#meter);
  }

  /** @param {CardContext} context */
  set context(context) {
    this.#meter.value = Number(context.state['capability.strength'] ?? 0);
  }
}
