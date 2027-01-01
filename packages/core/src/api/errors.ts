/** Why an integration refused a command: the message of the error is then a text of that integration. */
export interface RefusalDetail {
  integration: string;
  code: string;
}

/** What some errors say besides their code. */
export interface ErrorDetails {
  /** Only with the code `command_refused`. */
  refusal?: RefusalDetail;
  /** Where in the body, as a JSON pointer: `/sections/0/cards/2`. */
  path?: string;
  /** Only with the codes `invalid_automation` and `invalid_blueprint`: everything that is wrong with it. */
  problems?: Problem[];
  /** With the code `device_in_use`: what has to end first. With `blueprint_in_use`: the automations that use it. */
  blockers?: Blocker[];
  /** Only with the code `too_old`: the version to install before the one that was asked. */
  version?: string;
}

/** Something that is driving devices, or a device being driven. */
export interface Blocker {
  kind: 'automation' | 'device';
  id: string;
  name: string;
  /** Of a device. `kept_lock`: someone chose that a general stop leaves this lock closed, and it would open. */
  reasons: ('playing' | 'changing' | 'active' | 'recent_command' | 'kept_lock')[];
}

/** One thing to say of the content of an automation. */
export interface Problem {
  /** An error prevents saving. A warning is something that will not work, or not as written. */
  severity: 'error' | 'warning';
  code: string;
  message: string;
  /** A JSON pointer into the content; empty for the whole. */
  path: string;
  /** In the text, from 1. Null when it has no place there. */
  line: number | null;
  column: number | null;
}

/** An error whose code and message are meant for the client. */
export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly refusal: RefusalDetail | undefined;
  readonly path: string | undefined;
  readonly problems: Problem[] | undefined;
  readonly blockers: Blocker[] | undefined;
  readonly version: string | undefined;

  constructor(statusCode: number, code: string, message: string, { refusal, path, problems, blockers, version }: ErrorDetails = {}) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.refusal = refusal;
    this.path = path;
    this.problems = problems;
    this.blockers = blockers;
    this.version = version;
  }

  /** What clients get, whichever way they came. */
  toJSON(): { code: string; message: string } & ErrorDetails {
    const { code, message, refusal, path, problems, blockers, version } = this;
    return {
      code,
      message,
      ...(refusal && { refusal }),
      ...(path && { path }),
      ...(problems && { problems }),
      ...(blockers && { blockers }),
      ...(version && { version }),
    };
  }
}
