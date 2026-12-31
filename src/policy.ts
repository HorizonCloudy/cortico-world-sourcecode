/** Path containment and command risk classification. Read-only by default. */
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { DEFAULT_ROOTS, type SourcecodeConfigSection } from './config.ts';

export type Risk = 'read' | 'write' | 'destructive';

export interface PolicyDecision {
  ok: boolean;
  reason?: string;
}

export function parseRoots(rootsText: string | undefined): string[] {
  const raw = rootsText && rootsText.trim() ? rootsText : DEFAULT_ROOTS;
  const parts = raw.split(/[\r\n;]+/).map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    const abs = resolve(part);
    if (!out.includes(abs)) out.push(abs);
  }
  return out;
}

export function isInside(root: string, target: string): boolean {
  const r = resolve(root);
  const t = resolve(target);
  const rel = relative(r, t);
  const lowered = process.platform === 'win32' ? rel.toLowerCase() : rel;
  if (rel === '') return true;
  if (lowered === '..' || lowered.startsWith('..' + sep.toLowerCase()) || isAbsolute(rel)) return false;
  return true;
}

/** Resolve user input inside configured roots; rejects traversal and symlink escapes. */
export function resolveInsideRoots(roots: string[], input: string): { abs: string; root: string } {
  if (typeof input !== 'string' || input.length === 0) {
    throw new Error('路径不能为空');
  }
  if (input.includes('\0')) {
    throw new Error('路径含非法字符');
  }
  let root: string | undefined;
  let candidate: string;
  if (isAbsolute(input)) {
    candidate = resolve(input);
    root = roots.find((r) => isInside(r, candidate));
    if (!root) throw new Error(`路径越界：${input} 不在源码根目录内`);
  } else {
    const candidates = roots.map((r) => ({ root: r, abs: resolve(r, input) }));
    const hit = candidates.find((c) => isInside(c.root, c.abs) && existsSync(c.abs));
    const chosen = hit ?? candidates.find((c) => isInside(c.root, c.abs));
    if (!chosen) throw new Error(`路径越界：${input}`);
    root = chosen.root;
    candidate = chosen.abs;
  }
  const realRoots = roots.filter(existsSync).map((r) => realpathSync(r));
  if (realRoots.length === 0) {
    throw new Error('源码根目录不存在，请先创建或修正 rootsText');
  }
  let existing = candidate;
  let suffix = '';
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    suffix = sep + basename(existing) + suffix;
    existing = parent;
  }
  const realExisting = realpathSync(existing);
  if (!realRoots.some((r) => isInside(r, realExisting))) {
    throw new Error(`符号链接越界：${input}`);
  }
  return { abs: realExisting + suffix, root };
}

const GIT_READ_COMMANDS = new Set([
  'status', 'log', 'diff', 'show', 'ls-remote', 'rev-parse', 'blame', 'grep', 'describe',
  'shortlog', 'count-objects', 'fsck', 'cat-file', 'merge-base', 'rev-list', 'ls-files',
  'ls-tree', 'for-each-ref', 'show-ref', 'range-diff', 'whatchanged', 'check-ignore',
  'check-attr', 'verify-commit', 'verify-tag', 'version', 'help',
]);

const GIT_FORBIDDEN_ANY_FLAGS = ['--ext-diff', '--output', '-o', '--exec'];
function hasForbiddenFlag(rest: string[]): boolean {
  return rest.some((a) => GIT_FORBIDDEN_ANY_FLAGS.includes(a) || a.startsWith('--output=') || a.startsWith('--exec='));
}

function stripLeader(argv: string[], bin: 'git' | 'gh'): string[] {
  const out = [...argv];
  if (out[0] === bin) out.shift();
  return out;
}

/** Unknown or unsafe commands are classified as write, never silently allowed. */
export function classifyGit(argv: string[]): Risk {
  const args = stripLeader(argv.map(String), 'git');
  const forbidden = ['-c', '--config-env', '--exec-path', '--git-dir', '--work-tree', '-C', '--global', '--system'];
  for (const a of args) {
    if (forbidden.includes(a) || a.startsWith('--git-dir=') || a.startsWith('--work-tree=') || a.startsWith('--exec-path=')) {
      throw new Error(`git 全局参数被策略禁止：${a}（请改用 repo 参数指定仓库）`);
    }
  }
  let idx = 0;
  while (idx < args.length && (args[idx] === '--no-pager' || args[idx] === '--paginate')) idx++;
  const cmd = args[idx] ?? '';
  const rest = args.slice(idx + 1);
  if (cmd === 'config' && rest.some((a) => /^(core\.hooksPath|filter\.|alias\.|include\.path)/i.test(a))) {
    throw new Error('git config 危险配置键被策略禁止');
  }
  if (cmd === 'clone' || cmd === 'init') {
    throw new Error('请改用 sourcecode_clone 工具执行克隆，以便进行路径与地址校验');
  }
  if (hasForbiddenFlag(rest)) {
    throw new Error('git 参数 -o/--output/--exec/--ext-diff 被策略禁止');
  }
  const has = (...flags: string[]) => rest.some((x) => flags.includes(x));
  if (GIT_READ_COMMANDS.has(cmd)) return 'read';
  if (cmd === 'branch') {
    if (has('-d', '--delete')) return 'write';
    if (has('-D')) return 'destructive';
    if (has('-m', '-M', '--move', '-c', '-C', '--copy')) return 'write';
    return 'read';
  }
  if (cmd === 'tag') {
    if (has('-d', '--delete')) return 'destructive';
    if (has('-a', '-s', '-m', '-F', '--annotate', '--sign', '-f', '--force')) return 'write';
    return 'read';
  }
  if (cmd === 'remote') {
    if (has('add', 'remove', 'rm', 'rename', 'set-url', 'set-head', 'prune')) return 'write';
    return 'read';
  }
  if (cmd === 'config') {
    if (has('--get', '--get-all', '--get-regexp', '--list', '-l', '--show-origin')) return 'read';
    return 'write';
  }
  if (cmd === 'stash') {
    if (has('clear', 'drop')) return 'destructive';
    if (has('list', 'show')) return 'read';
    return 'write';
  }
  if (cmd === 'reflog') {
    if (has('expire', 'delete')) return 'destructive';
    return 'read';
  }
  if (cmd === 'submodule') {
    if (has('status', 'foreach')) return 'read';
    if (has('deinit', 'absorbgitdirs')) return 'destructive';
    return 'write';
  }
  if (cmd === 'worktree') {
    if (has('list')) return 'read';
    if (has('remove', 'prune')) return 'destructive';
    return 'write';
  }
  if (cmd === 'notes') {
    if (has('list', 'show')) return 'read';
    return 'write';
  }
  if (cmd === 'bisect') {
    if (has('log', 'view', 'start', 'help')) return 'read';
    return 'write';
  }
  if (cmd === 'clean') return 'destructive';
  if (cmd === 'reset' && has('--hard', '--merge', '--keep', '--purge')) return 'destructive';
  if (cmd === 'push' && (has('--force', '-f', '--force-with-lease', '--delete') || rest.some((x) => x.startsWith(':')))) {
    return 'destructive';
  }
  if (cmd === 'gc' && has('--prune', '--aggressive')) return 'destructive';
  if (cmd === 'fetch' || cmd === 'clone' || cmd === 'pull' || cmd === 'commit' || cmd === 'add') return 'write';
  return 'write';
}

const GH_READ_COMMANDS: Record<string, Set<string>> = {
  auth: new Set(['status']),
  config: new Set(['list', 'get']),
  repo: new Set(['view', 'list']),
  issue: new Set(['view', 'list']),
  pr: new Set(['view', 'list', 'checks', 'diff']),
  run: new Set(['view', 'list']),
  release: new Set(['view', 'list']),
  workflow: new Set(['list', 'view']),
  search: new Set(['repos', 'issues', 'code', 'users', 'commits', 'prs']),
  org: new Set(['view', 'list']),
  label: new Set(['list']),
  gist: new Set(['list', 'view']),
  variable: new Set(['list', 'get']),
  secret: new Set(['list']),
  extension: new Set(['list']),
};

const GH_DESTRUCTIVE = new Set([
  'repo delete', 'release delete', 'issue delete', 'gist delete', 'secret delete',
  'variable delete', 'workflow disable', 'extension remove', 'auth logout',
]);

const GH_VALUE_FLAGS = new Set([
  '--hostname', '--repo', '--user', '-R', '--limit', '-L', '--method', '-X',
  '--field', '-f', '--raw-field', '-F', '--input', '--template', '--jq', '-q',
  '--header', '-H', '--json', '--query', '-t',
]);

export function classifyGh(argv: string[]): Risk {
  const args = stripLeader(argv.map(String), 'gh');
  if (args.some((a) => a === '--exec' || a.startsWith('--exec='))) {
    throw new Error('gh 参数 --exec 被策略禁止');
  }
  const positional: string[] = [];
  let method = '';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { positional.push(...args.slice(i + 1)); break; }
    if (a.startsWith('--method=')) { method = a.slice('--method='.length).toUpperCase(); continue; }
    if (a === '--method' || a === '-X') {
      if (args[i + 1] !== undefined) method = String(args[i + 1]).toUpperCase();
      i++;
      continue;
    }
    if (GH_VALUE_FLAGS.has(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    positional.push(a);
  }
  const cmd = positional[0] ?? '';
  const sub = positional[1] ?? '';
  if (cmd === 'api') {
    if (!method || method === 'GET' || method === 'HEAD') return 'read';
    if (method === 'DELETE') return 'destructive';
    return 'write';
  }
  const pair = `${cmd} ${sub}`;
  if (GH_DESTRUCTIVE.has(pair)) return 'destructive';
  if (GH_READ_COMMANDS[cmd]?.has(sub)) return 'read';
  if (cmd === 'status' || cmd === 'version' || cmd === 'help') return 'read';
  return 'write';
}

export function authorize(cfg: SourcecodeConfigSection, risk: Risk, confirmed: boolean): PolicyDecision {
  if (risk === 'read') return { ok: true };
  if (!cfg.allowWrite) {
    return { ok: false, reason: '默认只读：需开启 worlds.cortico-world-sourcecode.allowWrite 并传 confirm=true' };
  }
  if (confirmed !== true) {
    return { ok: false, reason: '写操作必须显式传 confirm=true' };
  }
  if (risk === 'destructive' && !cfg.allowDestructive) {
    return { ok: false, reason: '破坏性操作需额外开启 worlds.cortico-world-sourcecode.allowDestructive' };
  }
  return { ok: true };
}
