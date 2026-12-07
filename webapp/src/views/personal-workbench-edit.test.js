import { describe, expect, it } from 'vitest';
import { workbenchDefinition } from './personal-workbench-definition';
import { parseWorkbenchEdit, workbenchEditContract } from './personal-workbench-edit';

const image = { id: 'file:grp_1:2', title: '截图', section: 'image' };
const apps = [{ id: 'app:1', title: '笔记', section: 'app' }];
const definition = workbenchDefinition({ title: '我的工作台', favoriteIds: [image.id] });
const encode = changes => JSON.stringify({ contract: workbenchEditContract, changes });

describe('workbench edit proposals', () => {
  it('returns a previewable revision without changing the saved definition or favorites', () => {
    const result = parseWorkbenchEdit('我建议这样改。\n```json\n' + encode({
      title: ' 资料库 ', modules: ['file', 'image'], hiddenIds: [image.id], shortcuts: [apps[0].id],
    }) + '\n```', definition, [image, ...apps]);
    expect(result.reply).toBe('我建议这样改。');
    expect(result.proposal.definition).toMatchObject({ title: '资料库', hiddenIds: [image.id], favoriteIds: [image.id] });
    expect(definition.title).toBe('我的工作台');
    expect(result.proposal.changes.find(change => change.field === 'hiddenIds').after).toBe('截图');
  });

  it('rejects the whole proposal for unauthorized fields or unknown IDs', () => {
    for (const invalid of [{ favoriteIds: [] }, { shortcuts: [image.id] }, { hiddenIds: ['file:unrelated'] },
      { modules: ['image', 'image'] }, { layout: 'custom' }]) {
      const result = parseWorkbenchEdit(encode({ title: '修改过', ...invalid }), definition, [image, ...apps]);
      expect(result.invalid).toBe(true);
      expect(result.proposal).toBeUndefined();
    }
  });
});
