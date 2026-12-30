/**
 * The visual identity: this file, `theme.css`, `icons.ts`, `BrandWordmark.vue` and `logo.svg`.
 *
 * The dark theme is the designed one. The light theme only follows it.
 */
const button = { primary: '#00BD7E', 'on-primary': '#08231A' };

/** Reserved for the general stop and destructive actions. Form errors use `error`, which is amber. */
const danger = { danger: '#C8232C', 'on-danger': '#FFFFFF' };

export const brand = {
  name: 'Nexum+',
  colors: {
    dark: {
      ...button,
      ...danger,
      background: '#171717',
      surface: '#212121',
      /** Controls and menus, one step above cards. */
      raised: '#2C2C2C',
      'on-raised': '#FFFFFF',
      /** Neutral hover and selection. */
      'surface-variant': '#3D3D3D',
      'on-surface-variant': '#FFFFFF',
      /** The knob of a switch that is off. */
      'surface-bright': '#B4B4B4',
      outline: '#4A4A4A',
      secondary: '#DADADA',
      muted: '#B4B4B4',
      /** Green for text and icons. */
      accent: '#3DDBA4',
      /** Behind the current navigation entry, whose text is `accent`. */
      selected: '#173A2E',
      success: '#3DDBA4',
      warning: '#F2A93B',
      error: '#F2A93B',
      /** Behind the notice of the general stop, whose border is `danger`. */
      stopped: '#3A1518',
      'on-stopped': '#FFFFFF',
    },
    light: {
      ...button,
      ...danger,
      background: '#F3F5F4',
      surface: '#FFFFFF',
      raised: '#E6EAE8',
      'on-raised': '#171717',
      'surface-variant': '#D3D9D6',
      'on-surface-variant': '#171717',
      'surface-bright': '#FFFFFF',
      outline: '#8A928E',
      secondary: '#3A3F3D',
      muted: '#59605D',
      accent: '#00694A',
      selected: '#D3F2E6',
      success: '#00694A',
      warning: '#8A5200',
      error: '#8A5200',
      stopped: '#FBE6E7',
      'on-stopped': '#171717',
    },
  },
} as const;
