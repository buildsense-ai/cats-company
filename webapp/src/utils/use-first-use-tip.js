import { useCallback, useMemo, useState } from 'react';
import { readStorageValue, writeStorageValue } from './storage-access';

export default function useFirstUseTip(feature, userId) {
  const key = userId ? `cc_tip_v1:${feature}:${userId}` : '';
  const previouslySeen = useMemo(() => !key || readStorageValue(key) === '1', [key]);
  const [dismissed, setDismissed] = useState('');
  const dismiss = useCallback(() => {
    if (!key) return;
    writeStorageValue(key, '1');
    setDismissed(key);
  }, [key]);
  return [!previouslySeen && dismissed !== key, dismiss];
}
