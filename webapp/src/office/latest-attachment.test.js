import { describe, expect, it } from 'vitest';
import { boundOfficeAlternative } from './latest-attachment';
import { applyOfficeLatestVersion, officeVersionSource } from './version-binding';

const file = {
  name: 'deck.pptx', url: '/files/a.pptx',
  annotation_source: { topic_id: 'grp_1', message_id: 10, attachment_index: 1 },
};
const latest = { name: 'deck.pptx', file_key: 'b', url: '/files/b.pptx' };
const source = officeVersionSource(file);

describe('immutable attachment previews', () => {
  it('keeps same-name uploads separate and offers a bound revision explicitly', () => {
    expect(boundOfficeAlternative(file, latest)).toBeNull();
    const resolved = applyOfficeLatestVersion(file, source, latest);
    expect(boundOfficeAlternative(file, resolved)).toBe(resolved);
    expect(file.url).toBe('/files/a.pptx');
  });

  it.each([{ source_message_id: 11 }, { source_attachment_index: 0 },
    { topic_id: 'other' }, { source_file_key: 'unrelated' }])('rejects a mismatched binding %o', change => {
    const resolved = applyOfficeLatestVersion(file, { ...source, ...change }, latest);
    expect(boundOfficeAlternative(file, resolved)).toBeNull();
  });
});
