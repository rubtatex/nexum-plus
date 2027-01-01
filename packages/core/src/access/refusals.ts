/** Why someone may not drive a capability. Also the code of the error they get when they try. */
export const DRIVE_REFUSALS = ['forbidden', 'device_not_allowed', 'sensitivity_too_high'] as const;
export type DriveRefusal = (typeof DRIVE_REFUSALS)[number];

/** The same for a program that acts by itself: an automation, a pattern, an assistant. */
export const PROGRAM_REFUSALS = [...DRIVE_REFUSALS, 'person_only'] as const;
export type ProgramRefusal = (typeof PROGRAM_REFUSALS)[number];

/** Whose ceiling lowered a value: that of the device for everyone, or that of the account or token. */
export const CEILING_SOURCES = ['device', 'account', 'token'] as const;
export type CeilingSource = (typeof CEILING_SOURCES)[number];
