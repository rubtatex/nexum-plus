/**
 * The first version of a community integration that only exists to try the store: one simulated device. Written as it is
 * delivered, in one file that imports nothing the server does not have.
 */

/** What a bundled copy of the SDK brings: the server recognises it by its name and its code. */
class CommandRefusal extends Error {
  name = 'CommandRefusal';
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const describe = (id, name) => ({
  key: `${id}:wave`,
  name,
  info: { manufacturer: 'Nexum samples', model: 'Wave', firmware: '1.0.0' },
  attributes: [{ key: 'commands', name: 'Commands received', role: 'other', kind: 'number' }],
  capabilities: [
    {
      key: 'strength',
      name: 'Strength',
      kind: 'level',
      role: 'vibration',
      sensitivity: 'low',
      min: 0,
      max: 10,
      step: 1,
      safeValue: 0,
    },
    { key: 'light', name: 'Light', kind: 'toggle', role: 'light', sensitivity: 'none', safeValue: false },
    { key: 'button', name: 'Jammed button', kind: 'action', role: 'other', sensitivity: 'none', safeValue: null },
  ],
});

export default {
  createFlow: () => ({
    start: () => ({
      type: 'form',
      step: 'name',
      title: 'Name the sample',
      fields: [{ key: 'name', label: 'Name', type: 'text', default: 'Sample wave', minLength: 1, maxLength: 64, pattern: '\\S' }],
    }),
    submit: (_step, { name }) => ({ type: 'create', title: String(name).trim(), data: { name: String(name).trim() } }),
  }),

  parseEntry: ({ name }) => {
    if (typeof name !== 'string') throw new Error('Not the data of a sample');
    return { name };
  },

  setup: ({ id, data, addDevice }) => {
    let commands = 0;
    const device = addDevice(describe(id, data.name), {
      send: async ({ capability }) => {
        if (capability === 'button') throw new CommandRefusal('jammed', 'The button is jammed');
        commands += 1;
        device.report({ attributes: { commands } });
        return 'confirmed';
      },
    });
    device.setAvailable({ attributes: { commands } });
  },
};
