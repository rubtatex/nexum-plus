/** The pages under "Settings", in its order, and who each is for: with a list, whoever holds one of them. */
export const SETTINGS_PAGES = [
  { name: 'integrations', access: 'integrations.manage' },
  { name: 'audio', access: ['system.manage', 'devices.configure'] },
  { name: 'users', access: 'users.manage' },
  { name: 'system', access: 'system.view' },
] as const;
