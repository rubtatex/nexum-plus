import { Type } from 'typebox';

const strict = { additionalProperties: false };

export const McpSettingsSchema = Type.Object({
  enabled: Type.Boolean({ description: 'Whether `/mcp` answers. False until someone turns it on' }),
});

export const UpdateMcpSettingsBody = Type.Object({ enabled: Type.Boolean() }, strict);
