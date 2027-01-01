/** Saves a text on the machine of whoever looks. */
export function downloadText(name: string, text: string): void {
  const address = URL.createObjectURL(new Blob([text], { type: 'text/yaml' }));
  const link = document.createElement('a');
  link.href = address;
  link.download = name;
  link.click();
  // Some browsers read it a little later.
  setTimeout(() => URL.revokeObjectURL(address), 10_000);
}

/** Copies what an element shows. Over HTTP, browsers only offer the old way. */
export async function copyText(text: string, element: HTMLElement | null): Promise<boolean> {
  if (window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  if (!element) return false;
  getSelection()?.selectAllChildren(element);
  return document.execCommand('copy');
}

export class NotText extends Error {}

/** A file as a text. The server says the rest. */
export async function readTextFile(file: Blob, maxBytes: number): Promise<string> {
  if (file.size > maxBytes) throw new NotText('text_too_long');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new NotText('not_a_text');
  }
}
