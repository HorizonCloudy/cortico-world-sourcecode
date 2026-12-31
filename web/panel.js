/**
 * Sourcecode Repos panel bundle.
 * Plain prebuilt ES module served as-is by the host; all external values use textContent.
 */
const h = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
};

const pill = (text, tone) => h('span', `sc-pill${tone ? ` sc-${tone}` : ''}`, text);
const errText = (e) => (e && e.message ? e.message : String(e));

const PAGE_SIZE = 50;

const TEXT = {
  zh: {
    refresh: '刷新', prev: '上一页', next: '下一页',
    allowWrite: '允许写入', allowDestructive: '允许破坏性', allowAutoWrite: '允许批量写入',
    on: '开', off: '关', repos: '仓库', dirTag: '目录',
    page: (total, from, to) => `${total} 项 · 显示 ${from}-${to}`,
    empty: '当前页无项目',
    policyFail: (m) => `策略读取失败：${m}`,
    listFail: (m) => `读取失败：${m}`,
  },
  en: {
    refresh: 'Refresh', prev: 'Prev', next: 'Next',
    allowWrite: 'allowWrite', allowDestructive: 'allowDestructive', allowAutoWrite: 'allowAutoWrite',
    on: 'on', off: 'off', repos: 'repos', dirTag: 'dir',
    page: (total, from, to) => `${total} items · showing ${from}-${to}`,
    empty: 'No items on this page',
    policyFail: (m) => `Policy load failed: ${m}`,
    listFail: (m) => `Load failed: ${m}`,
  },
};

async function mountRepos(ctx) {
  const t = (!ctx.language || String(ctx.language).startsWith('zh')) ? TEXT.zh : TEXT.en;
  const root = ctx.root;
  root.classList.add('sc-panel');
  let offset = 0;
  let total = 0;

  const policy = h('div', 'sc-policy');
  const toolbar = h('div', 'sc-toolbar');
  const refresh = h('button', 'sc-btn', t.refresh);
  const prev = h('button', 'sc-btn', t.prev);
  const next = h('button', 'sc-btn', t.next);
  const pageInfo = h('span', 'sc-status');
  toolbar.append(refresh, prev, next, pageInfo);

  const list = h('div', 'sc-list');
  root.append(policy, toolbar, list);

  async function loadPolicy() {
    policy.replaceChildren();
    try {
      const s = await ctx.invoke('summary', []);
      const p = s.policy || {};
      const badge = (label, on) => pill(`${label}: ${on ? t.on : t.off}`, on ? 'warn' : 'ok');
      policy.append(
        badge(t.allowWrite, p.allowWrite),
        badge(t.allowDestructive, p.allowDestructive),
        badge(t.allowAutoWrite, p.allowAutoWrite),
        pill(`${t.repos}: ${s.repoCount ?? s.count}`, 'plain'),
        h('span', 'sc-mono sc-muted', (p.roots || []).join(' ; ')),
      );
      total = Number(s.count) || 0;
    } catch (e) {
      policy.replaceChildren(h('span', 'sc-bad', t.policyFail(errText(e))));
    }
  }

  async function loadRepos() {
    list.replaceChildren();
    try {
      const r = await ctx.invoke('repos', [{ limit: PAGE_SIZE, offset }]);
      total = Number(r.count) || 0;
      pageInfo.textContent = total === 0 ? t.empty : t.page(total, offset + 1, Math.min(offset + PAGE_SIZE, total));
      prev.disabled = offset === 0;
      next.disabled = offset + PAGE_SIZE >= total;
      for (const repo of r.repos || []) {
        const row = h('div', 'sc-row');
        row.append(
          h('span', 'sc-name', repo.name),
          pill(repo.hasGit ? 'git' : t.dirTag, repo.hasGit ? 'ok' : 'plain'),
          h('span', 'sc-mono sc-muted', repo.path),
        );
        list.append(row);
      }
      if (!r.repos || r.repos.length === 0) list.append(h('div', 'sc-status', t.empty));
    } catch (e) {
      pageInfo.textContent = t.listFail(errText(e));
    }
  }

  const reload = async () => { await Promise.all([loadPolicy(), loadRepos()]); };
  refresh.addEventListener('click', reload);
  prev.addEventListener('click', () => { offset = Math.max(0, offset - PAGE_SIZE); loadRepos(); });
  next.addEventListener('click', () => { if (offset + PAGE_SIZE < total) { offset += PAGE_SIZE; loadRepos(); } });
  await reload();
}

export default {
  panels: {
    repos: { mount: mountRepos },
  },
};
