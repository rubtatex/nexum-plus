import type { Flow } from '@nexumplus/core/api-types';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from '../src/api/client.ts';
import { useConfigFlow, type FormStep } from '../src/integrations/config-flow.ts';
import { parseDiscovery } from '../src/integrations/discovery.ts';

const step = (changes: Partial<FormStep> = {}): FormStep => ({
  id: 'f1',
  integration: 'virtual',
  type: 'form',
  step: 'name',
  title: 'Name',
  fields: [
    { key: 'name', label: 'Name', type: 'text', default: 'Box' },
    { key: 'port', label: 'Port', type: 'number', required: false },
    { key: 'secret', label: 'Secret', type: 'password', required: false },
    { key: 'lock', label: 'Lock', type: 'boolean' },
  ],
  errors: [],
  ...changes,
});

function setup() {
  const api = createApiClient();
  return {
    flow: useConfigFlow(api),
    start: vi.spyOn(api.flows, 'start').mockResolvedValue(step()),
    submit: vi.spyOn(api.flows, 'submit'),
    read: vi.spyOn(api.flows, 'read'),
    cancel: vi.spyOn(api.flows, 'cancel').mockResolvedValue(undefined),
  };
}

describe('configuration flow', () => {
  it('fills in the defaults and sends typed values, leaving out what is empty', async () => {
    const { flow, start, submit } = setup();
    await flow.start('virtual', 'demo_1');
    expect(start).toHaveBeenCalledWith({ integration: 'virtual', discovered: 'demo_1' });
    expect(flow.values.value).toEqual({ name: 'Box', port: '', secret: '', lock: false });

    flow.values.value.port = '80';
    submit.mockResolvedValue(step({ step: 'next', fields: [] }));
    await flow.submit();
    expect(submit).toHaveBeenCalledWith('f1', { step: 'name', values: { name: 'Box', port: 80, lock: false } });
    expect(flow.form.value?.step).toBe('next');
    expect(flow.values.value).toEqual({});
  });

  it('keeps what was typed when the step comes back with errors', async () => {
    const { flow, submit } = setup();
    await flow.start('virtual');
    flow.values.value.name = 'Taken';
    const errors = [
      { field: 'name', code: 'name_taken', message: 'Taken' },
      { field: 'gone', code: 'unknown_field', message: 'No such field' },
      { code: 'offline', message: 'Does not answer' },
    ];
    submit.mockResolvedValue(step({ errors }));
    await flow.submit();
    expect(flow.values.value.name).toBe('Taken');
    expect(flow.errorsByField.value.get('name')).toEqual(errors[0]);
    expect(flow.formErrors.value).toEqual([errors[1], errors[2]]);
  });

  it('deletes a flow left midway, but not one that is over', async () => {
    const { flow, submit, cancel } = setup();
    await flow.start('virtual');
    flow.cancel();
    expect(cancel).toHaveBeenCalledExactlyOnceWith('f1');

    await flow.start('virtual');
    submit.mockResolvedValue({ id: 'f1', integration: 'virtual', type: 'aborted', reason: 'none', message: '' });
    await flow.submit();
    flow.cancel();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('deletes a flow left before its first step arrived', async () => {
    const { flow, start, cancel } = setup();
    let answer: (value: Flow) => void = () => {};
    start.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const starting = flow.start('virtual');
    flow.cancel();
    answer(step());
    await starting;
    expect(flow.flow.value).toBeUndefined();
    expect(cancel).toHaveBeenCalledExactlyOnceWith('f1');
  });

  it('says nothing about a step that ends after leaving, and catches up with a step it missed', async () => {
    const { flow, submit, read } = setup();
    await flow.start('virtual');
    submit.mockRejectedValueOnce(new ApiError(409, 'wrong_step', ''));
    read.mockResolvedValue(step({ step: 'second' }));
    await flow.submit();
    expect(flow.form.value?.step).toBe('second');

    submit.mockRejectedValueOnce(new ApiError(502, 'flow_failed', ''));
    await expect(flow.submit()).rejects.toMatchObject({ code: 'flow_failed' });
    expect(flow.form.value?.step).toBe('second');

    submit.mockRejectedValueOnce(new ApiError(404, 'unknown_flow', ''));
    const leaving = flow.submit();
    flow.cancel();
    await expect(leaving).resolves.toBeUndefined();
  });
});

describe('discovery', () => {
  it('reads items, their claims and the state of the scanners from the flat topic', () => {
    expect(
      parseDiscovery({
        'scanner.demo': 'scanning',
        'scanner.bluetooth': 'failed',
        'item.demo_1.source': 'demo',
        'item.demo_1.name': 'Box',
        'item.demo_1.status': 'new',
        'item.demo_1.claim.virtual': false,
        // On its way out.
        'item.demo_2.claim.virtual': true,
      }),
    ).toEqual({
      scanning: true,
      failed: ['bluetooth'],
      items: [
        {
          id: 'demo_1',
          source: 'demo',
          name: 'Box',
          status: 'new',
          claims: [{ integration: 'virtual', enabled: false }],
        },
      ],
    });
    expect(parseDiscovery(undefined)).toEqual({ scanning: false, failed: [], items: [] });
  });
});
