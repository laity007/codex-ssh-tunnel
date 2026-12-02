import { tool } from './session-tools.mjs'

const string = { type: 'string' }
const integer = { type: 'integer' }

function workbenchTool(name, title, description, properties, required, annotations = {}) {
  return {
    ...tool(name, title, description, properties, required, { openWorldHint: false, ...annotations }),
    _meta: { ui: { visibility: ['app'] } },
  }
}

export const workbenchAppTools = [
  workbenchTool('workbench_snapshot', 'Read workbench snapshot',
    'Read the current project context, host catalog preview, pending fingerprints, sessions, and UI preferences.',
    {}, [], { readOnlyHint: true }),
  workbenchTool('set_ui_preference', 'Save workbench preference',
    'Persist sidebar UI language preferences cleanly without touching hosts or project grants.',
    { language: { type: 'string', enum: ['auto', 'zh-CN', 'en'] } }, ['language'], { idempotentHint: true }),
  workbenchTool('inspect_openssh_preview', 'Preview OpenSSH config',
    'Inspect OpenSSH host entries and match them against saved hosts before confirmation.',
    { path: string }, [], { readOnlyHint: true }),
  workbenchTool('inspect_host_connection', 'Check saved SSH host',
    'Check the host-key exchange. Verify login when the current project has an existing grant.',
    { hostId: string, expectedEndpointVersion: integer }, ['hostId', 'expectedEndpointVersion'], { openWorldHint: true }),
  workbenchTool('workbench_action', 'Run trusted native host action',
    'Open a trusted native Windows dialog to confirm grants, host edits, credentials, OpenSSH imports, deletion, or host-key tests.',
    {
      action: {
        type: 'string',
        enum: ['save_grants', 'edit_host', 'delete_host', 'import_openssh', 'test_host', 'review_fingerprint', 'open_manager'],
      },
      hostId: string,
      challengeId: string,
      grantHostIds: { type: 'array', items: string },
      revokeHostIds: { type: 'array', items: string },
      expectedGrantToken: string,
      expectedHostVersions: { type: 'object', additionalProperties: integer },
      expectedEndpointVersion: integer,
      openSshPath: string,
      draft: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: string,
          host: string,
          port: integer,
          username: string,
          authMethod: { type: 'string', enum: ['key', 'password'] },
          identityFile: string,
        },
      },
    }, ['action']),
]
