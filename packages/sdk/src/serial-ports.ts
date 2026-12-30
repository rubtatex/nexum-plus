import type { Option } from './device.ts';
import type { SerialPortInfo, SerialPortReference } from './transports.ts';

/** What to keep of a port, to give back to `open` later. */
export function toPortReference({ path, vendorId, productId, serialNumber }: SerialPortInfo): SerialPortReference {
  return {
    path,
    ...(vendorId !== undefined && { vendorId }),
    ...(productId !== undefined && { productId }),
    ...(serialNumber !== undefined && { serialNumber }),
  };
}

/**
 * The port meant by a reference, or undefined when it is not there. By serial number when there is one;
 * otherwise the same model on the same path, or the only port of that model.
 */
export function findPort<Port extends SerialPortReference>(
  ports: readonly Port[],
  wanted: string | SerialPortReference,
): Port | undefined {
  if (typeof wanted === 'string') return ports.find(({ path }) => path === wanted);
  const { path, vendorId, productId, serialNumber } = wanted;
  const candidates = ports.filter(
    (port) =>
      port.vendorId === vendorId &&
      port.productId === productId &&
      (serialNumber === undefined || port.serialNumber === serialNumber),
  );
  const samePath = candidates.find((port) => port.path === path);
  // Two boards of one model, or two ports that are not on USB: only the path tells them apart.
  return samePath ?? (vendorId !== undefined && candidates.length === 1 ? candidates[0] : undefined);
}

/** Options of a `choice` field: the free ports, by path. */
export function toPortOptions(ports: readonly SerialPortInfo[]): Option[] {
  return ports
    .filter(({ isFree }) => isFree)
    .map(({ path, manufacturer }) => ({
      value: path,
      label: (manufacturer ? `${path} – ${manufacturer}` : path).slice(0, 128),
    }));
}
