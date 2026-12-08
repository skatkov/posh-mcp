// Shared POSH CLI tool specs, execution, and built-in tool mapping for Pi and pi-durable.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

const projectProperty = {
  type: 'string',
  description: 'Project directory (default: current directory)',
};
const limitProperty = {
  type: 'integer',
  minimum: 1,
  maximum: 1000,
  description: 'Maximum number of results',
};
const offsetProperty = {
  type: 'integer',
  minimum: 0,
  description: 'Zero-based starting result',
};

export const poshTools = [
  {
    name: 'posh_docsets',
    command: 'docsets',
    label: 'POSH Docsets',
    promptSnippet: 'Discover project Ruby/gem versions, library refs, and installed POSH docsets',
    description:
      'List locked libraries, versions, and local docset kinds. Reuse library refs such as gem:rails for search. Empty kinds mean no local docs. Git gems cannot be synced.',
    replay: 'safe',
    flags: ['project', 'filter', 'filter-regexp'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project: projectProperty,
        filter: {
          type: 'string',
          description: 'Filter library refs by case-insensitive substring (e.g. active, gem:activerecord, lang:ruby)',
        },
        'filter-regexp': {
          type: 'string',
          description: 'Filter library refs by Go regular expression; cannot combine with filter',
        },
      },
    },
  },
  {
    name: 'posh_search',
    command: 'search',
    label: 'POSH Search',
    promptSnippet: 'Search project Ruby and gem documentation by symbol, page name, or text',
    description:
      'Find document refs by Ruby symbol or page name, such as Class#method, README, or CHANGELOG. Scope with a library ref. Reads require activation.',
    replay: 'safe',
    argument: 'query',
    flags: ['project', 'ref', 'limit', 'offset'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Symbol, page name, or text query' },
        project: projectProperty,
        ref: { type: 'string', description: 'Search one library ref returned by posh_docsets' },
        limit: limitProperty,
        offset: offsetProperty,
      },
    },
  },
  {
    name: 'posh_list',
    command: 'list',
    label: 'POSH List',
    promptSnippet: 'Browse indexed classes, methods, or pages in a POSH docset',
    description:
      'Browse document refs in a docset such as gem:activerecord/rdoc. Filter by files, classes, or methods when useful.',
    replay: 'safe',
    argument: 'ref',
    flags: ['project', 'limit', 'offset', 'files', 'classes', 'methods'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['ref'],
      properties: {
        ref: { type: 'string', description: 'Docset ref such as gem:activerecord/rdoc or a library ref' },
        project: projectProperty,
        limit: limitProperty,
        offset: offsetProperty,
        files: { type: 'boolean', description: 'List indexed pages, guides, and other non-API entries' },
        classes: { type: 'boolean', description: 'List classes and modules' },
        methods: { type: 'boolean', description: 'List methods' },
      },
    },
  },
  {
    name: 'posh_outline',
    command: 'outline',
    label: 'POSH Outline',
    promptSnippet: 'List headings and section refs for a POSH document',
    description:
      'List headings and section refs for a document. Pass a section ref to posh_read for a focused excerpt.',
    replay: 'safe',
    argument: 'ref',
    flags: ['project'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['ref'],
      properties: {
        ref: { type: 'string', description: 'Document ref from posh_search or posh_list, or a library ref' },
        project: projectProperty,
      },
    },
  },
  {
    name: 'posh_read',
    command: 'read',
    label: 'POSH Read',
    promptSnippet: 'Read a POSH document or section in Markdown',
    description:
      'Read Markdown using a returned document or section ref. Use limit and offset to page by line. A library ref reads its README when one kind is installed.',
    replay: 'safe',
    argument: 'ref',
    flags: ['project', 'limit', 'offset'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['ref'],
      properties: {
        ref: { type: 'string', description: 'Document or section ref from posh_search, posh_list, or posh_outline' },
        project: projectProperty,
        limit: { ...limitProperty, description: 'Maximum lines to return (default: all)' },
        offset: { ...offsetProperty, description: 'Lines to skip before returning content' },
      },
    },
  },
  {
    name: 'posh_sync',
    command: 'sync',
    label: 'POSH Sync',
    promptSnippet: 'Download and index missing or stale Ruby and gem docs',
    description:
      'Download and index missing or stale docs for the project. Uses the network and writes to the local store.',
    replay: 'unsafe',
    flags: ['project'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project: projectProperty,
      },
    },
  },
];

export function buildPoshArgs(spec, params = {}) {
  const args = [spec.command, '--markdown'];
  for (const flag of spec.flags) {
    const value = params[flag];
    if (value === undefined || value === false || value === '') continue;
    args.push(`--${flag}`);
    if (value !== true) args.push(String(value));
  }
  if (spec.argument) args.push('--', String(params[spec.argument] ?? ''));
  return args;
}

export async function runPoshTool(spec, params, { cwd, signal } = {}) {
  const args = buildPoshArgs(spec, params);
  try {
    const { stdout } = await execute('posh', args, { cwd, signal });
    return { text: stdout.trimEnd(), isError: false };
  } catch (error) {
    if (signal?.aborted) throw error;
    const output = (error.stderr || error.stdout || '').trim();
    if (output) return { text: output, isError: true };
    if (error.code === 'ENOENT') {
      return {
        text: 'The posh command is not on PATH. Install POSH first: https://poshtui.com/docs/installation/',
        isError: true,
      };
    }
    return { text: error.message, isError: true };
  }
}

const piTools = { read: 'Read', grep: 'Grep', find: 'Glob', ls: 'Grep', bash: 'Bash' };

export function mapPiToolCall(toolName, args) {
  const tool = Object.hasOwn(piTools, toolName) ? piTools[toolName] : null;
  if (!tool || !args || typeof args !== 'object' || Array.isArray(args)) return null;
  return {
    tool_name: tool,
    tool_input: toolName === 'read' ? { file_path: args.path } : args,
  };
}
