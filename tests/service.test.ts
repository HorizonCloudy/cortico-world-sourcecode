/** Minimal automated coverage: normal path, boundary cases and error inputs. */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SOURCECODE_DEFAULTS, type SourcecodeConfigSection } from '../src/config.ts';
import { classifyGit, classifyGh, parseRoots, resolveInsideRoots } from '../src/policy.ts';
import { defaultRunner, SourcecodeService, type CommandResult, type Runner } from '../src/service.ts';
import { buildTools } from '../src/tools.ts';

interface Harness {
  root: string;
  cfg: SourcecodeConfigSection;
  calls: Array<{ bin: string; args: string[]; cwd: string }>;
  runner: Runner;
  service: SourcecodeService;
  cleanup: () => void;
}

function makeHarness(overrides: Partial<SourcecodeConfigSection> = {}, result: Partial<CommandResult> = {}): Harness {
  const root = mkdtempSync(join(tmpdir(), 'sc-test-'));
  mkdirSync(join(root, 'repo-a', '.git'), { recursive: true });
  mkdirSync(join(root, 'repo-b'), { recursive: true });
  writeFileSync(join(root, 'repo-a', 'README.md'), 'hello world');
  const calls: Array<{ bin: string; args: string[]; cwd: string }> = [];
  const runner: Runner = async (bin, args, cwd) => {
    calls.push({ bin, args, cwd });
    return { code: result.code ?? 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  };
  const cfg: SourcecodeConfigSection = { ...SOURCECODE_DEFAULTS, rootsText: root, ...overrides };
  const service = new SourcecodeService(cfg, { roots: [root], runner });
  return { root, cfg, calls, runner, service, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('normal path: list, inspect and readFile work with default read-only config', async () => {
  const h = makeHarness();
  try {
    const list = h.service.list();
    assert.equal(list.count, 1);
    assert.deepEqual((list.repos as Array<{ name: string }>).map((r) => r.name), ['repo-a']);
    const info = await h.service.inspect('repo-a', { gitStatus: false, treeDepth: 1 });
    assert.equal(info.hasGit, true);
    assert.ok((info.entries as string[]).includes('README.md'));
    const file = h.service.readFile('repo-a/README.md');
    assert.equal(file.text, 'hello world');
    assert.equal(h.calls.length, 0, 'readFile/list must not spawn git');
    assert.equal(h.service.policySummary().allowWrite, false);
  } finally { h.cleanup(); }
});

test('normal path: read-only git/gh commands pass; risk classification covers write and destructive', async () => {
  const h = makeHarness({}, { stdout: 'ok\n' });
  try {
    const g = await h.service.runGit(['status', '--short'], { repo: 'repo-a' });
    assert.equal(g.ok, true);
    assert.equal(g.risk, 'read');
    assert.equal(h.calls[0].bin, 'git');
    assert.equal(h.calls[0].cwd, join(h.root, 'repo-a'));
    const gh = await h.service.runGh(['repo', 'view']);
    assert.equal(gh.risk, 'read');
    assert.equal(h.calls[1].bin, 'gh');
    assert.equal(classifyGit(['commit', '-m', 'x']), 'write');
    assert.equal(classifyGit(['reset', '--hard']), 'destructive');
    assert.equal(classifyGit(['push', 'origin', ':main']), 'destructive');
    assert.equal(classifyGit(['branch', '-D', 'old']), 'destructive');
    assert.equal(classifyGh(['api', '-X', 'DELETE', 'repos/a/b']), 'destructive');
    assert.equal(classifyGh(['api', '--method=DELETE', 'repos/a/b']), 'destructive');
    assert.equal(classifyGh(['api', '--method=POST', 'repos/a/b/issues']), 'write');
    assert.equal(classifyGh(['pr', 'create', '--title', 'x']), 'write');
  } finally { h.cleanup(); }
});

test('default-deny: writes, clones, deletes and write commands are blocked without explicit opt-in', async () => {
  const h = makeHarness({}, { stdout: 'should not run' });
  try {
    const tools = Object.fromEntries(buildTools(h.service, h.cfg).map((t) => [t.name, t.handler]));
    const r1 = JSON.parse(await tools.sourcecode_write({ path: 'repo-a/new.txt', content: 'x', confirm: true }));
    assert.equal(r1.code, 'POLICY_DENIED');
    const r2 = JSON.parse(await tools.git_run({ args: ['commit', '-m', 'x'], confirm: true }));
    assert.equal(r2.code, 'POLICY_DENIED');
    const r3 = JSON.parse(await tools.sourcecode_delete({ target: 'repo-a', confirm: true }));
    assert.equal(r3.code, 'POLICY_DENIED');
    const r4 = JSON.parse(await tools.sourcecode_sync({ confirm: true }));
    assert.equal(r4.code, 'POLICY_DENIED');
    assert.equal(h.calls.length, 0, 'no command should run when policy denies');
    await assert.rejects(() => h.service.clone('https://example.com/a.git', 'a', { confirm: false }), /默认只读/);
  } finally { h.cleanup(); }
});

test('opt-in writes: confirm required, destructive needs second flag, delete quarantines', () => {
  const h = makeHarness({ allowWrite: true, allowDestructive: true, allowAutoWrite: true });
  try {
    assert.throws(() => h.service.writeFile('repo-a/new.txt', 'x'), /confirm=true/);
    const w = h.service.writeFile('repo-a/new.txt', 'x', { confirm: true });
    assert.equal(w.ok, true);
    assert.equal(h.service.readFile('repo-a/new.txt').text, 'x');
    const d = h.service.delete('repo-b', { confirm: true });
    assert.ok(String(d.movedTo).includes('.sourcecode-trash'));
    assert.equal(h.service.readFile('repo-a/new.txt').text, 'x');
  } finally { h.cleanup(); }
});

test('boundary: path traversal, symlink escape, local clone URL and dangerous git flags are rejected', async () => {
  const h = makeHarness({ allowWrite: true, allowDestructive: true });
  try {
    assert.throws(() => resolveInsideRoots([h.root], '../outside'), /越界/);
    assert.throws(() => resolveInsideRoots([h.root], 'E:\\Windows'), /越界/);
    assert.throws(() => h.service.readFile('repo-a/../../outside.txt'), /越界/);
    await assert.rejects(() => h.service.clone('E:/local/repo', 'x', { confirm: true }), /仅支持/);
    await assert.rejects(() => h.service.clone('https://example.com/a.git', '../evil', { confirm: true }), /仓库名|越界/);
    assert.throws(() => h.service.delete('.sourcecode-trash', { confirm: true }), /隐藏目录/);
    await assert.rejects(() => h.service.runGit(['-c', 'core.hooksPath=/tmp', 'status'], { confirm: true }), /被策略禁止/);
    await assert.rejects(() => h.service.runGit(['config', '--global', 'core.hooksPath', '/tmp'], { confirm: true }), /被策略禁止/);
    await assert.rejects(() => h.service.runGit(['config', 'core.hooksPath', '/tmp'], { confirm: true }), /危险配置键/);
    await assert.rejects(() => h.service.runGit(['clone', 'https://example.com/a.git', 'E:/evil'], { confirm: true }), /sourcecode_clone/);
    await assert.rejects(() => h.service.runGit(['init', 'E:/evil'], { confirm: true }), /sourcecode_clone/);
    await assert.rejects(() => h.service.runGit(['worktree', 'add', 'E:/evil'], { confirm: true }), /根目录外绝对路径/);
    assert.deepEqual(parseRoots(`${h.root}\n${h.root}`), [h.root]);
    try {
      symlinkSync(tmpdir(), join(h.root, 'escape-link'), 'dir');
      assert.throws(() => resolveInsideRoots([h.root], 'escape-link/anything'), /越界/);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EPERM' && !(e as Error).message.includes('越界')) throw e;
    }
  } finally { h.cleanup(); }
});

test('error input: empty args, missing file and bad parameter types fail cleanly', async () => {
  const h = makeHarness();
  try {
    const tools = Object.fromEntries(buildTools(h.service, h.cfg).map((t) => [t.name, t.handler]));
    assert.equal(JSON.parse(await tools.git_run({ args: [] })).code, 'INPUT_OR_EXEC_ERROR');
    assert.equal(JSON.parse(await tools.sourcecode_read({ path: 'repo-a/missing.md' })).ok, false);
    assert.equal(JSON.parse(await tools.sourcecode_inspect({ target: 123 })).ok, false);
    assert.equal(JSON.parse(await tools.sourcecode_list({ limit: 'many' })).ok, false);
  } finally { h.cleanup(); }
});

test('auto sync: batch update skips dirty repos and requires allowAutoWrite', async () => {
  const h = makeHarness({ allowWrite: true, allowAutoWrite: true }, { stdout: '' });
  try {
    h.runner = async (bin, args, cwd, timeoutMs) => {
      h.calls.push({ bin, args, cwd });
      if (args[0] === 'status' && args.includes('--porcelain')) {
        return { code: 0, stdout: cwd.endsWith('repo-a') ? '?? dirty.txt\n' : '', stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    };
    h.service = new SourcecodeService(h.cfg, { roots: [h.root], runner: h.runner });
    const r = await h.service.sync({ confirm: true });
    assert.equal(r.skipped, 1);
    assert.equal(r.updated, 0);
    assert.equal(h.calls.some((c) => c.args[0] === 'fetch'), false, 'dirty repo must not be fetched');
  } finally { h.cleanup(); }
});

test('review fix S1: archive/output/ext-diff flags are never treated as read-only', async () => {
  assert.throws(() => classifyGit(['archive', '-o', 'E:/evil.tar']), /被策略禁止/);
  assert.throws(() => classifyGit(['archive', '--remote=origin', '--exec=evil']), /被策略禁止/);
  assert.throws(() => classifyGit(['diff', '--ext-diff']), /被策略禁止/);
  assert.throws(() => classifyGit(['log', '--output=/tmp/x']), /被策略禁止/);
  const h = makeHarness({ allowWrite: true }, { stdout: '' });
  try {
    const tools = Object.fromEntries(buildTools(h.service, h.cfg).map((t) => [t.name, t.handler]));
    const res = JSON.parse(await tools.git_run({ args: ['archive', '-o', '/tmp/x.tar'], confirm: true }));
    assert.equal(res.ok, false);
  } finally { h.cleanup(); }
});

test('review fix S2: gh value-taking flags do not corrupt positional subcommand', () => {
  assert.equal(classifyGh(['-R', 'owner/repo', 'pr', 'view', '1']), 'read');
  assert.equal(classifyGh(['search', '-L', '5', 'repos', 'foo']), 'read');
  assert.equal(classifyGh(['issue', 'list', '--limit=10']), 'read');
  assert.equal(classifyGh(['api', '-X', 'DELETE', 'repos/a/b']), 'destructive');
  assert.equal(classifyGh(['-R', 'owner/repo', 'pr', 'create', '--title', 'x']), 'write');
});

test('review fix S3: spawn/exec errors preserve diagnostics in stderr', async () => {
  const h = makeHarness();
  try {
    const r = await defaultRunner('git', ['status'], join(h.root, 'does-not-exist'), 5000);
    assert.notEqual(r.code, 0);
    assert.ok(r.stderr.includes('[exec error]'), `stderr should explain failure: ${JSON.stringify(r.stderr)}`);
  } finally { h.cleanup(); }
});

test('review fix S4: sync honours abort signal and defaults to 50-item batches', async () => {
  const h = makeHarness({ allowWrite: true, allowAutoWrite: true });
  try {
    const ac = new AbortController();
    ac.abort();
    const r = await h.service.sync({ confirm: true, signal: ac.signal });
    assert.equal(r.aborted, true);
    assert.equal(r.processed, 0);
    assert.equal(h.calls.length, 0);
    const tools = buildTools(h.service, h.cfg);
    assert.ok(tools.filter((t) => t.interruptible).length >= 5);
  } finally { h.cleanup(); }
});

test('review fix A1: rootsText hot edits take effect without recreating service', () => {
  const a = mkdtempSync(join(tmpdir(), 'sc-root-a-'));
  const b = mkdtempSync(join(tmpdir(), 'sc-root-b-'));
  try {
    mkdirSync(join(a, 'repo-x', '.git'), { recursive: true });
    mkdirSync(join(b, 'repo-y', '.git'), { recursive: true });
    const cfg = { ...SOURCECODE_DEFAULTS, rootsText: a };
    const service = new SourcecodeService(cfg);
    assert.deepEqual(service.getRoots(), [a]);
    cfg.rootsText = b;
    assert.deepEqual(service.getRoots(), [b]);
    assert.equal(service.list().count, 1);
    assert.equal((service.list().repos as Array<{ name: string }>)[0].name, 'repo-y');
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

test('review fix A2: delete works when root is accessed through a junction/symlink path', () => {
  const real = mkdtempSync(join(tmpdir(), 'sc-real-'));
  const linkParent = mkdtempSync(join(tmpdir(), 'sc-link-'));
  const link = join(linkParent, 'junction-root');
  try {
    symlinkSync(real, link, 'junction');
    mkdirSync(join(real, 'repo-gone', '.git'), { recursive: true });
    const cfg = { ...SOURCECODE_DEFAULTS, allowWrite: true, allowDestructive: true, rootsText: link };
    const service = new SourcecodeService(cfg, { runner: async () => ({ code: 0, stdout: '', stderr: '' }) });
    const out = service.delete('repo-gone', { confirm: true });
    assert.equal(out.ok, true);
    assert.ok(String(out.movedTo).includes('.sourcecode-trash'));
  } finally {
    rmSync(link, { force: true });
    rmSync(linkParent, { recursive: true, force: true });
    rmSync(real, { recursive: true, force: true });
  }
});

test('review fix A3 + A4: includeDirs lists non-git dirs and tool descriptions stay static', () => {
  const h = makeHarness({ allowWrite: false });
  try {
    assert.equal(h.service.list().count, 1);
    const withDirs = h.service.list({ includeDirs: true });
    assert.equal(withDirs.count, 2);
    const nonGit = (withDirs.repos as Array<{ name: string; hasGit: boolean }>).find((r) => r.name === 'repo-b');
    assert.ok(nonGit && nonGit.hasGit === false);
    const d1 = buildTools(h.service, h.cfg).map((t) => t.description);
    h.cfg.allowWrite = true;
    const d2 = buildTools(h.service, h.cfg).map((t) => t.description);
    assert.deepEqual(d1, d2);
    const onDisk = JSON.parse(readFileSync(new URL('../describe.json', import.meta.url), 'utf8')).tools.map((t: { description: string }) => t.description);
    assert.deepEqual(d1, onDisk);
  } finally { h.cleanup(); }
});

test('review fix A5: binary files rejected and credential-like files flagged', () => {
  const h = makeHarness();
  try {
    writeFileSync(join(h.root, 'repo-a', 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00]));
    assert.throws(() => h.service.readFile('repo-a/image.png'), /二进制/);
    writeFileSync(join(h.root, 'repo-a', '.env'), 'TOKEN=dummy-value');
    const r = h.service.readFile('repo-a/.env');
    assert.equal(r.sensitive, true);
    assert.ok(typeof r.warning === 'string');
    const normal = h.service.readFile('repo-a/README.md');
    assert.equal(normal.sensitive, false);
  } finally { h.cleanup(); }
});

test('review fix A6: panel switches labels by ctx.language and marks non-git rows', async () => {
  const nodes: string[] = [];
  const make = (tag: string) => {
    const node: Record<string, any> = {
      tag, className: '', textContent: '', children: [] as any[], disabled: false, listeners: {} as Record<string, any>,
      classList: { add(...cs: string[]) { node.className = cs.join(' '); } },
      append(...kids: any[]) { node.children.push(...kids); },
      replaceChildren(...kids: any[]) { node.children = kids; },
      addEventListener(ev: string, fn: any) { node.listeners[ev] = fn; },
    };
    return node;
  };
  const prevDoc = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).document = { createElement: make };
  try {
    const mod: any = await import('../web/panel.js');
    const run = async (lang: string) => {
      const root = make('div');
      const ctx = {
        language: lang, root,
        invoke: async (m: string) => m === 'summary'
          ? { policy: { allowWrite: false, roots: ['/r'] }, count: 1, repoCount: 1 }
          : { count: 1, repos: [{ name: 'plain-dir', path: '/r/plain-dir', hasGit: false }] },
      };
      await mod.default.panels.repos.mount(ctx);
      const walk = (n: any): string => [n.textContent || '', ...n.children.map(walk)].join(' ');
      return walk(root);
    };
    assert.ok((await run('zh-CN')).includes('刷新'));
    const en = await run('en-US');
    assert.ok(en.includes('Refresh') && !en.includes('刷新'));
    assert.ok(en.includes('plain-dir'));
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
  }
});
