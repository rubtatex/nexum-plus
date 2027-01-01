import type { FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import { requireAuth } from '../../access/guard.ts';
import type { WavStream } from '../../audio/audio.ts';
import { AudioClientParams, AudioClientSchema, AudioSchema, AudioTargetsBody, AudioTestSchema, SharedParams, StreamParams, UpdateAudioClientBody } from '../audio-schemas.ts';
import type { ApiContext, App } from '../context.ts';
import { ErrorSchema } from '../schemas.ts';
import { toAudio, toAudioClient } from '../serialize.ts';

/** Where sounds are heard. The choice of a device is with the others of that device. */
export function registerAudioRoutes(app: App, { accounts, audio }: ApiContext): void {
  const tags = ['audio'];
  const manage = { access: 'system.manage' } as const;
  const wav = { 200: { description: 'A WAV file', content: { 'audio/wav': { schema: Type.String({ format: 'binary' }) } } }, '4xx': ErrorSchema };

  app.get(
    '/audio',
    {
      config: { access: 'devices.view' },
      schema: {
        tags,
        summary: 'List the audio outputs and the default',
        description: 'Looks again at the outputs of the machine. The topic `audio` has the same, live.',
        response: { 200: AudioSchema, '4xx': ErrorSchema },
      },
    },
    async () => {
      await audio.refresh();
      return toAudio(audio);
    },
  );

  app.put(
    '/audio/default',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Choose where sounds are heard by default',
        description: 'From the next sound on. `unknown_output` (400) for one that is neither there nor chosen already.',
        body: AudioTargetsBody,
        response: { 200: AudioSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      audio.setDefault(request.body.targets);
      return toAudio(audio);
    },
  );

  app.post(
    '/audio/test',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Play a short tone',
        description:
          'On these outputs, or on the default ones with null. It takes the place of what they play. Answers once it was heard. ' +
          '`unknown_output` (400) as for a choice, `general_stop_active` (409) while everything is stopped.',
        body: AudioTargetsBody,
        response: { 200: AudioTestSchema, '4xx': ErrorSchema },
      },
    },
    async (request) => ({ failures: await audio.test(request.body.targets) }),
  );

  app.get(
    '/audio/clients',
    {
      config: manage,
      schema: { tags, summary: 'List the browsers and apps the server remembers', response: { 200: Type.Array(AudioClientSchema), '4xx': ErrorSchema } },
    },
    () => audio.clients.list().map((client) => toAudioClient(client, accounts)),
  );

  app.patch(
    '/audio/clients/:id',
    {
      config: { access: 'signed-in' },
      schema: {
        tags,
        summary: 'Rename a browser or an app',
        description: 'Of one’s own account; those of others need `system.manage`.',
        params: AudioClientParams,
        body: UpdateAudioClientBody,
        response: { 200: AudioClientSchema, '4xx': ErrorSchema },
      },
    },
    (request) => toAudioClient(audio.clients.rename(requireAuth(request), request.params.id, request.body.name), accounts),
  );

  app.delete(
    '/audio/clients/:id',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Forget a browser or an app',
        description: 'Its sound is turned off if it is connected, and it leaves every choice it was in.',
        params: AudioClientParams,
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    async (request, reply) => {
      audio.clients.forget(request.params.id);
      reply.code(204);
      return null;
    },
  );

  app.get(
    '/audio/streams/:id',
    {
      config: { access: 'signed-in' },
      schema: {
        tags,
        summary: 'Read a sound meant for this browser or app',
        description:
          'The address comes with the message `audio_play`. Only for the session, or the access token, of the connection that received it: ' +
          '`unknown_stream` (404) for anyone else, and once the sound is over. The WAV is sent as it is made: its header then does not tell its length.',
        params: StreamParams,
        response: wav,
      },
    },
    async (request, reply) => {
      const stream = audio.openStream(request.params.id, requireAuth(request));
      return reply.headers(headersOf(stream)).send(bodyOf(request, stream) as never);
    },
  );

  // Public because a speaker signs in nowhere: the key is what gives access, to this sound and nothing else.
  app.get(
    '/audio/shared/:key',
    {
      config: { access: 'public' },
      schema: {
        tags,
        summary: 'Read a sound given to a speaker',
        description: 'The address, `<256 random bits>.wav`, is made for one output and one sound, and ends with it: `unknown_stream` (404).',
        params: SharedParams,
        response: wav,
      },
    },
    async (request, reply) => {
      const stream = audio.openShared(request.params.key.replace(/\.wav$/, ''));
      return reply.headers(headersOf(stream)).send(bodyOf(request, stream) as never);
    },
  );
}

const headersOf = ({ length }: WavStream) => ({
  'content-type': 'audio/wav',
  'accept-ranges': 'none',
  ...(length !== undefined && { 'content-length': length }),
});

/** A speaker may ask what it is before it reads it. */
function bodyOf({ method }: FastifyRequest, { body }: WavStream) {
  if (method !== 'HEAD') return body;
  body.destroy();
  return undefined;
}
