import type { CardElement } from '@nexumplus/sdk/card';

export type CardClass = new () => HTMLElement & CardElement;

const importModule = (address: string) => import(/* @vite-ignore */ address) as Promise<{ default?: unknown }>;

/** The classes of custom cards, by the address of their module: each is imported and registered once. */
export class CardModules {
  readonly #import: (address: string) => Promise<{ default?: unknown }>;
  readonly #classes = new Map<string, Promise<CardClass>>();

  constructor(importer = importModule) {
    this.#import = importer;
  }

  /** Rejects when it cannot be imported or is no element. Asked again, it then tries again. */
  load(address: string): Promise<CardClass> {
    let loading = this.#classes.get(address);
    if (!loading) {
      loading = this.#register(address);
      this.#classes.set(address, loading);
      loading.catch(() => this.#classes.delete(address));
    }
    return loading;
  }

  async #register(address: string): Promise<CardClass> {
    const { default: card } = await this.#import(address);
    if (typeof card !== 'function' || !(card.prototype instanceof HTMLElement)) {
      throw new TypeError(`${address} does not export a class extending HTMLElement`);
    }
    customElements.define(nextTag(), card as CardClass);
    return card as CardClass;
  }
}

/** Nobody else uses these names, and a class keeps its own until the page is closed. */
let registered = 0;
const nextTag = () => `nexum-card-${(registered += 1)}`;

export const cardModules = new CardModules();
