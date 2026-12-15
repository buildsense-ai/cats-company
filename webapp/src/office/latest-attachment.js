import { officeVersionSource } from './version-binding';

// A later upload with the same name may be another person's file. Only a
// saved binding with the same immutable source can offer a revision.
export function boundOfficeAlternative(file, resolved) {
  if (!file?.url || !resolved?.url || file.url === resolved.url || !resolved.office_latest) return null;
  const original = officeVersionSource(file);
  const source = resolved.office_version_source;
  if (!original || !source || source.topic_id !== original.topic_id
    || source.source_message_id !== original.source_message_id
    || source.source_attachment_index !== original.source_attachment_index
    || source.source_file_key !== original.source_file_key) return null;
  return resolved;
}
