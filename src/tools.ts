/** Tool declarations, JSON Schemas and handlers for the sourcecode world. */
import type { SourcecodeConfigSection } from './config.ts';
import { MAX_OUTPUT_CHARS, PolicyError, SourcecodeService } from './service.ts';

export type ToolTag = 'read' | 'write' | 'act' | 'flow' | 'speak' | 'snapshot';

export interface ToolDecl {
  name: string;
  description: string;
  tags: readonly ToolTag[];
  parameters: Record<string, unknown>;
  summary: { zh: string; en: string };
}

export interface ToolDefLike extends ToolDecl {
  interruptible?: boolean;
  handler: (args: Record<string, unknown>, ctx?: { signal?: AbortSignal }) => Promise<string>;
}

const STR = { type: 'string' };
const BOOL = { type: 'boolean' };
const NUM = { type: 'integer' };
const STR_ARR = { type: 'array', items: STR, minItems: 1 };

export const TOOL_DECLS: readonly ToolDecl[] = [
  {
    name: 'sourcecode_list',
    description: '列出源码根目录下的仓库（只读）。支持分页 limit/offset；includeDirs=true 同时列出非 git 顶层目录（标记 hasGit=false）。',
    tags: ['read'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { limit: { ...NUM, minimum: 1, maximum: 500 }, offset: { ...NUM, minimum: 0 }, detailed: BOOL, depth: NUM, includeDirs: BOOL },
    },
    summary: { zh: '列出已管理的源码仓库', en: 'List managed source repositories' },
  },
  {
    name: 'sourcecode_inspect',
    description: '查看某个仓库/目录的只读信息：路径、是否有 .git、可选 git status 与最近提交、文件树。',
    tags: ['read'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { target: STR, gitStatus: BOOL, treeDepth: { ...NUM, minimum: 0, maximum: 3 } },
      required: ['target'],
    },
    summary: { zh: '查看仓库状态与文件树', en: 'Inspect a repository' },
  },
  {
    name: 'sourcecode_read',
    description: '读取源码根目录内一个文本文件（只读，默认上限 256 KiB）。二进制文件拒绝；疑似密钥/凭据文件会返回 sensitive 标记与 warning。',
    tags: ['read'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { path: STR, maxBytes: { ...NUM, minimum: 1, maximum: 1048576 } },
      required: ['path'],
    },
    summary: { zh: '读取仓库内的文本文件', en: 'Read a text file in a repository' },
  },
  {
    name: 'sourcecode_policy',
    description: '查看当前读写策略与允许的源码根目录。写操作默认关闭。',
    tags: ['read'],
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    summary: { zh: '查看读写权限策略', en: 'Show current read/write policy' },
  },
  {
    name: 'sourcecode_write',
    description: '写入或覆盖源码根目录内的文本文件。默认禁止；需 allowWrite=true 且 confirm=true。',
    tags: ['act'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { path: STR, content: STR, confirm: BOOL, createDirs: BOOL },
      required: ['path', 'content'],
    },
    summary: { zh: '写入文本文件（默认禁止）', en: 'Write a text file (denied by default)' },
  },
  {
    name: 'sourcecode_clone',
    description: '克隆远程 git 仓库到源码根目录的直接子目录。默认禁止；需 allowWrite=true 且 confirm=true。仅接受 https/http/ssh/git@ 地址。',
    tags: ['act'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { url: STR, name: STR, branch: STR, depth: NUM, confirm: BOOL },
      required: ['url', 'name'],
    },
    summary: { zh: '克隆仓库（默认禁止）', en: 'Clone a repository (denied by default)' },
  },
  {
    name: 'sourcecode_update',
    description: '更新单个仓库：默认 git fetch --prune + git merge --ff-only；工作区 dirty 时自动跳过。需 allowWrite=true 且 confirm=true。',
    tags: ['act'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { target: STR, mode: { type: 'string', enum: ['fetch', 'pull'] }, confirm: BOOL },
      required: ['target'],
    },
    summary: { zh: '更新单个仓库（仅快进）', en: 'Update one repository (fast-forward only)' },
  },
  {
    name: 'sourcecode_sync',
    description: '批量自动更新已管理仓库，跳过 dirty 仓库；默认每批 50 个，可用 limit 分批。需 allowWrite=true、allowAutoWrite=true 且 confirm=true。',
    tags: ['act'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { mode: { type: 'string', enum: ['fetch', 'pull'] }, limit: NUM, confirm: BOOL },
    },
    summary: { zh: '批量自动更新仓库', en: 'Batch update all repositories' },
  },
  {
    name: 'sourcecode_delete',
    description: '将源码根目录下的直接子目录移入 .sourcecode-trash 隔离区（不永久删除）。默认禁止；需 allowWrite、allowDestructive 与 confirm=true。',
    tags: ['act'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { target: STR, confirm: BOOL },
      required: ['target'],
    },
    summary: { zh: '隔离删除仓库（默认禁止）', en: 'Quarantine-delete a repository (denied by default)' },
  },
  {
    name: 'git_run',
    description: '在源码根目录（或指定 repo）执行任意 git 命令，参数用数组传递，不经过 shell。只读子命令默认放行；写/破坏性子命令按策略要求授权。禁止 -c/--git-dir/--work-tree/-C 等绕过参数。',
    tags: ['act'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { args: STR_ARR, repo: STR, confirm: BOOL },
      required: ['args'],
    },
    summary: { zh: '执行 git 命令（按风险分级）', en: 'Run a git command with risk-based policy' },
  },
  {
    name: 'gh_run',
    description: '执行任意 gh (GitHub CLI) 命令，参数用数组传递，不经过 shell。只读子命令默认放行；写/删除类按策略要求授权。禁止 --exec。',
    tags: ['act'],
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { args: STR_ARR, repo: STR, confirm: BOOL },
      required: ['args'],
    },
    summary: { zh: '执行 gh 命令（按风险分级）', en: 'Run a gh command with risk-based policy' },
  },
];

function s(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== 'string') throw new Error(`参数 ${key} 必须是字符串`);
  return v;
}
function b(args: Record<string, unknown>, key: string): boolean {
  return args[key] === true;
}
function n(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new Error(`参数 ${key} 必须是整数`);
  return v;
}
function arr(args: Record<string, unknown>, key: string): string[] {
  const v = args[key];
  if (!Array.isArray(v) || v.length === 0 || v.some((x) => typeof x !== 'string')) {
    throw new Error(`参数 ${key} 必须是非空字符串数组`);
  }
  return v as string[];
}

function reply(data: unknown): string {
  const text = JSON.stringify(data, null, 2);
  return text.length > MAX_OUTPUT_CHARS ? text.slice(0, MAX_OUTPUT_CHARS) + '\n...[输出已截断]' : text;
}

function fail(e: unknown): string {
  const err = e as Error;
  return reply({
    ok: false,
    code: err instanceof PolicyError ? err.code : 'INPUT_OR_EXEC_ERROR',
    error: err.message || String(e),
  });
}

type ToolCtx = { signal?: AbortSignal };

export function buildTools(service: SourcecodeService, _cfg: SourcecodeConfigSection): ToolDefLike[] {
  const wrap = (name: string, fn: (args: Record<string, unknown>, ctx?: ToolCtx) => Promise<unknown> | unknown) =>
    async (args: Record<string, unknown>, ctx?: ToolCtx): Promise<string> => {
      try {
        return reply(await fn(args, ctx));
      } catch (e) {
        return fail(e);
      }
    };

  const handlers: Record<string, (args: Record<string, unknown>, ctx?: ToolCtx) => Promise<string>> = {
    sourcecode_list: wrap('sourcecode_list', (a) => {
      const r = service.list({ detailed: b(a, 'detailed'), depth: n(a, 'depth'), includeDirs: b(a, 'includeDirs') });
      const all = r.repos as unknown[];
      const limit = Math.min(500, Math.max(1, n(a, 'limit') ?? 50));
      const offset = Math.max(0, n(a, 'offset') ?? 0);
      return { ...r, count: all.length, offset, limit, repos: all.slice(offset, offset + limit) };
    }),
    sourcecode_inspect: wrap('sourcecode_inspect', (a) =>
      service.inspect(s(a, 'target'), { gitStatus: a.gitStatus === undefined ? undefined : b(a, 'gitStatus'), treeDepth: n(a, 'treeDepth') })),
    sourcecode_read: wrap('sourcecode_read', (a) => service.readFile(s(a, 'path'), { maxBytes: n(a, 'maxBytes') })),
    sourcecode_policy: wrap('sourcecode_policy', () => service.policySummary()),
    sourcecode_write: wrap('sourcecode_write', (a) => service.writeFile(s(a, 'path'), s(a, 'content'), { confirm: b(a, 'confirm'), createDirs: a.createDirs === undefined ? undefined : b(a, 'createDirs') })),
    sourcecode_clone: wrap('sourcecode_clone', (a, c) => service.clone(s(a, 'url'), s(a, 'name'), { confirm: b(a, 'confirm'), branch: a.branch === undefined ? undefined : s(a, 'branch'), depth: n(a, 'depth'), signal: c?.signal })),
    sourcecode_update: wrap('sourcecode_update', (a, c) => service.update(s(a, 'target'), { confirm: b(a, 'confirm'), mode: a.mode === 'fetch' ? 'fetch' : 'pull', signal: c?.signal })),
    sourcecode_sync: wrap('sourcecode_sync', (a, c) => service.sync({ confirm: b(a, 'confirm'), mode: a.mode === 'fetch' ? 'fetch' : 'pull', limit: n(a, 'limit'), signal: c?.signal })),
    sourcecode_delete: wrap('sourcecode_delete', (a) => service.delete(s(a, 'target'), { confirm: b(a, 'confirm') })),
    git_run: wrap('git_run', (a, c) => service.runGit(arr(a, 'args'), { repo: a.repo === undefined ? undefined : s(a, 'repo'), confirm: b(a, 'confirm'), signal: c?.signal })),
    gh_run: wrap('gh_run', (a, c) => service.runGh(arr(a, 'args'), { repo: a.repo === undefined ? undefined : s(a, 'repo'), confirm: b(a, 'confirm'), signal: c?.signal })),
  };

  const INTERRUPTIBLE = new Set(['sourcecode_clone', 'sourcecode_update', 'sourcecode_sync', 'git_run', 'gh_run']);
  return TOOL_DECLS.map((decl) => ({
    ...decl,
    interruptible: INTERRUPTIBLE.has(decl.name),
    handler: handlers[decl.name],
  }));
}
