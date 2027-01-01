import '@fortawesome/fontawesome-svg-core/styles.css';
import { config, library, type IconDefinition } from '@fortawesome/fontawesome-svg-core';
import {
  faArrowDown,
  faArrowLeft,
  faArrowRight,
  faArrowRightFromBracket,
  faArrowsLeftRight,
  faArrowsRotate,
  faArrowUp,
  faBan,
  faBatteryFull,
  faBatteryHalf,
  faBatteryQuarter,
  faBed,
  faBolt,
  faBug,
  faCaretDown,
  faBell,
  faCheck,
  faCircleCheck,
  faCircleDot,
  faCircleDown,
  faCircleInfo,
  faCircleXmark,
  faClock,
  faClockRotateLeft,
  faCode,
  faCodeBranch,
  faCompassDrafting,
  faCopy,
  faCouch,
  faDice,
  faDownload,
  faDownLeftAndUpRightToCenter,
  faEllipsis,
  faFileArrowUp,
  faFilter,
  faFire,
  faFlagCheckered,
  faGaugeHigh,
  faGear,
  faHand,
  faHeart,
  faHourglassHalf,
  faHouse,
  faKey,
  faLanguage,
  faLayerGroup,
  faLinkSlash,
  faListOl,
  faLock,
  faMicrochip,
  faMinus,
  faMoon,
  faNetworkWired,
  faPaperPlane,
  faPen,
  faPlay,
  faPlug,
  faPlugCircleXmark,
  faPlus,
  faPuzzlePiece,
  faRepeat,
  faRobot,
  faRotateLeft,
  faServer,
  faShower,
  faShuffle,
  faSliders,
  faStar,
  faStop,
  faSun,
  faTowerBroadcast,
  faTrash,
  faTriangleExclamation,
  faUser,
  faUsers,
  faVolumeHigh,
  faVolumeXmark,
  faWaveSquare,
  faWind,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';
import type { IconAliases } from 'vuetify';

// The styles are bundled above rather than injected at run time.
config.autoAddCss = false;

/** Registers the icon, so that only the icons named in this file are bundled. */
function use(icon: IconDefinition): string {
  library.add(icon);
  return `${icon.prefix} fa-${icon.iconName}`;
}

/** The icons of the interface, by what they mean here. */
export const icons = {
  bug: use(faBug),
  home: use(faGaugeHigh),
  devices: use(faMicrochip),
  /** The page. `settings` is for those of one thing. */
  settingsPage: use(faGear),
  integrations: use(faPuzzlePiece),
  system: use(faServer),
  audio: use(faVolumeHigh),
  silent: use(faVolumeXmark),
  users: use(faUsers),
  account: use(faUser),
  more: use(faEllipsis),
  stop: use(faHand),
  signOut: use(faArrowRightFromBracket),
  toLight: use(faSun),
  toDark: use(faMoon),
  language: use(faLanguage),
  add: use(faPlus),
  copy: use(faCopy),
  delete: use(faTrash),
  token: use(faKey),
  selected: use(faCheck),
  back: use(faArrowLeft),
  target: use(faArrowRight),
  unfold: use(faCaretDown),
  increase: use(faPlus),
  decrease: use(faMinus),
  send: use(faPaperPlane),
  reload: use(faArrowsRotate),
  warning: use(faTriangleExclamation),
  confirmed: use(faCheck),
  pending: use(faHourglassHalf),
  unreachable: use(faPlugCircleXmark),
  batteryFull: use(faBatteryFull),
  batteryHalf: use(faBatteryHalf),
  batteryLow: use(faBatteryQuarter),
  /** What the account may not do. */
  refused: use(faBan),
  /** Kinds of device. */
  electric: use(faBolt),
  air: use(faWind),
  lock: use(faLock),
  /** A capability follows a pattern. */
  pattern: use(faWaveSquare),
  /** Where something was discovered. */
  cable: use(faPlug),
  network: use(faNetworkWired),
  radio: use(faTowerBroadcast),
  /** Dashboards. */
  edit: use(faPen),
  settings: use(faSliders),
  order: use(faListOl),
  automatic: use(faArrowsRotate),
  opening: use(faHouse),
  up: use(faArrowUp),
  down: use(faArrowDown),
  widen: use(faArrowsLeftRight),
  narrow: use(faDownLeftAndUpRightToCenter),
  /** Automations. */
  automations: use(faRobot),
  start: use(faPlay),
  end: use(faStop),
  draw: use(faDice),
  script: use(faCode),
  trigger: use(faBell),
  condition: use(faFilter),
  note: use(faCircleInfo),
  blueprint: use(faCompassDrafting),
  detach: use(faLinkSlash),
  repository: use(faCodeBranch),
  file: use(faFileArrowUp),
  download: use(faDownload),
  /** The store. */
  update: use(faCircleDown),
  goBack: use(faRotateLeft),
  daily: use(faClock),
  /** The log. */
  log: use(faClockRotateLeft),
  filter: use(faFilter),
};

/** By the key of an action. */
export const actionIcons = {
  set: use(faSliders),
  act: use(faCircleDot),
  play: use(faWaveSquare),
  end_pattern: use(faStop),
  wait: use(faHourglassHalf),
  wait_until: use(faFilter),
  repeat: use(faRepeat),
  choose: use(faCodeBranch),
  pick: use(faShuffle),
  together: use(faLayerGroup),
  start_automation: use(faPlay),
  stop_automation: use(faStop),
  finish: use(faFlagCheckered),
  blueprint: use(faCompassDrafting),
} as const;

/** What someone can give a dashboard or an automation. The server keeps the name: never change one. */
export const dashboardIcons = {
  house: use(faHouse),
  couch: use(faCouch),
  bed: use(faBed),
  shower: use(faShower),
  heart: use(faHeart),
  star: use(faStar),
  fire: use(faFire),
  moon: use(faMoon),
  bolt: use(faBolt),
  wind: use(faWind),
  lock: use(faLock),
} as const;
export type DashboardIcon = keyof typeof dashboardIcons;

/** Undefined for none, and for a name another client gave it. */
export function dashboardIcon(name: string | null): string | undefined {
  return name !== null && Object.hasOwn(dashboardIcons, name) ? dashboardIcons[name as DashboardIcon] : undefined;
}

/**
 * The icons Vuetify components show by themselves. Only those of the components in use: Vuetify
 * warns in the console about a missing one, where an unregistered icon would silently be empty.
 */
export const aliases: Partial<IconAliases> = {
  cancel: use(faCircleXmark),
  clear: use(faCircleXmark),
  close: use(faXmark),
  complete: use(faCheck),
  delete: use(faCircleXmark),
  dropdown: use(faCaretDown),
  error: use(faTriangleExclamation),
  info: use(faCircleInfo),
  success: use(faCircleCheck),
  warning: use(faTriangleExclamation),
};
