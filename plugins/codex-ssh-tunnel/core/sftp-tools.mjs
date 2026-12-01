import { tool } from './session-tools.mjs'

const string = { type: 'string' }
const integer = { type: 'integer' }
const boolean = { type: 'boolean' }
const sessionId = { type: 'string', description: 'An SSH session ID in the current project.' }
const remotePath = { type: 'string', description: 'Path resolved by the SSH server.' }
const localPath = { type: 'string', description: 'File path relative to the current project root.' }
const read = { readOnlyHint: true }
const write = { destructiveHint: true }
const basic = { sessionId, remotePath }
const required = ['sessionId', 'remotePath']
const transferProperties = { ...basic, localPath, overwrite: boolean }
const transferRequired = [...required, 'localPath']

export const sftpTools = [
  tool('sftp_list', 'List remote directory', 'List a page of remote files. Use . to open the login directory.',
    { ...basic, offset: integer, limit: integer }, ['sessionId'], read),
  tool('sftp_stat', 'Inspect remote path', 'Read path metadata without following the final link.', basic, required, read),
  tool('sftp_read_text', 'Read remote text', 'Read a bounded UTF-8 preview of a remote file.',
    { ...basic, maxBytes: integer }, required, read),
  tool('sftp_write_text', 'Write remote text', 'Write UTF-8 data to a remote file. Set overwrite to replace it.',
    { ...basic, text: string, overwrite: boolean }, [...required, 'text'], write),
  tool('sftp_mkdir', 'Create remote directory', 'Create one remote directory.', basic, required),
  tool('sftp_rename', 'Rename remote path', 'Rename a remote file or directory.',
    { ...basic, newPath: string, overwrite: boolean }, [...required, 'newPath'], write),
  tool('sftp_delete', 'Delete remote path', 'Delete one remote file, link or empty directory.', basic, required, write),
  tool('sftp_upload', 'Upload project file', 'Stream a project file to the selected SSH session.',
    transferProperties, transferRequired, write),
  tool('sftp_download', 'Download remote file', 'Download to a project-relative path. Set overwrite to replace an existing file.',
    transferProperties, transferRequired, write),
]

function appTool(name, title, description, properties, keys, annotations) {
  return { ...tool(name, title, description, properties, keys, annotations), _meta: { ui: { visibility: ['app'] } } }
}

export const filesAppTools = [
  appTool('list_project_files', 'List project files', 'Browse a local project folder.',
    { path: string, offset: integer, limit: integer }, [], { ...read, openWorldHint: false }),
  appTool('start_file_transfer', 'Start file transfer', 'Start a transfer with a separate progress handle.',
    { ...transferProperties, direction: { type: 'string', enum: ['upload', 'download'] } },
    [...transferRequired, 'direction'], write),
  appTool('file_transfer_status', 'Read transfer progress', 'Read the byte count and finish status.',
    { transferId: string }, ['transferId'], read),
  appTool('cancel_file_transfer', 'Cancel file transfer', 'Request cancellation of a transfer.',
    { transferId: string }, ['transferId']),
]
