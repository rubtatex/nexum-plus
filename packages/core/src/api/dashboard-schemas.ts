import { Type } from 'typebox';
import { DASHBOARD_LIMITS } from './limits.ts';

const strict = { additionalProperties: false };

const DashboardId = Type.String({ minLength: 1, maxLength: 64 });
const DeviceId = Type.String({ minLength: 1, maxLength: 80 });
const Key = Type.String({ minLength: 1, maxLength: 64 });
/** The pattern refuses names made only of spaces. */
const Name = Type.String({ minLength: 1, maxLength: DASHBOARD_LIMITS.nameLength, pattern: '\\S' });
const Title = Type.String({ minLength: 1, maxLength: DASHBOARD_LIMITS.titleLength, pattern: '\\S' });
const Icon = Type.Union([Type.String({ pattern: '^[a-z0-9]+(-[a-z0-9]+)*$', maxLength: 64 }), Type.Null()], {
  description: 'A name that means something to the interface; the server only keeps it. Null: none',
});
const Roles = Type.Union([Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 1_000, uniqueItems: true }), Type.Null()], {
  description:
    'Ids of the roles it is shown to; null: everyone. Whoever holds `dashboards.edit` sees it in any case, and an ' +
    'empty list leaves only them. It keeps a screen simple and protects nothing: devices stay visible elsewhere',
});

/** What a card names that is not there at the moment. */
export const MISSING = ['device', 'integration', 'capability', 'attribute', 'card', 'automation'] as const;

const ignored = 'Ignored: accepted so that a layout can be sent back';
const Missing = Type.Union([Type.Enum([...MISSING]), Type.Null()]);

/** Cards as they are sent, and as they are returned, with what is `missing`. */
function cardSchemas<Extra extends Record<string, Type.TSchema>>(extra: Extra) {
  const base = { size: Type.Enum(['normal', 'wide']) };
  const items = { minItems: 1, maxItems: DASHBOARD_LIMITS.items, uniqueItems: true };
  return Type.Union([
    Type.Object({ ...base, type: Type.Literal('device'), device: DeviceId, ...extra }, { ...strict, description: 'A whole device' }),
    Type.Object(
      {
        ...base,
        type: Type.Literal('controls'),
        title: Type.Optional(Title),
        items: Type.Array(Type.Object({ device: DeviceId, capability: Key, ...extra }, strict), items),
      },
      { ...strict, description: 'Chosen capabilities of one or several devices' },
    ),
    Type.Object(
      {
        ...base,
        type: Type.Literal('values'),
        title: Type.Optional(Title),
        items: Type.Array(Type.Object({ device: DeviceId, attribute: Key, ...extra }, strict), items),
      },
      { ...strict, description: 'Chosen attributes of one or several devices' },
    ),
    Type.Object(
      {
        ...base,
        type: Type.Literal('integration'),
        device: DeviceId,
        card: Type.String({ minLength: 1, maxLength: 64, description: 'Key of one of the `cards` of the device' }),
        config: Type.Optional(
          Type.Record(Type.String(), Type.Unknown(), { description: 'Given to a custom card as it is. 8 KB of JSON at most' }),
        ),
        ...extra,
      },
      { ...strict, description: 'A card brought by the integration of the device' },
    ),
    Type.Object(
      { ...base, type: Type.Literal('automation'), automation: Type.String({ minLength: 1, maxLength: 80 }), ...extra },
      { ...strict, description: 'What an automation does and will do, with what starts and stops it' },
    ),
  ]);
}

const sectionsOf = <Card extends Type.TSchema>(card: Card, maxCards?: number, maxSections?: number) =>
  Type.Array(
    Type.Object({ title: Type.Optional(Title), cards: Type.Array(card, maxCards === undefined ? {} : { maxItems: maxCards }) }, strict),
    maxSections === undefined ? {} : { maxItems: maxSections },
  );

// Without a maximum: an automatic layout has as many cards as there are devices.
const Sections = sectionsOf(
  cardSchemas({
    missing: Type.Union([...Missing.anyOf], {
      description:
        'What it names that is not there at the moment: null, `device` (removed), `integration` (disabled), `capability`, ' +
        '`attribute` or `card` (no longer described), `automation` (deleted). It works again if that comes back',
    }),
  }),
);
const SectionsBody = sectionsOf(
  cardSchemas({ missing: Type.Optional(Type.Union([...Missing.anyOf], { description: ignored })) }),
  DASHBOARD_LIMITS.cardsPerSection,
  DASHBOARD_LIMITS.sections,
);

const summary = {
  id: Type.String({ description: 'Never changes' }),
  name: Type.Union([Type.String(), Type.Null()], {
    description: 'Null for the one that comes with the server, as long as nobody named it: call it as you like',
  }),
  icon: Icon,
  roles: Roles,
  automatic: Type.Boolean({ description: 'True: it shows every device by itself, one card each' }),
  revision: Type.String({
    description: 'Changes when the layout does, whoever or whatever changed it. Two layouts with the same one are the same',
  }),
};

export const DashboardSummarySchema = Type.Object(summary);

export const DashboardSchema = Type.Object({
  ...summary,
  sections: { ...Sections, description: 'What to draw, in order. When automatic, what the server makes of the devices at the moment' },
});

export const DashboardParams = Type.Object({ id: DashboardId }, strict);

export const CreateDashboardBody = Type.Object(
  {
    name: Name,
    icon: Type.Optional(Icon),
    roles: Type.Optional(Roles),
    copyOf: Type.Optional(
      Type.String({ minLength: 1, maxLength: 64, description: 'Takes the layout of this one, and its icon and roles when they are absent' }),
    ),
  },
  strict,
);

export const UpdateDashboardBody = Type.Object(
  { name: Type.Optional(Name), icon: Type.Optional(Icon), roles: Type.Optional(Roles) },
  { ...strict, minProperties: 1 },
);

export const DashboardOrderBody = Type.Object(
  { order: Type.Array(DashboardId, { maxItems: DASHBOARD_LIMITS.dashboards, uniqueItems: true, description: 'Every dashboard, once' }) },
  strict,
);

export const LayoutBody = Type.Object(
  {
    revision: Type.String({ maxLength: 64, description: 'The one it was edited from' }),
    sections: Type.Union([SectionsBody, Type.Null()], { description: 'Null: automatic again' }),
  },
  strict,
);

const NullableId = Type.Union([DashboardId, Type.Null()]);

export const OpeningDashboardSchema = Type.Object({
  chosen: Type.Union([Type.String(), Type.Null()], { description: 'What the account chose; null: nothing' }),
  opens: Type.Union([Type.String(), Type.Null()], {
    description:
      'The one to open on: the one chosen if the caller can see it, otherwise the first they see. Null when they see none',
  }),
});

export const OpeningDashboardBody = Type.Object({ dashboard: NullableId }, strict);

export const DashboardRoleSchema = Type.Object({ id: Type.String(), name: Type.String() });

export const CardModuleParams = Type.Object(
  { id: Type.String({ minLength: 1, maxLength: 64 }), card: Key },
  strict,
);

export const CardModuleQuery = Type.Object({ version: Type.Optional(Type.String({ maxLength: 256 })) }, strict);
