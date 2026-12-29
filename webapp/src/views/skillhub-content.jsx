import React, { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import SkillInstallBar from './skillhub-install-bar';
import { canQueueSkill } from '../utils/skillhub-install-queue';
import { Blocks, ListChecks, Mail, MousePointer2 } from 'lucide-react';
import SlidingSegments from '../widgets/sliding-segments';
import useFirstUseTip from '../utils/use-first-use-tip';
import { AnchoredGuideLoupe } from '../widgets/guide-loupe';
import ToolbarSearch from '../widgets/toolbar-search';
import { createPortal } from 'react-dom';
import {
  Check, Clipboard, ChevronDown, Globe, Info, Trash2,
  Activity, AppWindow, AudioLines, BookOpenCheck, BriefcaseBusiness, ChartNoAxesCombined,
  ClipboardCheck, Code2, FileText, FlaskConical, Globe2, GraduationCap, Image as ImageIcon,
  Landmark, Lock, PackageMinus, PanelsTopLeft, Palette, PenLine, Save, ShieldCheck, Sparkles,
  Share2, Users,
  Wrench,
} from 'lucide-react';
import { AssistantBadge, Package, Plus, RefreshCw, Search, X } from '../widgets/desktop-icons';
import CustomSelect from '../widgets/custom-select';
import '../widgets/library-filter.css';
import LoadingState from '../widgets/loading-state';
import useDialogBehavior from '../utils/use-dialog-behavior';
import PublicationReportDialog from '../widgets/skillhub-publication-report-dialog';
import { useFeedback } from '../components/feedback-system';
import { mergeMarketplaceLibrary, useMarketplace, useMarketplaceCatalogue } from './skillhub-marketplace-state';
import { MarketplaceIntroduction } from './skillhub-marketplace-intro';
import { marketplaceApi } from '../skillhub-marketplace-api';
import { SKILL_CATEGORIES, categoryKey, readCategoryDrafts, inferSkillCategory, localizedSkillText, skillUploadedTimestamp, SkillCategoryField, SkillCategoryFilters } from './skillhub-categories';
import { skillSourceQuery } from './skillhub-presentation';
import { skillIconKey } from './skillhub-icons';
import { readSkillSort, writeSkillSort, skillSortOptions, skillAddedTimestamp, skillPublishedTimestamp, sortSkills } from './skillhub-sort';
import {
  formatSkillHubPublisher,
  formatSkillHubVersion,
  isSkillHubUpdateAvailable,
} from '../utils/skillhub-entry';

const recommendationArtwork = new Map([
  ['1287096531/xiaohongshu-longpost-01', 'xiaohongshu-longpost-01'],
  ['yii/artifact-publish', 'artifact-publish'],
  ['david/caveman', 'caveman'],
  ['yii/image-generation', 'image-generation'],
  ['yii/deepseek-web-search', 'deepseek-web-search'],
]);

function normalizeSkillSearchValue(value) {
  return String(value || '')
    .trim()
    .toLocaleLowerCase()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/');
}

const sourceLabels = { hub: 'SkillHub', own: '自有能力' };

function abilitySource(skill, presentations) {
  return skill.localOnly || presentations?.get(skill.skillId)?.privateReference ? 'own' : 'hub';
}

function hasSkillUpdate(skill, presentations) {
  return !skill.localOnly && isSkillHubUpdateAvailable(skill, presentations.get(skill.skillId)?.details);
}

export default function SkillHubContent(props) {
  const { navigate, enabled: marketplaceEnabled } = useMarketplace();
  const { embedded, qingjian, agentPickerContainer, onRegisterNavigation } = props;
  useEffect(() => onRegisterNavigation?.(navigate), [navigate, onRegisterNavigation]);
  const categoryOwner = props.categoryOwnerUID || 'guest';
  const pickerRef = useRef(null);
  // Returning from Apps mounts the tour and the navigation together. Wait
  // for the real nav node before measuring its tabs.
  const [nav, setNav] = useState(null);
  const [addTarget, setAddTarget] = useState(null);
  const [pastPicker, setPastPicker] = useState(false);
  const guidePicker = !pastPicker && props.agentOptions?.length > 1 && (!embedded || agentPickerContainer);
  const [category, setCategory] = useState(props.browseStateRef?.current?.category || '');
  const [source, setSource] = useState('');
  const [updatesOnly, setUpdatesOnly] = useState(false);
  const [unaddedOnly, setUnaddedOnly] = useState(false);
  const [selection, setSelection] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    setSource('');
    setUpdatesOnly(false);
    setUnaddedOnly(false);
    setSelection(null);
  }, [props.selectedBotUID, props.categoryOwnerUID, props.isReadOnly, props.activeSection]);
  const toggleSelection = skill => setSelection(current => {
    if (!current) return null;
    const next = new Map(current);
    if (!next.delete(skill.skillId)) next.set(skill.skillId, skill);
    return next;
  });
  const submitSelected = async () => {
    if (!selection?.size || submitting) return;
    setSubmitting(true);
    try {
      if (await props.onQueueAdditions([...selection.values()])) setSelection(null);
    } finally {
      setSubmitting(false);
    }
  };
  const savedCatalogueCategory = props.browseStateRef?.current?.catalogueCategory;
  const [catalogueCategory, setCatalogueCategory] = useState(() => {
    if (!embedded) return qingjian ? '' : 'recommended';
    return savedCatalogueCategory === 'recommended' ? '' : savedCatalogueCategory || '';
  });
  const [recommendedOnly, setRecommendedOnly] = useState(() =>
    props.browseStateRef?.current?.recommendedOnly ?? (savedCatalogueCategory === 'recommended'));
  const [recommendationsUnavailable, setRecommendationsUnavailable] = useState(false);
  const selectCatalogueCategory = (value) => {
    setRecommendationsUnavailable(false);
    setCatalogueCategory(value);
  };
  const fallBackToAll = useCallback(() => {
    setRecommendationsUnavailable(true);
    setRecommendedOnly(false);
    if (!embedded) setCatalogueCategory('');
  }, [embedded]);
  const pageRef = useRef(null);
  const restoreScrollRef = useRef(props.browseStateRef?.current?.scrollTop || 0);
  useEffect(() => {
    if (!props.browseStateRef?.current) return;
    props.browseStateRef.current.category = category;
    if (embedded) Object.assign(props.browseStateRef.current, { catalogueCategory, recommendedOnly });
  }, [category, catalogueCategory, recommendedOnly, embedded, props.browseStateRef]);
  useLayoutEffect(() => {
    const page = pageRef.current;
    const target = restoreScrollRef.current;
    if (!page || target == null) return;
    page.scrollTop = target;
    if (page.scrollTop >= target || (!props.loadingBots && !props.loadingDefinition
      && !props.loadingCatalogue && !props.loadingLibraryLocalSkills)) restoreScrollRef.current = null;
  });
  const rememberScroll = event => {
    if (restoreScrollRef.current != null) return;
    if (props.browseStateRef?.current) props.browseStateRef.current.scrollTop = event.currentTarget.scrollTop;
  };
  const cancelScrollRestore = () => { restoreScrollRef.current = null; };
  const [sortPreferences, setSortPreferences] = useState(() => ({
    owner: categoryOwner, added: readSkillSort(categoryOwner, 'added'), catalogue: embedded ? 'time-desc' : readSkillSort(categoryOwner, 'catalogue'),
  }));
  const savedSortOrders = sortPreferences.owner === categoryOwner ? sortPreferences : {
    added: readSkillSort(categoryOwner, 'added'), catalogue: embedded ? 'time-desc' : readSkillSort(categoryOwner, 'catalogue'),
  };
  const sortOrders = embedded ? { ...savedSortOrders, added: 'time-desc' } : savedSortOrders;
  const changeSort = (section, value) => {
    setSortPreferences({ ...savedSortOrders, owner: categoryOwner, [section]: value });
    writeSkillSort(categoryOwner, section, value);
  };
  const [categoryDrafts, setCategoryDrafts] = useState(() => ({ owner: categoryOwner, values: readCategoryDrafts(categoryOwner) }));
  const drafts = categoryDrafts.owner === categoryOwner ? categoryDrafts.values : readCategoryDrafts(categoryOwner);
  const categoryOf = skill => drafts[categoryKey(skill)] || inferSkillCategory(skill);
  const changeCategory = (skill, value) => {
    const values = { ...drafts, [categoryKey(skill)]: value };
    setCategoryDrafts({ owner: categoryOwner, values });
    try { localStorage.setItem(`catsco.skillhub.categories.${categoryOwner}`, JSON.stringify(values)); } catch {}
  };
  const categorizedProps = { ...props, language: 'zh-CN', sortOrders, selectedCategory: category, categoryOf, onSkillCategoryChange: changeCategory,
    source, updatesOnly: qingjian && updatesOnly && !props.isReadOnly,
    unaddedOnly: qingjian && unaddedOnly && !props.isReadOnly && props.definitionReady,
    selection, submitting, toggleSelection, onSelectionChange: setSelection, onGuideTarget: setAddTarget };
  const guardedProps = {
    ...props,
    pickerRef,
    onSelectAgent: (value) => {
      const select = () => { setPastPicker(true); props.onSelectAgent(value); };
      return navigate ? navigate(select) : select();
    },
    onChangeSection: (value) => {
      const change = () => {
        if (!embedded && value === 'added') setCategory('');
        if (!qingjian && !embedded && value === 'catalogue' && props.activeSection !== 'catalogue') selectCatalogueCategory('recommended');
        props.onChangeSection(value);
        if (value === 'added' && ['catalogue', 'add'].includes(props.tourStep)) props.onTourStep('added');
      };
      if (navigate) navigate(change); else change();
    },
  };
  const {
    actionNotice, activeSection, definition, definitionError, definitionReady, isLocalEnabled,
    loadingDefinition, saving, selectedBotUID, sharingSkill, skillAction,
  } = props;
  const visibleSection = activeSection === 'catalogue' ? 'catalogue' : 'added';
  const inCatalogue = visibleSection === 'catalogue';
  const catalogueFilter = !marketplaceEnabled && catalogueCategory === 'recommended' ? '' : catalogueCategory;
  const visibleCategory = inCatalogue ? catalogueFilter : category;
  const selectCategory = inCatalogue ? selectCatalogueCategory : setCategory;
  const showRecommended = inCatalogue && marketplaceEnabled;
  const curatedOrder = !embedded && inCatalogue && catalogueFilter === 'recommended';
  const showOther = visibleCategory === 'other' || [...(props.librarySkills || []), ...definition.skills].some(skill => categoryOf(skill) === 'other');
  const canFilterList = inCatalogue || (visibleSection === 'added' && Boolean(selectedBotUID) && definition.skills.length > 0);
  const updateCount = qingjian && !props.isReadOnly && !inCatalogue ? definition.skills.filter(skill =>
    hasSkillUpdate(skill, props.addedSkillPresentationByID)).length : 0;
  const categorySelect = !qingjian && embedded && canFilterList ? (
    <CustomSelect menuMinWidth={160}
      ariaLabel={`分类：${SKILL_CATEGORIES.find(([id]) => id === visibleCategory)?.[1] || '全部分类'}`}
      listboxAriaLabel="能力分类" className="cc-skillhub-category-select"
      triggerClassName="cc-skillhub-category-trigger" menuClassName="cc-skillhub-sort-options"
      value={visibleCategory} onValueChange={selectCategory}>
      <option value="">全部分类</option>
      {SKILL_CATEGORIES.filter(([id]) => id !== 'other' || showOther).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </CustomSelect>
  ) : null;
  const canRetryDefinition = definitionError && !definitionReady && selectedBotUID && props.onRefreshDefinition;
  const showSelection = inCatalogue && selection && !props.isReadOnly;
  const scrollProps = { ref: pageRef, onScroll: rememberScroll };
  return (
    <main {...(!embedded && scrollProps)} className={qingjian ? 'cc-skillhub-page qj-skills' : 'cc-skillhub-page'} aria-label={embedded ? (qingjian ? '技能库' : 'SkillHub') : undefined}
      onWheel={cancelScrollRestore} onTouchStart={cancelScrollRestore} onKeyDown={cancelScrollRestore}>
      <div className='cc-skillhub-shell'>
        {props.tourStep === 'catalogue' && <AnchoredGuideLoupe target={nav} selector="#skillhub-catalogue-tab"
          step="library-catalogue" description="在能力库搜索或按分类找技能，添加前看一眼当前选中的助手。"
          onNext={() => {
            if (inCatalogue && addTarget) {
              addTarget.button.scrollIntoView({ block: 'nearest' });
              props.onTourStep('add');
            } else props.onTourStep('added');
          }} onDismiss={() => props.onTourStep('done')} />}
        {props.tourStep === 'add' && <AnchoredGuideLoupe
          target={inCatalogue && addTarget ? addTarget.button : nav} selector={inCatalogue && addTarget ? 'svg' : '#skillhub-catalogue-tab'}
          layoutRef={pageRef}
          step="library-add" description={inCatalogue && addTarget ? `点加号，把「${addTarget.label}」加给「${addTarget.agent}」。` : '找到需要的能力后，点卡片上的加号添加。'}
          onNext={() => props.onTourStep('added')} onDismiss={() => props.onTourStep('done')} />}
        {props.tourStep === 'added' && <AnchoredGuideLoupe target={nav} selector="#skillhub-added-tab"
          step="library-added" description="在「已有能力」查看当前助手有哪些能力。"
          onDismiss={props.onTourFinish} />}
        {!props.tourStep && inCatalogue && addTarget && <AnchoredGuideLoupe
          layoutRef={pageRef}
          anchorRef={guidePicker ? pickerRef : undefined} target={guidePicker ? null : addTarget.button}
          selector={guidePicker ? '.cc-skillhub-agent-select-trigger .v3-custom-model-select-chevron' : 'svg'}
          onNext={guidePicker ? () => {
            setPastPicker(true);
            addTarget.button.scrollIntoView({ block: 'nearest' });
            addTarget.button.focus({ preventScroll: true });
          } : undefined} onDismiss={addTarget.dismiss}
          step={guidePicker ? 'skill-agent' : 'skill-add'} description={guidePicker
            ? '选一位助手，为它添加能力。'
            : `点加号，把「${addTarget.label}」加给「${addTarget.agent}」。`} />}
        {embedded && agentPickerContainer && createPortal(<AgentContext {...guardedProps} />, agentPickerContainer)}
        {!embedded && (
          <header className='cc-skillhub-header'>
            <div className='cc-skillhub-title-block'>
              <h1>{qingjian ? '技能库' : 'Agent 能力'}</h1>
              {!qingjian && <p>为 Agent 添加和管理可用能力。</p>}
            </div>
            <AgentContext {...guardedProps} />
          </header>
        )}
        <SkillNavigation
          navRef={setNav}
          {...guardedProps}
          activeSection={visibleSection}
          curatedOrder={curatedOrder}
          addedCount={definition.skills.length}
          categorySelect={categorySelect}
          updateCount={updateCount} updatesOnly={updatesOnly} onUpdatesOnly={() => setUpdatesOnly(value => !value)}
          unaddedOnly={unaddedOnly} onUnaddedOnly={() => setUnaddedOnly(value => !value)}
          source={source} onSource={setSource}
          selection={selection} onToggleBatch={() => setSelection(selection ? null : new Map())}
          showRecommendationToggle={(embedded || qingjian) && showRecommended}
          recommendedOnly={recommendedOnly}
          onToggleRecommended={() => { setRecommendationsUnavailable(false); setRecommendedOnly(value => !value); }}
          sortOrder={sortOrders[visibleSection]}
          onSortChange={value => changeSort(visibleSection, value)}
        />
        {!showSelection && props.installs && !props.isReadOnly && <SkillInstallBar key={selectedBotUID} {...props} />}
        <div className='cc-skillhub-results' {...(embedded && scrollProps)}>
          {props.botsError && <div className="cc-skillhub-alert error" role="alert">
            <span>{props.botsError}</span>
            <button type="button" className="cc-recovery-button" onClick={props.onRetryBots} disabled={props.loadingBots}>重试读取助手</button>
          </div>}
          {definitionError && (
            <div className={`cc-skillhub-alert error${canRetryDefinition ? ' cc-library-definition-error' : ''}`} role='alert'>
              <span>{definitionError}</span>
              {canRetryDefinition && <button type="button" className="cc-recovery-button" onClick={props.onRefreshDefinition}
                disabled={loadingDefinition || saving || Boolean(sharingSkill)}>重试</button>}
            </div>
          )}
          {actionNotice && <div className='cc-skillhub-alert success' role='status'>{actionNotice}</div>}
          {qingjian && canFilterList && <div className="qj-skill-categories">
            <SkillCategoryFilters value={visibleCategory} onChange={selectCategory} showOther={showOther} />
          </div>}
          {!qingjian && !embedded && <div className='cc-skillhub-category-toolbar'>
            <SkillCategoryFilters value={visibleCategory} onChange={selectCategory}
              showRecommended={showRecommended} showOther={showOther} />
          </div>}
          {((saving && !props.installs?.busy) || skillAction) && !loadingDefinition && (
            <div className='cc-skillhub-progress' role='status'>
              <RefreshCw className='is-spinning' size={14} aria-hidden='true' />
              {skillAction?.type === 'apply' ? '正在应用配置…' : skillAction?.type === 'remove' ? '正在移除能力…' : skillAction?.update ? '正在更新能力…' : '正在添加能力…'}
            </div>
          )}
          {visibleSection === 'added' ? <AddedSkills key={props.selectedBotUID} {...categorizedProps} onChangeSection={guardedProps.onChangeSection} /> : <Catalogue key={props.selectedBotUID} {...categorizedProps} selectedCategory={curatedOrder ? '' : catalogueFilter}
            recommended={marketplaceEnabled && (embedded || qingjian ? recommendedOnly : curatedOrder)}
            recommendationsUnavailable={recommendationsUnavailable} onRecommendationsUnavailable={fallBackToAll} />}
          {!inCatalogue && selectedBotUID && isLocalEnabled && !props.isReadOnly && (
            <PublicationTools {...categorizedProps} saving={saving || Boolean(skillAction)} />
          )}
        </div>
        {showSelection && (
          <aside className="cc-skill-install-bar cc-skill-selection">
            <div className="cc-skill-bar-row">
              <span>已选 {selection.size} 项</span>
              <button type="button" disabled={submitting} onClick={() => setSelection(null)}>取消</button>
              <button type="button" className="primary" disabled={!selection.size || submitting || !definitionReady || saving || Boolean(skillAction || sharingSkill || props.syncingWorkspace)}
                onClick={submitSelected}>添加至 {props.selectedAgentName}</button>
            </div>
          </aside>
        )}
      </div>
    </main>
  );
}

function AgentContext({
  qingjian, agentOptions, botsError, loadingBots, onSelectAgent, saving, selectedBotUID, sharingSkill, syncingWorkspace, pickerRef,
}) {
  const disabled = loadingBots || agentOptions.length === 0 || Boolean(sharingSkill) || saving || syncingWorkspace;
  const totalUpdates = agentOptions.reduce((total, agent) => total + (agent.updateCount || 0), 0);
  return (
    <div className='cc-skillhub-agent-context' ref={pickerRef}>
      <label className='cc-skillhub-bot-picker'>
        <span className='cc-skillhub-agent-label'>
          <AssistantBadge size={15} aria-hidden='true' /> {qingjian ? '当前助手' : '当前 Agent'}
          {totalUpdates > 0 && <span className='cc-skillhub-agent-update-badge' aria-label={`共 ${totalUpdates} 个 Skill 可更新`}>{totalUpdates}</span>}
        </span>
        <AgentSelect
          qingjian={qingjian} agents={agentOptions}
          emptyLabel={loadingBots ? '正在读取助手…' : botsError ? '助手列表不可用' : '暂无可用助手'}
          disabled={disabled}
          onChange={onSelectAgent}
          value={selectedBotUID}
        />
      </label>
    </div>
  );
}

function AgentSelect({ qingjian, agents, disabled, onChange, value, emptyLabel }) {
  const selected = agents.find(agent => agent.value === value);
  return (
    <span className='cc-skillhub-select-wrap'>
      <select
        className='cc-skillhub-native-select cc-skillhub-agent-native-select'
        value={value}
        disabled={disabled}
        tabIndex={-1}
        aria-hidden='true'
        onChange={(event) => onChange(event.target.value)}
      >
        {agents.length === 0 && <option value=''>{emptyLabel}</option>}
        {agents.map((agent) => <option key={agent.value} value={agent.value}>{agent.label}</option>)}
      </select>
      <CustomSelect
        ariaLabel={selected ? `${qingjian ? '当前助手' : '当前 Agent'}：${selected.label}${selected.updateCount > 0 ? `，${selected.updateCount} 个 Skill 可更新` : ''}` : '当前 Agent'}
        className='cc-skillhub-agent-select'
        density='comfortable'
        disabled={disabled}
        listboxAriaLabel='Agent 列表'
        menuClassName='cc-skillhub-agent-options'
        selectedLabelTitle={agents.find((agent) => agent.value === value)?.label}
        triggerClassName='cc-skillhub-agent-select-trigger'
        value={value}
        onValueChange={onChange}
      >
        {agents.length === 0 && <option value=''>{emptyLabel}</option>}
        {agents.map((agent) => (
          <option
            key={agent.value}
            value={agent.value}
            data-title={agent.label}
          >
            <span className='cc-skillhub-agent-option-content'>
              <span className='cc-skillhub-agent-option-name'>{agent.label}</span>
              {agent.updateCount > 0 && <span className='cc-skillhub-agent-update-badge' aria-label={`${agent.updateCount} 个 Skill 可更新`}>{agent.updateCount}</span>}
            </span>
          </option>
        ))}
      </CustomSelect>
    </span>
  );
}

function SkillNavigation(props) {
  const { activeSection, addedCount, embedded, categorySelect, onChangeSection, onRefreshDefinition, selectedBotUID, loadingDefinition, saving, sharingSkill } = props;
  const catalogueTab = <button type='button' id='skillhub-catalogue-tab' role='tab' aria-selected={activeSection === 'catalogue'}
    aria-controls='skillhub-catalogue-panel' className={activeSection === 'catalogue' ? 'active' : ''}
    onClick={() => onChangeSection('catalogue')}>
    {props.qingjian ? '发现技能' : '能力库'}
  </button>;
  const addedTab = <button type='button' id='skillhub-added-tab' role='tab' aria-selected={activeSection === 'added'}
    aria-controls='skillhub-added-panel' className={activeSection === 'added' ? 'active' : ''}
    onClick={() => onChangeSection('added')}>
    {props.qingjian ? '已添加' : embedded ? '已有能力' : '能力总览'}{(!embedded || addedCount > 0) && <> <span>{addedCount}</span></>}
  </button>;
  return (
    <nav ref={props.navRef} className='cc-skillhub-navigation' aria-label={props.qingjian ? '技能管理' : 'Agent 能力视图'}>
      <div className='cc-skillhub-tabs-actions'>
        <SlidingSegments value={activeSection} className={`cc-skillhub-tabs${embedded ? ' cc-library-skill-sections' : ''}`} keyboardTabs role='tablist' aria-label={props.qingjian ? '技能管理' : '能力管理'}>
          {props.qingjian && catalogueTab}
          {addedTab}
          {!props.qingjian && catalogueTab}
        </SlidingSegments>
        {props.qingjian && embedded && !props.agentPickerContainer && <AgentContext {...props} />}
      </div>
      {(props.qingjian || !embedded || categorySelect) && <div key={activeSection} className='cc-skillhub-navigation-tools'>
        {props.gallerySearchContainer
          ? createPortal(<SkillSearch {...props} />, props.gallerySearchContainer)
          : <SkillSearch {...props} />}
        {props.qingjian && !props.isReadOnly && selectedBotUID && (activeSection === 'catalogue'
          ? <button type="button" className="cc-library-list-button qj-sk-filter" aria-pressed={props.unaddedOnly}
              disabled={!props.definitionReady} onClick={props.onUnaddedOnly}>未添加</button>
          : (props.updateCount > 0 || props.updatesOnly) && <button type="button"
              className="cc-library-list-button qj-sk-filter" aria-pressed={props.updatesOnly}
              onClick={props.onUpdatesOnly}>可更新 {props.updateCount}</button>)}
        {props.showRecommendationToggle && <button type='button' className='cc-library-list-button' aria-pressed={props.recommendedOnly} onClick={props.onToggleRecommended}>
          <Sparkles size={16} aria-hidden='true' /> 推荐
        </button>}
        {activeSection === 'catalogue' && !props.isReadOnly && props.onQueueAdditions && (
          <button type="button" className="cc-library-list-button" aria-pressed={Boolean(props.selection)}
            disabled={!props.definitionReady || saving || Boolean(sharingSkill || props.skillAction || props.syncingWorkspace)}
            onClick={props.onToggleBatch}><ListChecks size={16} aria-hidden="true" /> 批量添加</button>
        )}
        {activeSection === 'added' && !props.isReadOnly && addedCount > 0 && (
          <CustomSelect menuMinWidth={170} ariaLabel="能力来源" listboxAriaLabel="筛选能力来源"
            className="cc-skillhub-category-select" triggerClassName="cc-skill-source-trigger"
            menuClassName="cc-skillhub-sort-options" value={props.source} onValueChange={props.onSource}>
            <option value="">全部来源</option>
            {Object.entries(sourceLabels).map(([id, title]) =>
              <option key={id} value={id}>{title}（{props.definition.skills.filter(skill => abilitySource(skill, props.addedSkillPresentationByID) === id).length}）</option>)}
          </CustomSelect>
        )}
        {categorySelect}
        {!embedded && activeSection === 'added' && <button type='button' className='icon-button' aria-label='刷新当前 Agent 的能力' title='刷新能力' onClick={onRefreshDefinition} disabled={!selectedBotUID || loadingDefinition || saving || Boolean(sharingSkill)}>
          <RefreshCw className={loadingDefinition ? 'is-spinning' : ''} size={16} aria-hidden='true' />
        </button>}
        {(!embedded || activeSection === 'catalogue') && !props.curatedOrder && <CustomSelect
          ariaLabel={`排序：${skillSortOptions(activeSection).find(([value]) => value === props.sortOrder)?.[1]}`}
          className='cc-skillhub-sort'
          triggerClassName='cc-skillhub-sort-trigger'
          listboxAriaLabel='Skill 排序方式'
          menuClassName='cc-skillhub-sort-options'
          menuMinWidth={160}
          value={props.sortOrder}
          onValueChange={props.onSortChange}
        >
          {skillSortOptions(activeSection).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </CustomSelect>}
      </div>}
    </nav>
  );
}

function SkillSearch({ qingjian, activeSection, addedSkillQuery, embedded, onAddedSkillQuery, query, onQueryChange, onSearch, loadingCatalogue }) {
  const added = activeSection === 'added';
  return <ToolbarSearch
    id={added ? 'cc-skillhub-added-search-input' : 'cc-skillhub-search-input'}
    pinned={qingjian}
    label={qingjian ? (added ? '搜索已添加的技能' : '搜索技能') : added ? '搜索当前 Agent 能力' : '搜索能力名称'}
    clearLabel={added ? '清除当前 Agent 能力搜索' : '清除搜索内容'}
    className={added ? 'cc-skillhub-added-search' : 'cc-skillhub-search'}
    value={added ? addedSkillQuery || '' : query || ''}
    onChange={added ? onAddedSkillQuery : onQueryChange}
    onSubmit={added ? undefined : onSearch} submitting={loadingCatalogue} submitLabel='搜索能力' focusOnRestore={!embedded && !qingjian}
  />;
}

function AddedSkills(props) {
  const {
    catalogueByID, definition, definitionReady, loadingDefinition, onChangeSection,
    saving, selectedBotUID, sharingSkill, isReadOnly, addedSkillQuery,
  } = props;
  const formalSkills = definition.skills.filter((skill) => !skill.localOnly);
  const localOnlySkills = definition.skills.filter((skill) => skill.localOnly);
  const normalizedQuery = normalizeSkillSearchValue(addedSkillQuery);
  const matches = (skill) => {
    if (props.updatesOnly && !hasSkillUpdate(skill, props.addedSkillPresentationByID)) return false;
    if (props.source && abilitySource(skill, props.addedSkillPresentationByID) !== props.source) return false;
    if (props.selectedCategory && props.categoryOf({ ...skill, ...props.addedSkillPresentationByID.get(skill.skillId)?.details }) !== props.selectedCategory) return false;
    if (!normalizedQuery) return true;
    const presentation = props.addedSkillPresentationByID.get(skill.skillId);
    return [
      localizedSkillText({ ...skill, ...presentation?.details }, 'zh-CN').name,
      presentation?.label,
      skill?.displayName,
      skill?.skillId,
      skill?.localName,
      skill?.localDetails?.name,
      skill?.localDetails?.relativePath,
      skill?.relativePath,
      skill?.path,
    ].some((value) => normalizeSkillSearchValue(value).includes(normalizedQuery));
  };
  const visibleSkills = sortSkills(definition.skills
    .filter(matches), {
    order: props.sortOrders.added,
    language: props.language,
    timeOf: skillAddedTimestamp,
    presentationOf: skill => {
      const presentation = props.addedSkillPresentationByID.get(skill.skillId);
      return { ...skill, ...presentation?.details, displayName: presentation?.label || skill.displayName || skill.localName || skill.skillId };
    },
  });
  const visibleSkillCount = visibleSkills.length;
  const totalSkillCount = formalSkills.length + localOnlySkills.length;
  const showInventory = !isReadOnly && selectedBotUID && definitionReady && props.onRefreshLocal;
  const loadingWorkspace = props.loadingDevices || props.loadingLocalSkills;
  const missing = props.runtimeWorkspaceKnown ? formalSkills.filter(skill =>
    !props.addedSkillPresentationByID.get(skill.skillId)?.localDetails) : [];
  return (
    <section id='skillhub-added-panel' data-loading-region='' className='cc-skillhub-surface cc-skillhub-added' role='tabpanel' aria-labelledby='skillhub-added-tab'>
      {showInventory && !props.runtimeWorkspaceKnown && (
        <div className="cc-skill-inventory-note" role="status">
          <Info size={15} aria-hidden="true" />
          <span>{loadingWorkspace ? '正在核对运行环境中的能力…'
            : props.localWorkspaceIncomplete ? '运行环境只返回了部分能力，清单可能不完整。'
            : '尚未核实运行环境，部分能力可能未显示。'}</span>
          {!loadingWorkspace && <button type="button" disabled={saving || Boolean(sharingSkill || props.skillAction || props.syncingWorkspace)}
            onClick={props.onRefreshInventory}>重新获取</button>}
        </div>
      )}
      {showInventory && missing.length > 0 && !props.installs?.busy && (
        <div className="cc-skill-inventory-note" role="status">
          <Info size={15} aria-hidden="true" /><span>{missing.length} 项配置与运行环境不一致</span>
          <button type="button" disabled={saving || Boolean(sharingSkill || props.skillAction || props.syncingWorkspace)}
            onClick={props.onRetryApply}>重试应用配置</button>
        </div>
      )}
      {selectedBotUID && !loadingDefinition && definition.skills.length > 0 && normalizedQuery && (
        <span className='cc-visually-hidden cc-skillhub-added-search-count' role='status'>{visibleSkillCount} / {totalSkillCount}</span>
      )}
      {props.loadingBots ? <LoadingState kind="skills" label="正在读取助手" />
        : (props.botsError && !selectedBotUID) || (props.definitionError && !props.definitionReady) ? null
        : !selectedBotUID ? (
        <EmptyState icon={<AssistantBadge size={21} />} title='暂无可用助手' copy='请先在助手列表创建或添加一位助手。' />
      ) : loadingDefinition ? (
        <LoadingState kind='skills' label='正在读取 Agent 能力' />
      ) : definition.skills.length === 0 ? (
        <div className='cc-skillhub-empty cc-skillhub-empty-added'>
          <Package size={22} aria-hidden='true' /><strong>{isReadOnly ? '暂无已同步能力' : showInventory && !props.runtimeWorkspaceKnown ? '当前没有已配置的能力' : '还没有添加能力'}</strong>
          <span>{isReadOnly ? '这里只展示该助手已同步的能力。' : props.qingjian ? '在「发现技能」里为当前助手添加技能。' : '前往能力库，为当前 Agent 选择第一项能力。'}</span>
          {!isReadOnly && <button type='button' className='primary' onClick={() => onChangeSection('catalogue')}>{props.qingjian ? '发现技能' : '浏览能力库'}</button>}
        </div>
      ) : (
        <div className='cc-skillhub-added-groups'>
          {visibleSkills.length > 0 && (
            <AbilityGroup
              label={isReadOnly ? '已同步能力' : '已配置能力'}
              skills={visibleSkills}
              {...props}
            />
          )}
          {visibleSkillCount === 0 && (
            <EmptyState
              icon={<Search size={21} />}
              title={props.updatesOnly ? '当前范围没有可更新的技能' : '没有找到匹配的能力'}
              copy={props.updatesOnly ? '取消「可更新」筛选，查看其他技能。' : props.source || props.selectedCategory ? '试试切换到全部来源或全部分类。' : '试试能力名称、SkillHub ID 或运行目录名。'}
            />
          )}
        </div>
      )}
    </section>
  );
}

function AbilityGroup({ label, skills, ...props }) {
  return (
    <section className='cc-skillhub-ability-group' aria-label={label}>
      <div className='cc-skillhub-added-list'>
        {skills.map((skill) => <AddedSkillItem key={`${props.selectedBotUID}:${skill.skillId}`} skill={skill} {...props} />)}
      </div>
    </section>
  );
}

const AddedSkillItem = memo(function AddedSkillItem({ qingjian, runtimeWorkspaceKnown, installs, addedSkillPresentationByID, categoryOf, definitionReady, isReadOnly, language, onLoadSkillHistory, onRemoveSkill, onUpdateSkill, saving, selectedBotUID, sharingSkill, skill, skillAction, syncingWorkspace }) {
  const presentation = addedSkillPresentationByID.get(skill.skillId);
  const { description: originalDescription, details, label: originalLabel, localDetails, privateReference } = presentation;
  const metadata = { ...skill, ...details };
  const localized = localizedSkillText({ ...metadata, displayName: originalLabel, description: originalDescription }, language);
  const label = localized.name;
  const removing = skillAction?.type === 'remove' && skillAction.skillId === skill.skillId;
  const updating = skillAction?.skillId === skill.skillId && (skillAction?.type === 'update' || skillAction?.update);
  const actionsDisabled = saving || syncingWorkspace || Boolean(sharingSkill) || !definitionReady || Boolean(skillAction);
  const localVersionMismatch = !skill.localOnly && Boolean(skill.local) && !localDetails;
  const source = abilitySource(skill, addedSkillPresentationByID);
  const runtimeStatus = !runtimeWorkspaceKnown ? '尚未核实'
    : skill.localOnly ? '已在运行环境中' : localDetails ? '已生效'
    : localVersionMismatch ? '版本不一致' : '等待生效';
  const awaiting = !isReadOnly && runtimeWorkspaceKnown && !skill.localOnly && !localDetails && !installs?.busy;
  const versionLabel = formatAddedSkillVersion(skill, privateReference);
  const updatable = !isReadOnly && hasSkillUpdate(skill, addedSkillPresentationByID);
  const latestVersionLabel = updatable ? formatSkillHubVersion(details.latestVersion) : '';
  const versionTransition = latestVersionLabel && latestVersionLabel !== versionLabel;
  const removeLabel = skill.localOnly ? '删除本地能力'
    : skill.local ? localVersionMismatch ? '从 Agent 移除并删除本地旧版本' : '从 Agent 移除并删除本地' : '从 Agent 移除';
  const triggerRef = useRef(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const closeDetails = () => {
    setDetailsOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  return (
    <article className={`cc-skillhub-card cc-skillhub-overview-card cc-skillhub-added-item${updatable ? ' is-updatable' : ''}`}>
      <button ref={triggerRef} type='button' className='cc-skillhub-card-open' aria-label={`查看 ${label} 详情`} aria-haspopup='dialog' onClick={() => setDetailsOpen(true)}>
        <span className='cc-visually-hidden'>查看 {label} 详情</span>
      </button>
      <div className='cc-skillhub-card-main'>
        <SkillIllustration qingjian={qingjian} skill={metadata} category={categoryOf(metadata)} />
        <div className='cc-skillhub-card-copy'>
          <div className='cc-skillhub-card-title cc-skillhub-added-title'><h3 title={label}>{label}</h3></div>
          {localized.description?.trim() && <p>{localized.description}</p>}
        </div>
        <div className='cc-skillhub-card-actions cc-skillhub-added-actions'>
          {updatable && <button type='button' className='cc-skillhub-update-action'
            aria-label={updating ? `${label} 更新中` : `更新 ${label} 到 ${latestVersionLabel || '最新版本'}`}
            title={updating ? '更新中…' : `更新到 ${latestVersionLabel || '最新版本'}`}
            disabled={actionsDisabled} onClick={() => onUpdateSkill?.(skill.skillId)}>
            <RefreshCw className={updating ? 'is-spinning' : ''} size={14} aria-hidden='true' />
            <span>{updating ? '更新中…' : '更新'}</span>
          </button>}
          {!isReadOnly && <button type='button' className='cc-skillhub-delete-action' aria-label={`删除 ${label}`}
            title={removeLabel} disabled={actionsDisabled} onClick={() => onRemoveSkill(skill.skillId)}>
            {removing ? <RefreshCw className='is-spinning' size={18} aria-hidden='true' /> : <Trash2 size={18} aria-hidden='true' />}
            <span className='cc-visually-hidden'>{removing ? '删除中…' : removeLabel}</span>
          </button>}
        </div>
      </div>
      <div className="cc-skillhub-card-footer cc-skill-inventory-footer">
        <span className={`cc-skill-origin is-${source}`}>{sourceLabels[source]}</span>
        {awaiting && <span className="cc-skill-awaiting">{runtimeStatus}</span>}
        {versionLabel && <span className="cc-skillhub-card-version" title={versionTransition ? `当前版本 ${versionLabel}，可更新到 ${latestVersionLabel}` : undefined}>
          {versionLabel}{versionTransition && <> <span aria-hidden="true">→</span><span className="cc-visually-hidden">，可更新到 </span> <strong className="cc-skillhub-update-version">{latestVersionLabel}</strong></>}
        </span>}
      </div>
      {detailsOpen && createPortal(
        <SkillDetailsDialog readOnly={isReadOnly} details={{ ...details, description: localized.description }}
          runtimeStatus={runtimeStatus}
          historyBotUID={selectedBotUID} label={label} localDetails={localDetails} onClose={closeDetails}
          onLoadSkillHistory={onLoadSkillHistory} privateReference={privateReference} skill={skill} />,
        document.body,
      )}
    </article>
  );
});

function SkillDetailsDialog({ cataloguePreview = false, readOnly = false, details, historyBotUID, label, runtimeStatus, localDetails, onClose, onLoadSkillHistory, privateReference, skill }) {
  const dialogRef = useRef(null);
  const closeButtonRef = useRef(null);
  const titleId = useId();
  const descriptionId = useId();
  const localOnly = Boolean(skill?.localOnly);
  const { enabled: marketEnabled, visibilityEnabled, visibilityWritesEnabled } = useMarketplace();
  const feedback = useFeedback();
  const [editorState, setEditorState] = useState({ dirty: false, busy: false });
  const requestClose = async () => {
    if (editorState.busy) return;
    if (editorState.dirty && !await feedback.confirm({ title: '关闭介绍编辑？', message: '尚未保存的修改将丢失。', confirmLabel: '放弃修改并关闭' })) return;
    onClose();
  };
  const [history, setHistory] = useState([]);
  const [historyCursor, setHistoryCursor] = useState(0);
  const [historyError, setHistoryError] = useState('');
  const [historyLoading, setHistoryLoading] = useState(!localOnly);
  const description = details?.description || skill?.description || localDetails?.description
    || (cataloguePreview ? '这个能力暂时没有补充说明。' : '');
  const version = formatAddedSkillVersion(skill, privateReference);
  const publisher = !localOnly && !privateReference && formatSkillHubPublisher(details, formatSkillHubPublisher(skill, ''));
  const publishedAt = !localOnly && !privateReference && skillUploadedTimestamp({ ...skill, ...details });

  useDialogBehavior(dialogRef, { onClose: requestClose, initialFocusRef: closeButtonRef });

  const loadHistory = async ({ append = false, beforeRevisionNumber = 0 } = {}) => {
    if (cataloguePreview || localOnly || typeof onLoadSkillHistory !== 'function') return;
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const result = await onLoadSkillHistory(historyBotUID, skill, { beforeRevisionNumber });
      setHistory((current) => append ? [...current, ...(result?.versions || [])] : (result?.versions || []));
      setHistoryCursor(Number(result?.nextBeforeRevisionNumber || 0));
    } catch (error) {
      setHistoryError(error?.message || '暂时无法读取版本历史。');
    } finally {
      setHistoryLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    if (cataloguePreview || localOnly || typeof onLoadSkillHistory !== 'function') {
      setHistoryLoading(false);
      return () => { active = false; };
    }
    setHistoryLoading(true);
    setHistoryError('');
    onLoadSkillHistory(historyBotUID, skill, { beforeRevisionNumber: 0 }).then((result) => {
      if (!active) return;
      setHistory(result?.versions || []);
      setHistoryCursor(Number(result?.nextBeforeRevisionNumber || 0));
    }).catch((error) => {
      if (active) setHistoryError(error?.message || '暂时无法读取版本历史。');
    }).finally(() => {
      if (active) setHistoryLoading(false);
    });
    return () => { active = false; };
  }, [cataloguePreview, historyBotUID, localOnly, onLoadSkillHistory, skill]);

  return (
    <div
      className='cc-skillhub-detail-overlay'
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        className={`cc-skillhub-detail-dialog${marketEnabled && !localOnly && !privateReference ? ' cc-market-detail' : ''}`}
        role='dialog'
        aria-modal='true'
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
      >
        <header className='cc-skillhub-detail-header'>
          <span className='cc-skillhub-detail-icon' aria-hidden='true'><Package size={19} /></span>
          <div>
            <span>{localOnly ? (cataloguePreview ? '本地能力' : '自有能力') : privateReference ? '自有能力' : 'SkillHub 能力'}</span>
            <h2 id={titleId}>{label}</h2>
          </div>
          <button ref={closeButtonRef} type='button' className='icon-button' aria-label='关闭能力详情' disabled={editorState.busy} onClick={requestClose}>
            <X size={17} aria-hidden='true' />
          </button>
        </header>
        {description && <p id={descriptionId} className='cc-skillhub-detail-description'>{description}</p>}
        {!localOnly && !privateReference && skill?.skillId && skill?.version && <MarketplaceIntroduction
          key={`${skill.skillId}:${skill.version}:${readOnly}`}
          target={{ skillId: skill.skillId, version: skill.version }} readOnly={readOnly} onEditorState={setEditorState}
        />}
        <dl className='cc-skillhub-detail-meta'>
          <div><dt>{localOnly ? '本地能力名' : privateReference ? '能力引用' : 'SkillHub ID'}</dt><dd><code translate='no'>{localOnly ? skill.localName || label : skill.skillId}</code></dd></div>
          {cataloguePreview && localOnly && <div><dt>发布状态</dt><dd>尚未发布</dd></div>}
          {!localOnly && (version || cataloguePreview) && <div><dt>{cataloguePreview ? '最新版本' : '当前版本'}</dt><dd>{version || '版本待确认'}</dd></div>}
          {localOnly ? <div><dt>存放范围</dt><dd>当前运行工作区</dd></div>
            : privateReference ? <div><dt>可见范围</dt><dd>仅当前 Agent</dd></div>
            : (publisher || cataloguePreview) && <div><dt>发布者</dt><dd>{publisher || 'SkillHub'}</dd></div>}
          {!cataloguePreview && <>
            {publishedAt > 0 && <div><dt>发布时间</dt><dd>{formatCataloguePublishedTime(publishedAt)}</dd></div>}
            {skill.lastChangedBy && <div><dt>最近变更</dt><dd>{skill.lastChangedBy}</dd></div>}
            {skill.lastChangedAt && <div><dt>变更时间</dt><dd>{formatHistoryTime(skill.lastChangedAt)}</dd></div>}
            {!readOnly && <>
              <div><dt>云端配置</dt><dd>{localOnly ? '未关联当前助手的配置' : '已加入当前助手的配置'}</dd></div>
              <div><dt>运行状态</dt><dd>{runtimeStatus}</dd></div>
            </>}
          </>}
        </dl>
        {!localOnly && !privateReference && skill?.skillId && <SkillVisibilityControl
          skillId={skill.skillId}
          enabled={visibilityEnabled}
          writesEnabled={visibilityWritesEnabled}
        />}
        {!cataloguePreview && <section className='cc-skillhub-history' aria-labelledby={`${titleId}-history`}>
          <div className='cc-skillhub-history-heading'>
            <div>
              <h3 id={`${titleId}-history`}>版本历史</h3>
              <p>{localOnly ? '当前没有关联的云端版本。' : '版本历史仅供查看，暂不支持回退或切换版本。'}</p>
            </div>
            {!localOnly && historyError && <button type='button' onClick={() => loadHistory()}>重试</button>}
          </div>
          {localOnly ? null : historyLoading && history.length === 0 ? (
            <p className='cc-skillhub-history-empty' role='status'><RefreshCw className='is-spinning' size={13} aria-hidden='true' /> 正在读取版本历史…</p>
          ) : historyError && history.length === 0 ? (
            <p className='cc-skillhub-history-error' role='alert'>{historyError}</p>
          ) : history.length === 0 ? (
            <p className='cc-skillhub-history-empty'>SkillHub 暂无可展示的历史版本。</p>
          ) : (
            <div className='cc-skillhub-history-list'>
              {history.map((version) => (
                <article className='cc-skillhub-history-item' key={`${version.version}-${version.revisionNumber || 0}`}>
                  <div className='cc-skillhub-history-title'>
                    <strong>{formatHistoryVersion(version)}</strong>
                    {version.current && <span>当前使用</span>}
                  </div>
                  <p>{formatHistoryActor(version, privateReference)}{version.lastChangedAt ? ` · ${formatHistoryTime(version.lastChangedAt)}` : ''}</p>
                  {privateReference && <code title={version.version} translate='no'>{shortPrivateVersion(version.version)}</code>}
                </article>
              ))}
            </div>
          )}
          {historyError && history.length > 0 && <p className='cc-skillhub-history-error' role='alert'>{historyError}</p>}
          {historyCursor > 0 && <button
            type='button'
            className='cc-skillhub-history-more'
            disabled={historyLoading}
            onClick={() => loadHistory({ append: true, beforeRevisionNumber: historyCursor })}
          >{historyLoading ? '读取中…' : '加载更早版本'}</button>}
        </section>}
        <div className='cc-skillhub-detail-footer'>
          <button type='button' disabled={editorState.busy} onClick={requestClose}>完成</button>
        </div>
      </section>
    </div>
  );
}

const VISIBILITY_LABELS = {
  public: '公开',
  shared: '指定共享',
  private: '私有',
};

function normalizeSharedUIDs(value) {
  return [...new Set(String(value || '').split(/[\s,，、;；]+/).map((item) => item.trim()).filter((item) => /^[1-9]\d*$/.test(item)))];
}

function normalizeShareTargetUser(value) {
  const uid = String(value?.uid ?? value?.id ?? '').trim();
  if (!/^[1-9]\d*$/.test(uid)) return null;
  const accountType = String(value?.accountType ?? value?.account_type ?? '').trim().toLowerCase();
  // The server is authoritative and already filters share targets. Keep this
  // guard so a stale/older proxy response can never put a Bot into the picker.
  if (accountType && accountType !== 'human') return null;
  const username = String(value?.username || '').trim();
  const displayName = String(value?.displayName || value?.display_name || '').trim();
  if (!username && !displayName) return null;
  return { uid, username, displayName };
}

function mergeShareTargetUsers(...lists) {
  const users = new Map();
  lists.flat().forEach((value) => {
    const user = normalizeShareTargetUser(value);
    if (!user) return;
    users.set(user.uid, { ...users.get(user.uid), ...user });
  });
  return [...users.values()];
}

export function SkillVisibilityControl({ skillId, enabled, writesEnabled }) {
  const [state, setState] = useState({ loading: Boolean(enabled), available: false, error: '' });
  const [scope, setScope] = useState('public');
  const [selectedUIDs, setSelectedUIDs] = useState([]);
  const [friendUsers, setFriendUsers] = useState([]);
  const [targetUsers, setTargetUsers] = useState([]);
  const [targetResults, setTargetResults] = useState([]);
  const [targetQuery, setTargetQuery] = useState('');
  const [targetLoading, setTargetLoading] = useState(false);
  const [targetError, setTargetError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!enabled || !skillId) {
      setState({ loading: false, available: false, error: '' });
      return undefined;
    }
    const controller = new AbortController();
    setState({ loading: true, available: false, error: '' });
    marketplaceApi.skillVisibility(skillId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      const visibility = result?.visibility;
      if (!visibility || !VISIBILITY_LABELS[visibility.visibilityScope] || !Number.isSafeInteger(Number(visibility.visibilityRevision))) throw new Error('可见范围数据格式暂不支持');
      setScope(visibility.visibilityScope);
      const sharedUserUids = normalizeSharedUIDs(Array.isArray(visibility.sharedUserUids) ? visibility.sharedUserUids.join(',') : '');
      setSelectedUIDs(sharedUserUids);
      setTargetUsers((current) => mergeShareTargetUsers(current, sharedUserUids.map((uid) => ({ uid, displayName: `UID ${uid}` }))));
      setState({ loading: false, available: true, visibility, error: '' });
    }).catch((error) => {
      if (controller.signal.aborted) return;
      // A 403/404 is the normal result for a Skill owned by another account.
      // Do not disclose ownership or existence in the detail dialog.
      if (error?.status === 403 || error?.status === 404) {
        setState({ loading: false, available: false, error: '' });
      } else {
        setState({ loading: false, available: false, error: '暂时无法读取可见范围' });
      }
    });
    return () => controller.abort();
  }, [enabled, skillId]);

  useEffect(() => {
    if (!writesEnabled || !state.available || scope !== 'shared') return undefined;
    const controller = new AbortController();
    setTargetLoading(true);
    setTargetError('');
    marketplaceApi.shareTargetFriends(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      const users = mergeShareTargetUsers(result?.users || []);
      setFriendUsers(users);
      setTargetResults(users);
      setTargetUsers((current) => mergeShareTargetUsers(current, users));
    }).catch((error) => {
      if (controller.signal.aborted) return;
      setTargetError(error?.status === 401 ? '当前登录状态已失效，请重新登录。' : '暂时无法读取好友列表，请稍后重试。');
    }).finally(() => {
      if (!controller.signal.aborted) setTargetLoading(false);
    });
    return () => controller.abort();
  }, [scope, state.available, writesEnabled]);

  useEffect(() => {
    if (!targetQuery.trim()) setTargetResults(friendUsers);
  }, [friendUsers, targetQuery]);

  if (!enabled || state.loading || !state.available) return state.error ? <p className='cc-skillhub-visibility-error' role='status'>{state.error}</p> : null;

  const searchTargets = async (event) => {
    event.preventDefault();
    const query = targetQuery.trim();
    if (query.length < 2) {
      setTargetError('请输入至少 2 个字符的 CatsCo 用户名。');
      return;
    }
    if (query.length > 64) {
      setTargetError('CatsCo 用户名搜索最多支持 64 个字符。');
      return;
    }
    const controller = new AbortController();
    setTargetLoading(true);
    setTargetError('');
    try {
      const result = await marketplaceApi.searchShareTargets(query, controller.signal);
      const users = mergeShareTargetUsers(result?.users || []);
      setTargetResults(users);
      setTargetUsers((current) => mergeShareTargetUsers(current, users));
      if (users.length === 0) setTargetError('没有找到匹配的 CatsCo 用户。');
    } catch (error) {
      if (error?.name !== 'AbortError') setTargetError(error?.status === 401 ? '当前登录状态已失效，请重新登录。' : '搜索失败，请稍后重试。');
    } finally {
      setTargetLoading(false);
    }
  };

  const toggleTarget = (uid) => {
    setSelectedUIDs((current) => current.includes(uid) ? current.filter((item) => item !== uid) : [...current, uid]);
    setNotice('');
  };

  const save = async () => {
    const sharedUserUids = normalizeSharedUIDs(selectedUIDs.join(','));
    if (scope === 'shared' && sharedUserUids.length === 0) {
      setNotice('指定共享至少需要选择一个 CatsCo 用户。');
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      const result = await marketplaceApi.updateSkillVisibility({
        skillId,
        visibilityScope: scope,
        sharedUserUids: scope === 'shared' ? sharedUserUids : [],
        expectedRevision: Number(state.visibility.visibilityRevision),
      });
      if (result?.visibility) {
        setState((current) => ({ ...current, visibility: result.visibility }));
        setSelectedUIDs(normalizeSharedUIDs(Array.isArray(result.visibility.sharedUserUids) ? result.visibility.sharedUserUids.join(',') : ''));
        setNotice('可见范围已保存。新版本会自动继承此设置。');
      }
    } catch (error) {
      setNotice(error?.status === 409
        ? '该 Skill 的可见范围已被其他操作更新，请关闭详情后重新打开再保存。'
        : error?.status === 403
          ? '当前账号已没有修改此 Skill 可见范围的权限。'
          : '保存失败，请稍后重试。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className='cc-skillhub-visibility' aria-labelledby={`skill-visibility-${skillId}`}>
      <div className='cc-skillhub-visibility-heading'>
        <div><h3 id={`skill-visibility-${skillId}`}><Globe size={14} aria-hidden='true' /> 可见范围</h3><p>由 Skill Owner 或管理员管理；新版本会自动继承。</p></div>
        <span className='cc-skillhub-visibility-badge'>{VISIBILITY_LABELS[state.visibility.visibilityScope]}</span>
      </div>
      {writesEnabled ? (
        <div className='cc-skillhub-visibility-form'>
          <label><span>范围</span><select value={scope} disabled={busy} onChange={(event) => setScope(event.target.value)}>
            <option value='public'>公开：所有 SkillHub 用户可见</option>
            <option value='shared'>指定共享：仅指定 CatsCo 用户可见</option>
            <option value='private'>私有：仅 Owner 和管理员可见</option>
          </select></label>
          {scope === 'shared' && <div className='cc-skillhub-share-targets'>
            <div className='cc-skillhub-share-targets-heading'>
              <span><Users size={13} aria-hidden='true' /> 选择可见用户</span>
              <small>底层仍使用 UID 授权，但这里无需手动填写 UID。</small>
            </div>
            {selectedUIDs.length > 0 && <div className='cc-skillhub-share-targets-selected' aria-label='已选择的共享用户'>
              {selectedUIDs.map((uid) => {
                const user = targetUsers.find((item) => item.uid === uid);
                const label = user?.displayName || user?.username || `UID ${uid}`;
                return <span className='cc-skillhub-share-target-chip' key={uid}>
                  <span>{label}{user?.username && user.displayName ? ` · @${user.username}` : ''}</span>
                  <button type='button' aria-label={`移除 ${label}`} disabled={busy} onClick={() => toggleTarget(uid)}><X size={12} aria-hidden='true' /></button>
                </span>;
              })}
            </div>}
            <form className='cc-skillhub-share-target-search' role='search' onSubmit={searchTargets}>
              <Search size={14} aria-hidden='true' />
              <input value={targetQuery} maxLength={64} disabled={busy || targetLoading} onChange={(event) => setTargetQuery(event.target.value)} placeholder='搜索 CatsCo 用户名…' autoComplete='off' />
              <button type='submit' disabled={busy || targetLoading}>{targetLoading ? '搜索中…' : '搜索'}</button>
            </form>
            {targetError && <p className='cc-skillhub-share-target-error' role='status'>{targetError}</p>}
            <div className='cc-skillhub-share-target-results' aria-label='好友和搜索结果'>
              {targetResults.length === 0 && !targetLoading ? <p className='cc-skillhub-share-target-empty'>暂无好友结果；可以直接搜索 CatsCo 用户名。</p> : targetResults.map((user) => {
                const checked = selectedUIDs.includes(user.uid);
                return <label className={`cc-skillhub-share-target-option${checked ? ' is-selected' : ''}`} key={user.uid}>
                  <input type='checkbox' checked={checked} disabled={busy} onChange={() => toggleTarget(user.uid)} />
                  <span><strong>{user.displayName || user.username}</strong><small>{user.username ? `@${user.username}` : ''} · UID {user.uid}</small></span>
                </label>;
              })}
            </div>
          </div>}
          <button type='button' className='primary' disabled={busy} onClick={save}><Save size={14} aria-hidden='true' /> {busy ? '保存中…' : '保存可见范围'}</button>
        </div>
      ) : <p className='cc-skillhub-visibility-readonly'><Lock size={13} aria-hidden='true' /> 当前环境只开放查看，修改入口尚未启用。</p>}
      {notice && <p className='cc-skillhub-visibility-notice' role='status'>{notice}</p>}
    </section>
  );
}

function formatHistoryVersion(version) {
  if (version?.privateReference && version.revisionNumber > 0) return `第 ${version.revisionNumber} 版`;
  const value = String(version?.version || '').trim();
  if (!value) return '版本待确认';
  return value.startsWith('v') ? value : `v${value}`;
}

function formatHistoryActor(version, privateReference) {
  if (!privateReference) return formatSkillHubPublisher(version);
  if (version?.author) return version.author;
  return version?.changeSource === 'runtime_backup' ? 'Bot 自动同步' : '修改者未记录';
}

const SKILLHUB_TIME_FORMATTER = typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function'
  ? new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    })
  : null;

function formatHistoryTime(value) {
  const timestamp = Date.parse(String(value || ''));
  if (!Number.isFinite(timestamp)) return '时间待确认';
  return SKILLHUB_TIME_FORMATTER
    ? SKILLHUB_TIME_FORMATTER.format(new Date(timestamp))
    : new Date(timestamp).toLocaleString();
}

function shortPrivateVersion(value) {
  const version = String(value || '').trim();
  return version.length > 18 ? `${version.slice(0, 10)}…${version.slice(-6)}` : version;
}

function Catalogue(props) {
  const {
    catalogueError, libraryLocalError, librarySkills: legacySkills, loadingCatalogue,
    loadingLibraryLocalSkills,
  } = props;
  const { recommended } = props;
  const [showAddTip, dismissAddTip] = useFirstUseTip('skill-add', props.categoryOwnerUID);
  const targetAgent = props.agentOptions?.find(agent => String(agent.value) === String(props.selectedBotUID))?.label;
  const attemptedSkill = useRef('');
  useLayoutEffect(() => {
    if (!attemptedSkill.current || !props.installedByID.has(attemptedSkill.current)) return;
    attemptedSkill.current = '';
    if (showAddTip) dismissAddTip();
    if (['add', 'catalogue'].includes(props.tourStep)) {
      props.onTourStep('added');
      props.onChangeSection('added');
    }
  }, [showAddTip, props.installedByID, dismissAddTip, props.tourStep, props.onTourStep, props.onChangeSection]);
  const completeSort = recommended ? (props.embedded || props.qingjian) : props.sortOrders.catalogue !== 'time-desc' || Boolean(props.selectedCategory);
  const market = useMarketplaceCatalogue(skillSourceQuery(props.query || ''), { loadAll: completeSort, recommended });
  useLayoutEffect(() => {
    if (market.cached && props.selection?.size) props.onSelectionChange(null);
  }, [market.cached, props.selection, props.onSelectionChange]);
  const needsCatalogueFallback = recommended && Boolean(market.state?.error) && !market.state?.skills;
  useEffect(() => {
    if (needsCatalogueFallback) props.onRecommendationsUnavailable();
  }, [needsCatalogueFallback, props.onRecommendationsUnavailable]);
  const hasMarketPage = (market.enabled || market.cached) && Boolean(market.state?.skills);
  // Render the legacy catalogue immediately while the optional marketplace
  // request is warming up. The cloud response replaces it in place once it
  // arrives, so opening this tab never waits on a secondary capability check.
  const availableSkills = recommended ? market.state?.skills || [] : hasMarketPage
    ? mergeMarketplaceLibrary(legacySkills, market.state.skills, market.category)
    : legacySkills;
  const search = normalizeSkillSearchValue(props.query);
  const matchingSkills = availableSkills
    .filter(skill => !props.unaddedOnly || !props.installedByID.has(skill.skillId))
    .filter(skill => !props.selectedCategory || props.categoryOf(skill) === props.selectedCategory);
  const visibleSkills = matchingSkills.filter(skill => !search || [skill.displayName, skill.skillId, localizedSkillText(skill, 'zh-CN').name].some(value => normalizeSkillSearchValue(value).includes(search)));
  const librarySkills = recommended && !props.embedded && !props.qingjian ? availableSkills : sortSkills(visibleSkills, {
    order: props.sortOrders.catalogue, language: props.language, timeOf: skillPublishedTimestamp,
  });
  const loading = recommended ? market.checkingCapabilities || (market.enabled && (!market.state || market.state.loading))
    : (market.enabled ? Boolean(market.state?.loading) : loadingCatalogue) || loadingLibraryLocalSkills;
  const guideAddAction = props.tourStep ? ['catalogue', 'add'].includes(props.tourStep) : !props.qingjian && showAddTip && !props.installedByID.size;
  const tipSkill = guideAddAction && !props.selection && targetAgent && !props.isReadOnly && props.definitionReady && !market.cached
    && librarySkills.find(skill => !props.installedByID.has(skill.skillId) && (!skill.isLocalSkill || skill.canBind));
  const empty = props.unaddedOnly && !search && matchingSkills.length === 0
    ? <EmptyState icon={<Search size={21} />} title="当前范围没有未添加的技能" copy="取消「未添加」筛选，查看全部技能。" />
    : recommended && !search ? <EmptyState icon={<Sparkles size={21} />} title={props.selectedCategory ? '当前分类暂无推荐能力' : '暂无推荐能力'} copy={props.embedded || props.qingjian ? '关闭推荐即可查看此范围内的全部能力。' : '可切换到「全部」浏览能力。'} />
    : !search ? <EmptyState icon={<Search size={21} />} title={props.selectedCategory ? '当前分类暂无能力' : '暂无可用能力'}
      copy={props.selectedCategory ? '切换到「全部分类」查看更多能力。' :
        <button type="button" className="cc-skillhub-empty-refresh" onClick={() => props.onSearch(props.query)}>
          <RefreshCw size={14} aria-hidden="true" /> 刷新能力库
        </button>} />
    : <EmptyState icon={<Search size={21} />} title='没有找到匹配的能力' copy='换一个更宽泛的关键词再试试。' />;
  return (
    <section id='skillhub-catalogue-panel' data-loading-region='' className='cc-skillhub-surface cc-skillhub-catalogue' role='tabpanel' aria-labelledby='skillhub-catalogue-tab'>
      {props.recommendationsUnavailable && <div className='cc-skillhub-alert' role='status'>{props.embedded || props.qingjian ? '推荐暂不可用，已关闭推荐筛选。' : '推荐暂不可用，已切换到「全部」。'}</div>}
      {market.state?.error && <div className='cc-skillhub-alert error' role='status'>{market.state.error}<button type='button' className='icon-button' disabled={market.state.loading} onClick={market.refresh} aria-label='重新加载能力分类' title='重试'><RefreshCw size={15} /></button></div>}
      {!recommended && !hasMarketPage && catalogueError && <div className='cc-skillhub-alert error' role='alert'>{catalogueError}
        {legacySkills.length > 0 && <span> · 已保留上次加载的能力。</span>}
        <button type='button' className='icon-button' disabled={loadingCatalogue} onClick={() => props.onSearch(props.query)} aria-label='重新加载能力库' title='重试'><RefreshCw size={15} /></button>
      </div>}
      {!recommended && libraryLocalError && (props.qingjian ? (
        <div className="qj-local-notice" role="status" title={libraryLocalError}>
          本机技能暂未载入
          <button type="button" onClick={props.onRetryLocalSkills} disabled={loadingLibraryLocalSkills}>重新读取</button>
        </div>
      ) : <div className='cc-skillhub-alert error cc-skillhub-library-alert' role='alert'>{libraryLocalError}</div>)}
      {loading && librarySkills.length === 0 ? (
        <LoadingState kind='skills' label='正在读取能力库' />
      ) : librarySkills.length === 0 ? (
        !market.state?.error && (recommended || (hasMarketPage || !catalogueError) && (!libraryLocalError || props.qingjian && availableSkills.length > 0)) && empty
      ) : (
        <>
          {loading && <div className='cc-skillhub-library-status' role='status'><RefreshCw className='is-spinning' size={13} aria-hidden='true' /> {!recommended && completeSort ? '正在加载完整能力库以排序…' : '正在更新能力…'}</div>}
          <div className='cc-skillhub-grid'>
            {librarySkills.map((skill) => <CatalogueCard key={skill.skillId} skill={skill} {...props}
              targetAgent={targetAgent} showTip={skill === tipSkill} dismissTip={dismissAddTip}
              onInstallSkill={item => { attemptedSkill.current = item.skillId; return props.onInstallSkill(item); }}
              artwork={recommended && !props.qingjian ? recommendationArtwork.get(skill.skillId) : undefined} definitionReady={props.definitionReady && !market.cached} />)}
          </div>
        </>
      )}
      {hasMarketPage && market.state.cursor && <button type='button' className='cc-market-more' disabled={!market.enabled || market.state.loading} onClick={market.more}>{market.state.loading ? '读取中…' : '加载更多能力'}</button>}
    </section>
  );
}

// The title distinguishes related tools whose descriptions share the same keywords.
function qingjianIconKey(skill) {
  const title = String(skill.skillId || skill.displayName || skill.name || '').split('/').pop().toLowerCase();
  if (/\b(mail|email|inbox|newsletter)\b|邮件|邮箱/.test(title)) return 'mail';
  if (/\b(builder|scaffold)\b|搭建器/.test(title)) return 'builder';
  if (/\boperator\b|操作器/.test(title)) return 'operator';
  if (/\b(design|palette|color)\b|设计|配色/.test(title)) return 'design';
  return null;
}

function SkillIllustration({ skill, category, artwork, qingjian }) {
  const [failedArtwork, setFailedArtwork] = useState(null);
  const iconKey = (qingjian && qingjianIconKey(skill)) || skillIconKey(skill, category);
  const icons = {
    mail: Mail,
    builder: Blocks,
    operator: MousePointer2,
    browser: Globe2,
    app: AppWindow,
    image: ImageIcon,
    audio: AudioLines,
    document: FileText,
    review: ClipboardCheck,
    workspace: PanelsTopLeft,
    collaboration: PanelsTopLeft,
    monitoring: Activity,
    research: BookOpenCheck,
    test: FlaskConical,
    development: Code2,
    design: Palette,
    writing: PenLine,
    office: Clipboard,
    data: ChartNoAxesCombined,
    business: BriefcaseBusiness,
    finance: Landmark,
    search: Search,
    education: GraduationCap,
    life: Sparkles,
    other: Package,
  };
  const Icon = icons[iconKey] || Package;
  return <span className='cc-skillhub-card-illustration' data-icon-key={iconKey} aria-hidden='true'>
    {artwork && failedArtwork !== artwork ? <img
      src={`${import.meta.env.BASE_URL}skillhub/recommended/${artwork}.webp`}
      alt=''
      width={192}
      height={192}
      decoding='async'
      onError={() => setFailedArtwork(artwork)}
    /> : <Icon size={30} strokeWidth={1.5} />}
  </span>;
}

const CatalogueCard = memo(function CatalogueCard({ qingjian, installs, selection, submitting, toggleSelection, syncingWorkspace, artwork, categoryOf, onSkillCategoryChange, definitionReady, installedByID, isReadOnly, language, onInstallSkill, saving, sharingSkill, skill, skillAction, targetAgent, showTip, dismissTip, onGuideTarget }) {
  const { enabled: marketEnabled } = useMarketplace();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const actionRef = useRef(null);
  const detailsTriggerRef = useRef(null);
  const closeDetails = () => {
    setDetailsOpen(false);
    detailsTriggerRef.current?.focus({ preventScroll: true });
  };
  const summary = marketEnabled && typeof skill.presentationSummary?.summary === 'string' ? skill.presentationSummary.summary : '';
  const localized = localizedSkillText({ ...skill, description: summary || skill.description }, language);
  const label = localized.name;
  useLayoutEffect(() => {
    if (showTip && !detailsOpen && !publishOpen && !saving && !sharingSkill) {
      onGuideTarget({ button: actionRef.current, agent: targetAgent, label, dismiss: dismissTip });
      return () => onGuideTarget(null);
    }
  }, [showTip, detailsOpen, publishOpen, saving, sharingSkill, onGuideTarget, targetAgent, label, dismissTip]);
  const installedReference = installedByID.get(skill.skillId) || null;
  const installed = Boolean(installedReference);
  const updatable = !isReadOnly && isSkillHubUpdateAvailable(installedReference, skill);
  const install = installs?.items.find(item => item.skillId === skill.skillId);
  const queued = install && ['queued', 'saving', 'applying'].includes(install.state);
  const selectable = !installed && canQueueSkill(skill);
  const selected = selection?.has(skill.skillId);
  const adding = queued || (skillAction?.type === 'add' && skillAction.skillId === skill.skillId);
  const sharing = skill.isLocalSkill && sharingSkill === skill.localSkill?.name;
  const unavailable = skill.isLocalSkill && !skill.canBind
    && (!skill.localSkill?.canShare || skill.localSkill?.source === 'system');
  const ActionIcon = updatable ? RefreshCw : installed ? Check : Plus;
  const actionLabel = queued ? ({ queued: '排队中', saving: '添加中', applying: '生效中' })[install.state]
    : updatable
    ? (adding ? '更新中…' : '更新')
    : installed
      ? '已添加'
      : (adding || sharing ? '添加中…' : '添加');
  const version = formatSkillHubVersion(skill.latestVersion) || '待确认';
  const publisher = formatSkillHubPublisher(skill);
  const publishedAt = skillPublishedTimestamp(skill);
  const publishedTime = publishedAt ? formatCataloguePublishedTime(publishedAt) : '发布时间待确认';
  const sourceMetadata = skill.isLocalSkill
    ? skill.sourceLabel || '本机'
    : `发布人：${publisher} · ${publishedTime} · 版本：${version}`;
  const description = localized.description;
  return (
    <article className={`cc-skillhub-card${selected ? ' is-picked' : ''}${queued ? ' is-installing' : ''}${installed ? ' is-added' : ''}${updatable ? ' is-updatable' : ''}`}>
      {selection && !isReadOnly ? <button type="button" className="cc-skillhub-card-open"
        aria-label={`勾选 ${label}`} aria-pressed={selected} tabIndex={-1}
        disabled={!definitionReady || submitting || !selectable} onClick={() => toggleSelection(skill)} />
        : <button ref={detailsTriggerRef} type='button' className='cc-skillhub-card-open' aria-label={`查看 ${label} 详情`} aria-haspopup='dialog' onClick={() => setDetailsOpen(true)}><span className='cc-visually-hidden'>查看 {label} 详情</span></button>}
      <div className={`cc-skillhub-card-main${artwork ? ' has-recommendation-artwork' : ''}`}>
        <SkillIllustration qingjian={qingjian} skill={skill} category={categoryOf(skill)} artwork={artwork} />
        <div className='cc-skillhub-card-copy'>
          <div className='cc-skillhub-card-title'>
            <h3 title={label}>{label}</h3>
          </div>
          <p>{description || '这个能力暂时没有补充说明。'}</p>
        </div>
        <div className='cc-skillhub-card-actions'>
          {!isReadOnly && selection ? (
            <input className="cc-skill-pick" type="checkbox" checked={Boolean(selected)}
              aria-label={`选择 ${label}`} disabled={!definitionReady || submitting || !selectable}
              title={installed ? '此能力已添加' : !selectable ? '此能力需要单独确认' : `选择 ${label}`}
              onChange={() => toggleSelection(skill)} />
          ) : !isReadOnly && <button
            type='button'
            className={updatable ? 'update' : installed ? 'added' : 'primary'}
            aria-label={updatable ? `更新 ${label} 到 ${formatSkillHubVersion(skill.latestVersion) || '最新版本'}` : `${actionLabel} ${label}`}
            ref={actionRef}
            disabled={!definitionReady || (installed && !updatable) || unavailable || queued || syncingWorkspace
              || (saving && !(installs?.busy && selectable)) || Boolean(sharingSkill) || Boolean(skillAction)}
            title={skillAction ? '正在更新助手能力，请稍候' : unavailable
              ? '此能力暂时不能同步'
              : updatable ? `更新到 ${formatSkillHubVersion(skill.latestVersion)}` : targetAgent && !installed ? `把「${label}」添加给「${targetAgent}」` : `${actionLabel} ${label}`}
            onClick={() => skill.isLocalSkill && !skill.canBind ? setPublishOpen(true) : onInstallSkill(skill)}
          >
            {adding || sharing ? <RefreshCw className='is-spinning' size={14} aria-hidden='true' /> : <ActionIcon size={14} aria-hidden='true' />}
            <span className={qingjian || queued || (installed && !updatable) ? undefined : 'cc-visually-hidden'}>{actionLabel}</span>
          </button>}
        </div>
      </div>
      <div className='cc-skillhub-card-footer'>
        <div className={`cc-skillhub-card-source${skill.isLocalSkill ? ' is-local' : ''}`} title={sourceMetadata}>
          {skill.isLocalSkill ? <span>{sourceMetadata}</span> : <>
            <span className='cc-skillhub-card-publisher'>{qingjian ? skill.publisherDisplayName || skill.author || publisher : `发布人：${publisher}`}</span>
            <time dateTime={publishedAt ? new Date(publishedAt).toISOString() : undefined}>{publishedTime}</time>
            <span className='cc-skillhub-card-version'>{!qingjian && '版本：'}{version}</span>
          </>}
        </div>
      </div>
      {detailsOpen && createPortal(
        <SkillDetailsDialog
          cataloguePreview
          readOnly={isReadOnly}
          details={{ ...skill, description: language === 'zh-CN' ? localized.description : skill.description }}
          label={label}
          skill={{
            ...skill,
            version: skill.latestVersion,
            localOnly: skill.isLocalSkill && !skill.canBind,
            localName: skill.localSkill?.name,
          }}
          onClose={closeDetails}
        />,
        document.body,
      )}
      {publishOpen && <SkillPublishDialog skill={skill} category={categoryOf(skill)} returnFocusRef={actionRef}
        onClose={() => setPublishOpen(false)} onConfirm={value => {
          onSkillCategoryChange(skill, value);
          setPublishOpen(false);
          onInstallSkill(skill);
        }} />}
    </article>
  );
});

function formatCataloguePublishedTime(value) {
  const timestamp = typeof value === 'number' ? value : Date.parse(String(value || ''));
  if (!Number.isFinite(timestamp)) return '发布时间待确认';
  return SKILLHUB_TIME_FORMATTER
    ? SKILLHUB_TIME_FORMATTER.format(new Date(timestamp))
    : new Date(timestamp).toLocaleString();
}

function formatAddedSkillVersion(skill, privateReference) {
  const displayVersion = String(skill?.displayVersion || '').trim();
  if (displayVersion) return /^\d+(?:\.\d+)*$/.test(displayVersion) ? `v${displayVersion}` : displayVersion;
  if (privateReference && Number.isSafeInteger(skill?.revisionNumber) && skill.revisionNumber > 0) {
    return `第 ${skill.revisionNumber} 版`;
  }
  if (privateReference || skill?.localOnly) return '';
  return formatSkillHubVersion(skill?.version);
}

function PublicationTools(props) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="cc-skillhub-publication-tools">
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <ChevronDown size={15} aria-hidden="true" /> 发布与同步
      </button>
      {expanded && <PublicationActions key={props.selectedBotUID} {...props} />}
    </div>
  );
}

function PublicationActions(props) {
  const { devices, localSkills, localSkillsError, loadingDevices, loadingLocalSkills, localNotice, runtimeRouteError, selectedDeviceID } = props;
  return (
    <section data-loading-region="" className="cc-skillhub-custom" aria-label="发布与同步">
      <CustomToolbar {...props} />
      {!loadingDevices && devices?.length === 0 && !runtimeRouteError && !localSkillsError && (
        <div className='cc-skillhub-alert error' role='alert'>没有检测到支持 SkillHub 的在线 XiaoBa 运行环境，请确认对应 XiaoBa 已启动、已更新并连接到 CatsCo。</div>
      )}
      {!loadingDevices && devices?.length > 1 && !selectedDeviceID && (
        <div className='cc-skillhub-alert error' role='alert'>检测到多个可用的 XiaoBa 运行环境。为避免修改错工作区，请只保留一个对应运行环境在线后刷新。</div>
      )}
      {localNotice && <div className='cc-skillhub-alert success' role='status'>{localNotice}</div>}
      {localSkillsError && <div className='cc-skillhub-alert error' role='alert'>{localSkillsError}</div>}
      {loadingDevices || loadingLocalSkills ? (
        <LoadingState kind='skills' label='正在读取工作区能力' copy='正在同步当前 Agent 对应的 XiaoBa 运行工作区。' />
      ) : runtimeRouteError ? (
        <EmptyState status icon={<Info size={21} />} title={runtimeRouteError} copy='点击上方“刷新”，重新检查运行环境。' />
      ) : !selectedDeviceID || (localSkillsError && !localSkills.length) ? null : localSkills.length === 0 ? (
        <EmptyState icon={<Wrench size={21} />} title='还没有自定义能力' copy='在 XiaoBa 中创建 Skill 后，回到这里刷新。' />
      ) : <CustomGrid {...props} />}
    </section>
  );
}

function CustomToolbar({
  devices, loadingDevices, loadingLocalSkills, localSkills,
  localWorkspaceRevision, onRefreshLocal, onSyncWorkspace,
  saving, selectedBotUID, selectedDeviceID, sharingSkill, supportsWorkspaceSync,
  syncingWorkspace,
}) {
  const selectedDevice = devices?.find(device => String(device?.deviceId || '') === String(selectedDeviceID || ''));
  const isServerRuntime = selectedDevice?.runtimeRole === 'server';
  const hasInvalidSkill = localSkills.some(skill => Boolean(skill.shareError));
  const syncDisabled = !selectedBotUID
    || !selectedDeviceID
    || !supportsWorkspaceSync
    || !localWorkspaceRevision
    || localSkills.length === 0
    || hasInvalidSkill
    || loadingDevices
    || loadingLocalSkills
    || saving
    || Boolean(sharingSkill)
    || syncingWorkspace;
  const syncTitle = !supportsWorkspaceSync
    ? '目标 XiaoBa 尚不支持批量同步，请更新到最新 main 并重启。'
    : hasInvalidSkill
      ? '工作区中存在无法同步的 Skill，请先修复。'
      : '用当前运行工作区完整覆盖该 Agent 的 BotDefinition 配置；未发布 Skill 保持 Bot 私有。';
  return (
    <div className='cc-skillhub-custom-toolbar'>
      <div className="cc-skillhub-runtime-label">{isServerRuntime
        ? `服务器 · ${selectedDevice.displayName || 'XiaoBa Server'}`
        : selectedDevice ? '本地设备' : ''}</div>
      <div className='cc-skillhub-local-actions'>
        <button type='button' className='primary' onClick={onSyncWorkspace} disabled={syncDisabled} title={syncTitle}>
          <Share2 size={14} aria-hidden='true' /> {syncingWorkspace ? '覆盖中…' : '用此工作区覆盖 Agent 配置'}
        </button>
        <button type='button' onClick={onRefreshLocal} disabled={!selectedBotUID || loadingDevices || loadingLocalSkills || saving || Boolean(sharingSkill) || syncingWorkspace}>
          <RefreshCw className={loadingLocalSkills ? 'is-spinning' : ''} size={14} aria-hidden='true' /> {loadingLocalSkills ? '刷新中…' : '刷新'}
        </button>
      </div>
    </div>
  );
}

function CustomGrid(props) {
  return <div className='cc-skillhub-local-grid'>{props.localSkills.map((skill) => <CustomCard key={`${skill.relativePath}:${skill.name}`} skill={skill} {...props} />)}</div>;
}

export function resolveRuntimeSkillPresentation(skill, catalogueByID, fallbackDetailsByID = {}) {
  const reference = skill?.skillHub?.reference || skill?.reference || {};
  const skillId = String(
    reference?.skillId
    || reference?.skill_id
    || skill?.cloudSkillId
    || skill?.skillId
    || '',
  ).trim();
  const details = skillId
    ? (catalogueByID?.get(skillId) || fallbackDetailsByID?.[skillId] || null)
    : null;
  const displayName = String(
    details?.displayName
    || skill?.skillHub?.displayName
    || skill?.skillHub?.display_name
    || skill?.displayName
    || skill?.display_name
    || skill?.title
    || skill?.name
    || '',
  ).trim();
  const directory = String(skill?.relativePath || skill?.path || skill?.name || '').trim();
  const version = formatSkillHubVersion(
    reference?.version
    || skill?.skillHub?.version
    || skill?.version
    || details?.latestVersion,
  );
  const publisher = formatSkillHubPublisher({
    ...(skill?.skillHub || {}),
    ...skill,
    ...(details || {}),
  }, '');
  return { details, directory, displayName, publisher, skillId, version };
}

const CustomCard = memo(function CustomCard({ categoryOf, onSkillCategoryChange, catalogueByID, definitionReady, installedByID, isLocalSkillShared, loadingLocalSkills, onShareLocalSkill, onLoadPublicationReport, onRepairPublication, publicationReports, saving, selectedDeviceID, sharingSkill, skill, skillHubUpdateDetailsByID, syncingWorkspace }) {
  const [publishOpen, setPublishOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const actionRef = useRef(null);
  const reportRef = useRef(null);
  const reference = skill.skillHub?.reference;
  const installedReference = reference?.skillId ? installedByID.get(reference.skillId) : null;
  const shared = isLocalSkillShared(skill, installedReference);
  const blocked = Boolean(skill.shareError);
  const canShare = !blocked && skill.canShare !== false && skill.source !== 'system' && !shared;
  const statusClass = blocked ? 'blocked' : shared ? 'synced' : 'local';
  const statusLabel = blocked ? '无法发布' : shared ? '已发布' : '未发布';
  const { displayName, publisher, version } = resolveRuntimeSkillPresentation(skill, catalogueByID, skillHubUpdateDetailsByID);
  const publicationReport = publicationReports?.[skill.localSkillId] || null;
  return (
    <article className='cc-skillhub-local-card'>
      <div className='cc-skillhub-local-card-heading'><strong>{displayName}</strong><span className={`cc-skillhub-status ${statusClass}`}>{statusLabel}</span></div>
      <p className={blocked ? 'cc-skillhub-validation-error' : undefined} title={skill.shareError || skill.description || undefined}>
        {skill.shareError || skill.description || '这个自定义能力暂时没有补充说明。'}
      </p>
      {(version || publisher) && <div className='cc-skillhub-local-meta'>
        {version && <span>版本 {version}</span>}
        {publisher && <span>发布者 {publisher}</span>}
      </div>}
      <button ref={actionRef} type='button' className={shared ? 'added' : 'primary'} disabled={!canShare || !selectedDeviceID || !definitionReady || loadingLocalSkills || saving || Boolean(sharingSkill) || syncingWorkspace} onClick={() => setPublishOpen(true)} title={blocked ? skill.shareError : undefined}>
        {blocked ? <Info size={14} aria-hidden='true' /> : shared ? <Check size={14} aria-hidden='true' /> : <Share2 size={14} aria-hidden='true' />}
        {blocked ? '请先修复此 Skill' : shared ? '已发布到团队' : sharingSkill === skill.name ? '发布并添加中…' : '发布并添加'}
      </button>
      {publicationReport && <button ref={reportRef} type='button' className='cc-skillhub-publication-report-button' onClick={() => {
        setReportOpen(true);
        onLoadPublicationReport?.(skill);
      }}>
        <ClipboardCheck size={14} aria-hidden='true' /> 查看发布报告
      </button>}
      {publishOpen && <SkillPublishDialog skill={skill} category={categoryOf(skill)} returnFocusRef={actionRef}
        onClose={() => setPublishOpen(false)} onConfirm={value => {
          onSkillCategoryChange(skill, value);
          setPublishOpen(false);
          onShareLocalSkill(skill);
        }} />}
      {reportOpen && publicationReport && <PublicationReportDialog report={publicationReport} returnFocusRef={reportRef}
        onRepair={onRepairPublication ? () => onRepairPublication(skill) : undefined}
        onRetry={() => onLoadPublicationReport?.(skill)} onClose={() => setReportOpen(false)} />}
    </article>
  );
});

function SkillPublishDialog({ skill, category, onClose, onConfirm, returnFocusRef }) {
  const [value, setValue] = useState(category);
  const dialogRef = useRef(null);
  const cancelRef = useRef(null);
  const titleId = useId();
  const descriptionId = useId();
  useDialogBehavior(dialogRef, { onClose, initialFocusRef: cancelRef, returnFocusRef });
  return createPortal(
    <div className='cc-skillhub-detail-overlay' onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialogRef} tabIndex={-1} className='cc-skillhub-detail-dialog cc-skillhub-publish-dialog' role='dialog' aria-modal='true' aria-labelledby={titleId} aria-describedby={descriptionId}>
        <header className='cc-skillhub-detail-header'>
          <span className='cc-skillhub-detail-icon' aria-hidden='true'><Share2 size={19} /></span>
          <div><span>发布能力</span><h2 id={titleId}>{skill.displayName || skill.name || skill.skillId}</h2></div>
          <button type='button' className='icon-button' aria-label='关闭发布确认' onClick={onClose}><X size={17} aria-hidden='true' /></button>
        </header>
        <p id={descriptionId} className='cc-skillhub-detail-description'>发布到团队，并添加到当前 Agent。</p>
        <div className='cc-skillhub-publish-category'><SkillCategoryField skill={skill} value={value} onChange={(_, next) => setValue(next)} /></div>
        <footer className='cc-skillhub-detail-footer'>
          <button ref={cancelRef} type='button' onClick={onClose}>取消</button>
          <button type='button' disabled={!value} onClick={() => onConfirm(value)}>发布并添加</button>
        </footer>
      </section>
    </div>, document.body,
  );
}

function EmptyState({ copy, icon, status = false, title }) {
  return <div className='cc-skillhub-empty' role={status ? 'status' : undefined}>{icon}{title && <strong>{title}</strong>}{copy && <span>{copy}</span>}</div>;
}
