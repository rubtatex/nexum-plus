import type { Readable } from 'node:stream';
import type { DeviceHandle } from './device.ts';

/** Raw samples: signed integers of 16 bits, little endian, the channels of one moment side by side. */
export interface AudioFormat {
  encoding: 's16le';
  /** Per second: 4000 to 192000. */
  sampleRate: number;
  /** 1 to 8. */
  channels: number;
}

export interface Sound {
  format: AudioFormat;
  /**
   * Read at the pace of what plays it, a little ahead. Its error ends the sound. It is destroyed when the sound ends,
   * before its own end if need be: end then what was filling it.
   */
  samples: Readable;
}

/** `no_output`: there was nothing to play it on. `failed`: every output failed. A later version may add others. */
export type AudioErrorCode = 'no_output' | 'failed';

/** Why nobody heard a sound. */
export class AudioError extends Error {
  readonly code: AudioErrorCode;

  constructor(code: AudioErrorCode, message: string) {
    super(message);
    this.name = 'AudioError';
    this.code = code;
  }
}

export interface SoundHandle {
  /** Ends it on every output. Resolves once they were all told, and the programs of the server are gone. */
  stop: () => Promise<void>;
  /**
   * Resolves when, on every output, it has ended, or was stopped by anyone, the general stop included, or replaced by another sound:
   * an output plays one at a time. Rejects with an
   * `AudioError` when it failed on all of them, and with the error of `samples` when that is what ended it. One output that fails
   * is no error: the interface shows it with the device.
   */
  readonly ended: Promise<void>;
}

/** What an output is asked to play. */
export interface OutputSound {
  readonly format: AudioFormat;
  /** The samples from the beginning, as they come. May be called again, while the sound lasts. */
  openSamples: () => Readable;
  /**
   * An address any machine of the network can read without signing in, for a speaker that fetches by itself: a WAV file whose
   * length is not known in advance. It serves this sound only, and until it ends on this output. `peer`, the address of the
   * speaker, chooses the right one on a server that has several.
   */
  getUrl: (peer?: string) => string;
}

export interface OutputPlayback {
  /**
   * Must make this sound silent at once. Also called when another one takes its place, which is asked for once this has resolved, or
   * after a second: do not end that one with it. And when the output or its entry goes away.
   */
  stop: () => void | Promise<void>;
  /** Settles when it is no longer heard, with the reason when it could not be played to its end. */
  readonly ended: Promise<void>;
}

/** Something that can be listened to, which the integration knows how to play on. */
export interface AudioOutput {
  /** Identifies it within the entry, for good: letters in lower case, digits and `_`, 64 at most. */
  key: string;
  name: string;
  /** One sound at a time: the former one was stopped before. */
  play: (sound: OutputSound) => OutputPlayback | Promise<OutputPlayback>;
}

export interface AudioOutputHandle {
  /** What people choose it by. */
  readonly id: string;
  /** Whether it can be reached. True from the start. */
  setAvailable: (isAvailable: boolean) => void;
  rename: (name: string) => void;
  /** What it plays is stopped. It may be added again. */
  remove: () => void;
}

/** Plays sounds where people choose to hear them, and brings outputs to choose from. */
export interface EntryAudio {
  /**
   * Plays on the outputs chosen for this device, which must declare `playsAudio`. A source never learns which: people choose them
   * in the interface. Refused, by throwing, while the general stop is active. It takes the place
   * of what these outputs play, whichever device that comes from; the others go on.
   */
  play: (device: DeviceHandle, sound: Sound) => SoundHandle;
  /** It disappears with the entry. */
  addOutput: (output: AudioOutput) => AudioOutputHandle;
}
