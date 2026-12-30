import type { Device, IntegrationTranslations } from '@nexumplus/core/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client.ts';
import type { FormStep } from '../src/integrations/config-flow.ts';
import { createTranslator, translateDevice, translateForm } from '../src/integrations/translate.ts';
import { i18n } from '../src/plugins/i18n.ts';
import { useDevicesStore } from '../src/stores/devices.ts';
import { useIntegrationsStore } from '../src/stores/integrations.ts';
import { useTranslationsStore } from '../src/stores/translations.ts';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeDevice, installFakes, removeFakes, signIn } from './live-setup.ts';

const FRENCH = {
  Mode: 'Mode',
  Pulse: 'Impulsions',
  Outputs: 'Sorties',
  Battery: 'Batterie',
  'Channel {letter}': 'Canal {letter}',
  'Channel A': 'Canal principal',
  'Port {path} (busy)': 'Port {path} (occupé)',
};
const french = createTranslator(FRENCH);

const DEVICE: Device = fakeDevice('box', {
  name: 'Pulse',
  attributes: [{ key: 'battery', name: 'Battery', kind: 'number', role: 'battery' }],
  capabilities: [
    {
      key: 'mode',
      name: 'Mode',
      group: 'Outputs',
      kind: 'choice',
      role: 'mode',
      sensitivity: 'low',
      safeValue: null,
      options: [{ value: 'pulse', label: 'Pulse' }, { value: 'other', label: 'Other' }],
    },
  ],
});

describe('The texts of an integration', () => {
  it('are found whole, then by those with something in braces, and stay in English otherwise', () => {
    expect(french.text('Channel A')).toBe('Canal principal');
    expect(french.text('Channel B')).toBe('Canal B');
    expect(french.text('Port COM3 (busy)')).toBe('Port COM3 (occupé)');
    expect(french.text('Channel ')).toBe('Channel ');
    expect(french.text('My Channel B')).toBe('My Channel B');
    expect(french.text('toString')).toBe('toString');
    expect(french.has('Battery')).toBe(true);
    expect(french.has('Unknown')).toBe(false);
  });

  it('are replaced in a device, whose name is the one of the user', () => {
    const { name, attributes, capabilities } = translateDevice(DEVICE, french);
    expect(name).toBe('Pulse');
    expect(attributes[0]!.name).toBe('Batterie');
    expect(capabilities[0]).toMatchObject({
      group: 'Sorties',
      options: [{ value: 'pulse', label: 'Impulsions' }, { value: 'other', label: 'Other' }],
    });
  });

  it('are replaced in a form, except its errors', () => {
    const form: FormStep = {
      id: 'f1',
      integration: 'virtual',
      type: 'form',
      step: 'mode',
      title: 'Mode',
      description: 'Outputs',
      fields: [{ key: 'mode', label: 'Battery', type: 'choice', options: [{ value: 'pulse', label: 'Pulse' }] }],
      errors: [{ code: 'x', message: 'Pulse' }],
    };
    expect(translateForm(form, french)).toMatchObject({
      title: 'Mode',
      description: 'Sorties',
      fields: [{ label: 'Batterie', options: [{ label: 'Impulsions' }] }],
      errors: [{ message: 'Pulse' }],
    });
  });
});

describe('translations store', () => {
  beforeEach(installFakes);
  afterEach(() => {
    i18n.global.locale.value = 'en';
    removeFakes();
  });

  it('follows the language, in what is already on screen', async () => {
    const session = signIn('devices.view', 'integrations.manage');
    vi.spyOn(session.api.devices, 'list').mockResolvedValue([DEVICE]);
    vi.spyOn(session.api.entries, 'list').mockResolvedValue([]);
    vi.spyOn(session.api.integrations, 'list').mockResolvedValue([
      {
        id: 'virtual',
        name: 'Battery',
        description: null,
        version: '1.0.0',
        official: true,
        enabled: true,
        error: null,
        entries: 0,
      },
    ]);
    const answers: Record<string, IntegrationTranslations> = { fr: { virtual: FRENCH }, de: {} };
    const read = vi.spyOn(session.api.translations, 'read').mockImplementation(async (language) => answers[language]!);
    const devices = useDevicesStore();
    const integrations = useIntegrationsStore();
    await integrations.load();
    FakeSocket.last.open();
    FakeSocket.last.receive({ type: 'snapshot', topic: 'devices', state: { 'box.name': 'Pulse' } });
    await flushPromises();
    const attribute = () => devices.list[0]?.attributes[0]?.name;
    expect(attribute()).toBe('Battery');
    expect(read).not.toHaveBeenCalled();

    i18n.global.locale.value = 'fr';
    await flushPromises();
    expect(read).toHaveBeenCalledExactlyOnceWith('fr');
    expect(attribute()).toBe('Batterie');
    expect(integrations.nameOf('virtual')).toBe('Batterie');

    i18n.global.locale.value = 'de';
    await flushPromises();
    expect(attribute()).toBe('Battery');
  });

  it('stays in English without an answer, and asks again once the server is back', async () => {
    i18n.global.locale.value = 'fr';
    const session = signIn('devices.view');
    const read = vi.spyOn(session.api.translations, 'read').mockRejectedValueOnce(new ApiError(0, 'unreachable', ''));
    const translations = useTranslationsStore();
    await flushPromises();
    expect(translations.of('virtual').text('Battery')).toBe('Battery');

    read.mockResolvedValue({ virtual: FRENCH });
    FakeSocket.last.open();
    await flushPromises();
    expect(translations.of('virtual').text('Battery')).toBe('Batterie');
    expect(read).toHaveBeenCalledTimes(2);
  });
});
