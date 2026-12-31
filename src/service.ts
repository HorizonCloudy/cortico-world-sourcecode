/** Core service: repository inventory, file access, git/gh execution and policy gates. */
import { execFile } from 'node:child_process';
import {
  closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { SourcecodeConfigSection } from './config.ts';
import { authorize, classifyGit, classifyGh, isInside, parseRoots, resolveInsideRoots, type Risk } from './policy.ts';

export const MAX_OUTPUT_CHARS = 8000;
export const MAX_READ_BYTES = 256 * 1024;
const MAX_TREE_ENTRIES = 400;

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type Runner = (
  bin: 'git' | 'gh',
  args: string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<CommandResult>;

export interface ServiceOptions {
  runner?: Runner;
  roots?: string[];
  trashDir?: string;
  now?: () => Date;
}

export class PolicyError extends Error {
  readonly code = 'POLICY_DENIED';
}

export const defaultRunner: Runner = (bin, args, cwd, timeoutMs, signal) => new Promise((done) => {
  execFile(bin, args, { cwd, timeout: timeoutMs, windowsHide: true, shell: false, maxBuffer: 1024 * 1024, signal },
    (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: unknown; signal?: unknown }) | null;
      const code = e && typeof e.code === 'number' ? Number(e.code) : e ? 1 : 0;
      const extra = e ? `[exec error] ${e.message}${e.signal ? ` (signal ${String(e.signal)})` : ''}` : '';
      const errText = [String(stderr ?? ''), extra].filter(Boolean).join('\n');
      done({ code, stdout: String(stdout ?? ''), stderr: errText });
    });
});

function trimOutput(text: string): string {
  const s = text.trimEnd();
  return s.length > MAX_OUTPUT_CHARS ? s.slice(0, MAX_OUTPUT_CHARS) + '\n...[输出已截断]' : s;
}

function stamp(d: Date): string {
  return d.toISOString().replace(/[:.]/g, '-');
}

export class SourcecodeService {
  readonly cfg: SourcecodeConfigSection;
  private readonly rootsOverride?: string[];
  private readonly runner: Runner;
  private readonly trashDir?: string;
  private readonly now: () => Date;

  constructor(cfg: SourcecodeConfigSection, opts: ServiceOptions = {}) {
    this.cfg = cfg;
    this.rootsOverride = opts.roots;
    this.runner = opts.runner ?? defaultRunner;
    this.trashDir = opts.trashDir;
    this.now = opts.now ?? (() => new Date());
  }

  /** Re-read cfg.rootsText on each access so 'x-hot' edits take effect without restart. */
  private get roots(): string[] {
    return this.rootsOverride ?? parseRoots(this.cfg.rootsText);
  }

  getRoots(): string[] {
    return [...this.roots];
  }

  policySummary(): Record<string, unknown> {
    return {
      roots: this.roots,
      allowWrite: this.cfg.allowWrite === true,
      allowDestructive: this.cfg.allowDestructive === true,
      allowAutoWrite: this.cfg.allowAutoWrite === true,
      default: 'read-only',
      confirmRequiredForWrites: true,
      note: '旧配置键 allowWriteCommands / allowDestructiveCommands 不再单独授权。',
    };
  }

  private gate(risk: Risk, confirm: boolean, extra?: PolicyDecisionExtra): void {
    const d = authorize(this.cfg, risk, confirm);
    if (!d.ok) throw new PolicyError(d.reason);
    if (extra && !extra.ok) throw new PolicyError(extra.reason);
  }

  private timeoutMs(): number {
    const n = Number(this.cfg.gitTimeoutSec);
    return Number.isFinite(n) && n > 0 ? Math.floor(n * 1000) : 30000;
  }

  private async exec(bin: 'git' | 'gh', args: string[], cwd: string, signal?: AbortSignal): Promise<CommandResult> {
    const r = await this.runner(bin, args, cwd, this.timeoutMs(), signal);
    return { code: r.code, stdout: trimOutput(r.stdout), stderr: trimOutput(r.stderr) };
  }

  /** Read-only repository inventory; includeDirs=true also lists non-git top-level directories. */
  list(opts: { detailed?: boolean; depth?: number; includeDirs?: boolean } = {}): Record<string, unknown> {
    const maxDepth = Math.min(5, Math.max(1, (opts.depth ?? Number(this.cfg.scanDepth)) || 2));
    const repos: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    for (const root of this.roots) {
      if (!existsSync(root)) continue;
      const visit = (dir: string, depth: number) => {
        let entries: string[];
        try { entries = readdirSync(dir, { withFileTypes: true }).map((e) => e.name); } catch { return; }
        if (entries.includes('.git')) {
          seen.add(resolve(dir));
          repos.push({ name: basename(dir), path: dir, root, hasGit: true, depth });
          return;
        }
        if (depth >= maxDepth) return;
        for (const e of entries) {
          if (e.startsWith('.')) continue;
          const p = join(dir, e);
          try { if (statSync(p).isDirectory()) visit(p, depth + 1); } catch { /* skip */ }
        }
        if (opts.includeDirs && depth === 0) {
          for (const e of entries) {
            if (e.startsWith('.')) continue;
            const p = join(root, e);
            try {
              if (statSync(p).isDirectory() && !seen.has(resolve(p))) {
                seen.add(resolve(p));
                repos.push({ name: e, path: p, root, hasGit: false, depth: 1 });
              }
            } catch { /* skip */ }
          }
        }
      };
      visit(root, 0);
    }
    return { roots: this.roots, count: repos.length, repos };
  }

  /** Read-only inspection of a repository or path. */
  async inspect(target: string, opts: { gitStatus?: boolean; treeDepth?: number } = {}): Promise<Record<string, unknown>> {
    const { abs } = resolveInsideRoots(this.roots, target);
    const st = statSync(abs);
    const out: Record<string, unknown> = {
      path: abs,
      isDirectory: st.isDirectory(),
      size: st.size,
      hasGit: st.isDirectory() && existsSync(join(abs, '.git')),
    };
    if (out.hasGit && opts.gitStatus !== false) {
      const status = await this.exec('git', ['status', '--porcelain', '-b'], abs);
      const log = await this.exec('git', ['log', '-1', '--oneline'], abs);
      out.gitStatus = status.code === 0 ? status.stdout : status.stderr;
      out.lastCommit = log.code === 0 ? log.stdout : '';
    }
    if (st.isDirectory()) {
      const depth = Math.min(3, Math.max(0, opts.treeDepth ?? 1));
      const entries: string[] = [];
      const walk = (dir: string, d: number) => {
        if (entries.length >= MAX_TREE_ENTRIES) return;
        let items;
        try { items = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const it of items) {
          if (entries.length >= MAX_TREE_ENTRIES) break;
          if (it.name === '.git') continue;
          const p = join(dir, it.name);
          entries.push(relative(abs, p));
          if (it.isDirectory() && d < depth) walk(p, d + 1);
        }
      };
      walk(abs, 0);
      out.entries = entries;
      out.entriesTruncated = entries.length >= MAX_TREE_ENTRIES;
    }
    return out;
  }

  /** Read a text file inside roots. Binary files rejected; credential-like names flagged. */
  readFile(path: string, opts: { maxBytes?: number } = {}): Record<string, unknown> {
    const { abs } = resolveInsideRoots(this.roots, path);
    if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(`文件不存在：${path}`);
    const maxBytes = Math.min(1024 * 1024, Math.max(1, opts.maxBytes ?? MAX_READ_BYTES));
    const size = statSync(abs).size;
    const readLen = Math.min(size, maxBytes);
    const fd = openSync(abs, 'r');
    let buf: Buffer;
    try {
      buf = Buffer.alloc(readLen);
      const n = readSync(fd, buf, 0, readLen, 0);
      buf = buf.subarray(0, n);
    } finally {
      closeSync(fd);
    }
    if (buf.subarray(0, Math.min(buf.length, 8192)).includes(0)) {
      throw new Error(`疑似二进制文件，拒绝按文本读取：${path}`);
    }
    const sensitive = isSensitiveName(basename(abs));
    const out: Record<string, unknown> = {
      path: abs,
      bytes: size,
      truncated: size > maxBytes,
      sensitive,
      text: buf.toString('utf8'),
    };
    if (sensitive) out.warning = '文件可能包含密钥或凭据，请谨慎处理与转发';
    return out;
  }

  /** Write a text file inside roots. Denied unless allowWrite + confirm. */
  writeFile(
    path: string,
    content: string,
    opts: { confirm?: boolean; createDirs?: boolean } = {},
  ): Record<string, unknown> {
    this.gate('write', opts.confirm === true);
    const { abs } = resolveInsideRoots(this.roots, path);
    if (opts.createDirs !== false && !existsSync(dirname(abs))) {
      mkdirSync(dirname(abs), { recursive: true });
    }
    const parent = realpathSafe(dirname(abs));
    if (!this.roots.some((r) => isInside(realpathSafe(r), parent))) {
      throw new Error('目标父目录越界');
    }
    writeFileSync(abs, content, 'utf8');
    return { ok: true, path: abs, bytes: Buffer.byteLength(content, 'utf8') };
  }

  /** Clone a remote repository into a direct child of a root. */
  async clone(url: string, name: string, opts: { confirm?: boolean; branch?: string; depth?: number; signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    this.gate('write', opts.confirm === true);
    if (!/^(https?:\/\/|ssh:\/\/|git@)[^\s]+$/.test(url)) {
      throw new Error('仅支持 https/http/ssh/git@ 远程地址，禁止本地路径');
    }
    if (!/^[A-Za-z0-9._-]+$/.test(name)) {
      throw new Error('仓库名仅允许字母、数字、点、下划线和连字符');
    }
    const { abs, root } = resolveInsideRoots(this.roots, name);
    if (!samePath(realpathSafe(dirname(abs)), realpathSafe(root))) {
      throw new Error('克隆目标必须是源码根目录的直接子目录');
    }
    if (existsSync(abs)) throw new Error(`目标已存在：${abs}`);
    const args = ['clone', '--no-pager'];
    if (opts.depth && Number.isInteger(opts.depth) && opts.depth > 0) args.push('--depth', String(opts.depth));
    if (opts.branch) args.push('--branch', opts.branch);
    args.push(url, abs);
    const r = await this.exec('git', args, root, opts.signal);
    return { ok: r.code === 0, code: r.code, path: abs, stdout: r.stdout, stderr: r.stderr };
  }

  /** Update a single repo with fetch + fast-forward only; skips dirty worktrees. */
  async update(target: string, opts: { confirm?: boolean; mode?: 'fetch' | 'pull'; signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    this.gate('write', opts.confirm === true);
    const { abs } = resolveInsideRoots(this.roots, target);
    if (!existsSync(join(abs, '.git'))) throw new Error('目标不是 git 仓库');
    const status = await this.exec('git', ['status', '--porcelain'], abs, opts.signal);
    if (status.code !== 0) return { ok: false, skipped: true, reason: 'git status 失败', stderr: status.stderr };
    if (status.stdout.trim()) return { ok: false, skipped: true, reason: '工作区有未提交改动，已跳过' };
    const fetch = await this.exec('git', ['fetch', '--prune'], abs, opts.signal);
    if (fetch.code !== 0) return { ok: false, code: fetch.code, stderr: fetch.stderr };
    if (opts.mode === 'fetch') return { ok: true, mode: 'fetch', stdout: fetch.stdout };
    const merge = await this.exec('git', ['merge', '--ff-only', '@{u}'], abs, opts.signal);
    return { ok: merge.code === 0, code: merge.code, mode: 'pull', stdout: merge.stdout, stderr: merge.stderr };
  }

  /** Move a repository into quarantine trash instead of permanent deletion. */
  delete(target: string, opts: { confirm?: boolean } = {}): Record<string, unknown> {
    this.gate('destructive', opts.confirm === true);
    const { abs, root } = resolveInsideRoots(this.roots, target);
    if (!samePath(realpathSafe(dirname(abs)), realpathSafe(root))) throw new Error('只能删除源码根目录下的直接子项');
    const name = basename(abs);
    if (name.startsWith('.')) throw new Error('禁止删除隐藏目录');
    if (!existsSync(abs)) throw new Error(`目标不存在：${abs}`);
    const trash = this.trashDir ?? join(root, '.sourcecode-trash');
    mkdirSync(trash, { recursive: true });
    const trashReal = realpathSafe(trash);
    if (!isInside(realpathSafe(root), trashReal)) throw new Error('回收目录越界');
    let dest = join(trash, `${stamp(this.now())}-${name}`);
    let n = 1;
    while (existsSync(dest)) dest = join(trash, `${stamp(this.now())}-${name}-${n++}`);
    renameSync(abs, dest);
    return { ok: true, movedTo: dest };
  }

  /** Batch update all repos; requires allowWrite + allowAutoWrite + confirm. */
  async sync(opts: { confirm?: boolean; mode?: 'fetch' | 'pull'; limit?: number; signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    this.gate('write', opts.confirm === true, {
      ok: this.cfg.allowWrite === true && this.cfg.allowAutoWrite === true,
      reason: '批量自动写入需同时开启 allowWrite 与 allowAutoWrite',
    });
    const repos = (this.list({ detailed: false }).repos as Array<{ path: string; name: string }>).slice(0, opts.limit ?? 50);
    const results: Array<Record<string, unknown>> = [];
    let aborted = false;
    for (const r of repos) {
      if (opts.signal?.aborted) { aborted = true; break; }
      try {
        results.push({ name: r.name, ...await this.update(r.path, { confirm: true, mode: opts.mode, signal: opts.signal }) });
      } catch (e) {
        results.push({ name: r.name, ok: false, error: (e as Error).message });
      }
    }
    return {
      ok: !aborted && results.every((r) => r.ok === true || r.skipped === true),
      aborted,
      processed: results.length,
      total: repos.length,
      updated: results.filter((r) => r.ok === true).length,
      skipped: results.filter((r) => r.skipped === true).length,
      failed: results.filter((r) => r.ok === false && !r.skipped).length,
      results,
    };
  }

  /** Run arbitrary git command inside roots, risk-classified. */
  async runGit(args: string[], opts: { repo?: string; confirm?: boolean; cwd?: string; signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    if (!Array.isArray(args) || args.length === 0) throw new Error('args 不能为空');
    const risk = classifyGit(args);
    this.gate(risk, opts.confirm === true);
    if (risk !== 'read') this.assertNoExternalPaths(args);
    const cwd = this.resolveCwd(opts.repo ?? opts.cwd);
    const r = await this.exec('git', args, cwd, opts.signal);
    return { ok: r.code === 0, code: r.code, risk, cwd, stdout: r.stdout, stderr: r.stderr };
  }

  /** Run arbitrary gh command, risk-classified. */
  async runGh(args: string[], opts: { repo?: string; confirm?: boolean; signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    if (!Array.isArray(args) || args.length === 0) throw new Error('args 不能为空');
    const risk = classifyGh(args);
    this.gate(risk, opts.confirm === true);
    const cwd = this.resolveCwd(opts.repo);
    const r = await this.exec('gh', args, cwd, opts.signal);
    return { ok: r.code === 0, code: r.code, risk, cwd, stdout: r.stdout, stderr: r.stderr };
  }

  private resolveCwd(target?: string): string {
    if (!target) return this.roots[0];
    const { abs } = resolveInsideRoots(this.roots, target);
    return abs;
  }

  private assertNoExternalPaths(args: string[]): void {
    for (const a of args) {
      if (isAbsolute(a) && !this.roots.some((r) => isInside(r, a))) {
        throw new Error(`git 参数含源码根目录外绝对路径：${a}`);
      }
    }
  }
}

interface PolicyDecisionExtra { ok: boolean; reason?: string }

function realpathSafe(p: string): string {
  try { return realpathSync(p); } catch { return resolve(p); }
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function isSensitiveName(name: string): boolean {
  return /^\.env(\.|$)/i.test(name)
    || /\.(pem|key|p12|pfx|keystore)$/i.test(name)
    || /^(id_rsa|id_ed25519|id_ecdsa|credentials\.json|secrets\.json)$/i.test(name);
}
