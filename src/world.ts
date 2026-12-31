/** World implementation: tools, WebUI panel and environment prompt variables. */
import { SOURCECODE_CONFIG_GROUP, type SourcecodeConfigSection } from './config.ts';
import { SourcecodeService } from './service.ts';
import { buildTools } from './tools.ts';

export class SourcecodeWorld {
  readonly id = 'cortico-world-sourcecode';
  private readonly cfg: SourcecodeConfigSection;
  private readonly service: SourcecodeService;

  constructor(cfg: SourcecodeConfigSection) {
    this.cfg = cfg;
    this.service = new SourcecodeService(cfg);
  }

  envPromptVars(): Record<string, string> {
    return {
      'sourcecode.roots': this.cfg.rootsText || 'E:\\sourcecode',
      'sourcecode.allowWrite': this.cfg.allowWrite === true ? 'true' : 'false',
      'sourcecode.allowDestructive': this.cfg.allowDestructive === true ? 'true' : 'false',
      'sourcecode.allowAutoWrite': this.cfg.allowAutoWrite === true ? 'true' : 'false',
    };
  }

  tools() {
    return buildTools(this.service, this.cfg);
  }

  webUi(language?: string): Record<string, unknown> {
    const zh = !language || language.startsWith('zh');
    return {
      label: zh ? '源码仓库管理' : 'Sourcecode Repos',
      panels: [
        {
          id: 'repos',
          title: zh ? '仓库与策略' : 'Repositories & policy',
          description: zh ? '只读查看已管理的源码仓库与当前权限策略。' : 'Read-only view of managed repositories and policy.',
          getMethods: ['summary', 'repos'],
        },
      ],
      invoke: async (panel: string, method: string, args: unknown[]) => {
        if (panel !== 'repos') throw new Error('未知面板');
        if (method === 'summary') {
          const items = this.service.list({ includeDirs: true }).repos as Array<{ hasGit: boolean }>;
          return {
            policy: this.service.policySummary(),
            count: items.length,
            repoCount: items.filter((i) => i.hasGit).length,
          };
        }
        if (method === 'repos') {
          const limit = Math.min(500, Math.max(1, Number((args?.[0] as { limit?: number })?.limit) || 50));
          const offset = Math.max(0, Number((args?.[0] as { offset?: number })?.offset) || 0);
          const r = this.service.list({ includeDirs: true });
          const all = r.repos as unknown[];
          return { ...r, count: all.length, offset, limit, repos: all.slice(offset, offset + limit) };
        }
        throw new Error('未知方法');
      },
      config: [SOURCECODE_CONFIG_GROUP],
    };
  }

  async start(): Promise<void> {
    if (this.cfg.autoReconcile === true) {
      try { this.service.list({ detailed: false }); } catch { /* 只读扫描失败不阻断启动 */ }
    }
  }

  async stop(): Promise<void> { /* 无后台任务 */ }
}
