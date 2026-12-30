/** The second version: "Strength" is called "Intensity", there is a speed, the button works, and there is a card. */
const describe = (id, name) => ({
  key: `${id}:wave`,
  name,
  info: { manufacturer: 'Nexum samples', model: 'Wave', firmware: '2.0.0' },
  attributes: [{ key: 'commands', name: 'Commands received', role: 'other', kind: 'number' }],
  capabilities: [
    {
      key: 'strength',
      name: 'Intensity',
      kind: 'level',
      role: 'vibration',
      sensitivity: 'low',
      min: 0,
      max: 10,
      step: 1,
      safeValue: 0,
    },
    { key: 'speed', name: 'Speed', kind: 'number', role: 'speed', sensitivity: 'none', min: 1, max: 5, step: 1, safeValue: null },
    { key: 'light', name: 'Light', kind: 'toggle', role: 'light', sensitivity: 'none', safeValue: false },
    { key: 'button', name: 'Button', kind: 'action', role: 'other', sensitivity: 'none', safeValue: null },
  ],
  cards: [{ type: 'custom', key: 'gauge' }],
});

export default {
  createFlow: () => ({
    start: () => ({
      type: 'form',
      step: 'name',
      title: 'Name the sample',
      fields: [{ key: 'name', label: 'Name', type: 'text', default: 'Sample wave', minLength: 1, maxLength: 64, pattern: '\\S' }],
    }),
    submit: (_step, { name }) => ({ type: 'create', title: String(name).trim(), data: { label: String(name).trim() } }),
  }),

  /** What the first version called `name` is now `label`. */
  parseEntry: ({ label, name }) => {
    const text = label ?? name;
    if (typeof text !== 'string') throw new Error('Not the data of a sample');
    return { label: text };
  },

  setup: ({ id, data, addDevice, saveData }) => {
    // The first version cannot read this: going back needs what the entry had before.
    saveData({ label: data.label });
    let commands = 0;
    const device = addDevice(describe(id, data.label), {
      send: async () => {
        commands += 1;
        device.report({ attributes: { commands } });
        return 'confirmed';
      },
    });
    device.setAvailable({ attributes: { commands }, capabilities: { speed: 3 } });
  },
};
