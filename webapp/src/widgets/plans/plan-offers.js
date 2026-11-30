// Slugs are internal identity, not display copy, so the numbers seen by the
// buyer (¥59 / ¥99 / ¥159) live in `price_fen` — never in the slug.
//
// These four are deliberately *new* slugs. `catsco-personal` and `catsco-pro`
// already exist in production at ¥399 and ¥799 with 34 live buyers; creating a
// ¥99 package under the same slug would overwrite those rows
// (`ON CONFLICT(slug) DO UPDATE`) and silently cut what those buyers paid for.
// `catsco-team-monthly` is likewise a retired name from the previous package
// line. Slugs are never shown to users, so renaming costs nothing.
// `plan_tier` is the rung on the upgrade ladder; 0 means "not on the ladder".
// The server is the source of truth once the catalogue loads — these values only
// keep the drafts self-consistent while the catalogue is unavailable.
export const personalPlanOffers = [
  { id: -59, slug: 'catsco-basic', name: '基础版', description: '适合提炼资料重点、起草邮件和文案。', price_fen: 5900, currency: 'CNY', sale_state: 'public', duration_days: 30, plan_tier: 1 },
  { id: -99, slug: 'catsco-standard', name: '个人版', description: '适合每天整理文件、汇总数据和待办。', price_fen: 9900, currency: 'CNY', sale_state: 'public', duration_days: 30, plan_tier: 2 },
  { id: -159, slug: 'catsco-advanced', name: '专业版', description: '适合多项工作并行、持续推进项目。', price_fen: 15900, currency: 'CNY', sale_state: 'public', duration_days: 30, plan_tier: 3 },
];

const cloudNote = '云端 AI 员工运行期限与数据保留期限分别显示；请在该台机器的数据保留截止前续费，删除后原机器无法恢复。';
// Presentation is keyed by slug, which is fine: it is copy, and losing it means
// a card falls back to the catalogue's own text. Behaviour (which card is a
// renewal, which refuses a downgrade) must never be keyed by slug — the server
// sends `plan_tier` for that.
export const planPresentationOverrides = {
  'catsco-basic': {
    kicker: 'CATSCO BASIC', tagline: '轻量日常协作', actionLabel: '获取 CatsCo 基础版',
    featuresLabel: false,
    features: [
      { label: 'Office 文件处理', details: ['文档阅读与写作', '表格整理与数据汇总'] },
      '资料检索与信息整理',
      '邮件、文案与报告写作',
      '制作并发布网页与小应用',
      '文件、图片与成果预览',
      '任务进度与执行过程查看',
    ],
  },
  'catsco-standard': {
    kicker: 'CATSCO PERSONAL', tagline: '日常工作自动化', actionLabel: '获取 CatsCo 个人版',
    featuresLabel: false,
    features: [
      { label: '基础版中的全部权益，以及：', emphasis: true },
      'Agent 后台任务，持续执行',
      '授权设备、文件与工具调用',
      { label: '个人 Skill 与工作偏好', details: ['安装与管理常用 Skill', '保存工作偏好与常用流程'] },
      '持续会话，接着上次的工作',
      '任务成果集中管理与分享',
    ],
    note: cloudNote,
  },
  'catsco-advanced': {
    kicker: 'CATSCO PRO', tagline: '高频多任务协作', actionLabel: '获取 CatsCo 专业版', pro: true,
    featuresLabel: false,
    features: [
      { label: '个人版中的全部权益，以及：', emphasis: true },
      { label: 'Agent 多任务并行', details: ['资料整理与报告撰写并行推进', '多个后台任务同时执行'] },
      '复杂任务，分步持续推进',
      '跨会话检索历史工作与决策',
      '从已完成任务沉淀可复用 Skill',
      '高峰期优先响应',
    ],
    note: cloudNote,
  },
};

export const teamPlanOffer = { id: -599, slug: 'catsco-team', name: '团队版', price_fen: 59900, currency: 'CNY', duration_days: 30, plan_tier: 4 };
export const tokenEstimateNote = 'Token 数为估算值，实际可用量随所选模型、输入输出比例、缓存命中情况及模型价格变化。';

// Only exact catalogue matches can enter checkout. Display drafts never replace server prices.
export function resolvePlanOffers(offers, catalog, enabled = true) {
  return offers.map(offer => {
    const match = enabled && catalog.find(plan => Number(plan.id) > 0 && plan.slug === offer.slug
      && Number(plan.price_fen) === offer.price_fen
      && Number(plan.duration_days || 30) === offer.duration_days
      && (plan.currency || 'CNY') === offer.currency);
    if (!match) return { ...offer, catalogUnavailable: true };
    // A catalogue can still sell the previous allowance at the same price.
    if (offer.monthlyCredits && Number(match.model_credit_units) !== offer.monthlyCredits * 1_000_000) {
      return { ...match, useCatalogPresentation: true };
    }
    return { ...match, description: offer.description ?? match.description };
  });
}

// A staged offer must not hide a product the server still sells. Use the
// catalogue's presentation too, so old prices never inherit draft quota claims.
export function salePlansForOffers(offers, catalog, enabled = true) {
  const resolved = resolvePlanOffers(offers, catalog, enabled);
  const fromCatalog = plan => {
    // Closing sales must not discard approved copy for an otherwise exact
    // product match. Different prices and legacy products keep catalogue copy.
    const presented = resolvePlanOffers(offers, [plan]).find(item => !item.catalogUnavailable);
    return { ...(presented || plan), useCatalogPresentation: !presented || Boolean(presented.useCatalogPresentation), ...(!enabled ? { catalogUnavailable: true } : {}) };
  };
  if (catalog.length && !resolved.some(plan => !plan.catalogUnavailable)) {
    return catalog.map(fromCatalog);
  }
  const remaining = new Set(catalog);
  const plans = resolved.flatMap(plan => {
    const sameSlug = catalog.filter(item => item.slug === plan.slug);
    sameSlug.forEach(item => remaining.delete(item));
    if (!plan.catalogUnavailable) {
      return [plan, ...sameSlug.filter(item => item.id !== plan.id).map(fromCatalog)];
    }
    return sameSlug.length ? sameSlug.map(fromCatalog) : [plan];
  });
  return [...plans, ...Array.from(remaining, fromCatalog)];
}
