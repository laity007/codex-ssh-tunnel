const string = { type: 'string' }
const integer = { type: 'integer' }
const sessionId = { type: 'string', description: 'Session ID returned by create_session or list_sessions.' }

export function tool(name, title, description, properties, required, annotations = {}) {
  return {
    name, title, description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true, ...annotations },
  }
}

export const sessionTools = [
  tool('list_sessions', 'List project SSH sessions', 'Find sessions in the current authorized project.',
    {}, [], { readOnlyHint: true, openWorldHint: false }),
  tool('create_session', 'Open an SSH session',
    'Connect to a saved and authorized SSH host. Reuse a connection, open another, or require an existing one.',
    { hostId: string, mode: { type: 'string', enum: ['reuse', 'new', 'existing'] } }, ['hostId']),
  tool('close_session', 'Close an SSH session', 'Close one session in the current project and its live terminal.',
    { sessionId }, ['sessionId'], { idempotentHint: true }),
  tool('exec', 'Run an SSH command', 'Run a command on an independent SSH channel. Returns output and exit status.',
    { sessionId, command: string, timeoutMs: integer }, ['sessionId', 'command'], { destructiveHint: true }),
  tool('read_session', 'Read the shared SSH terminal',
    'Read from the shared terminal byte cursor. Starts the terminal on first use and reports resets after reconnect.',
    { sessionId, cursor: integer, generation: integer, maxBytes: integer }, ['sessionId'],
    { readOnlyHint: true }),
  tool('send_input', 'Send input to the shared SSH terminal',
    'Write exact input to the project terminal. Spaces, newlines and control characters are preserved.',
    { sessionId, input: string }, ['sessionId', 'input'], { destructiveHint: true }),
  tool('resize_session', 'Resize the shared SSH terminal', 'Set the shared terminal rows and columns.',
    { sessionId, cols: integer, rows: integer, width: integer, height: integer }, ['sessionId', 'cols', 'rows'],
    { idempotentHint: true }),
]

export function acceptsArguments(tool, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false
  const { properties, required } = tool.inputSchema
  if (required?.some((name) => !Object.hasOwn(args, name))) return false
  return Object.entries(args).every(([name, value]) => {
    if (!Object.hasOwn(properties, name)) return false
    const rule = properties[name]
    return (rule.type === 'integer' ? Number.isSafeInteger(value) : typeof value === rule.type) &&
      (!rule.enum || rule.enum.includes(value))
  })
}
