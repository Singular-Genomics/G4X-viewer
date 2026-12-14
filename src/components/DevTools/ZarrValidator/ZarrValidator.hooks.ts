import { useCallback, useEffect, useRef, useState } from 'react';
import { useZarrDataStore } from '../../../stores/ZarrDataStore';
import { validateZarr } from './ZarrValidator.helpers';
import { ZarrValidationMode, ZarrValidationProgress, ZarrValidationReport } from './ZarrValidator.types';

export const useZarrValidation = () => {
  const zarrStoreFactory = useZarrDataStore((store) => store.zarrStoreFactory);
  const abortControllerRef = useRef<AbortController | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState<ZarrValidationProgress | null>(null);
  const [report, setReport] = useState<ZarrValidationReport | null>(null);

  // Reset on dataset change
  useEffect(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsRunning(false);
    setReport(null);
    setProgress(null);
  }, [zarrStoreFactory]);

  useEffect(() => () => abortControllerRef.current?.abort(), []);

  const start = useCallback(
    async (mode: ZarrValidationMode) => {
      if (!zarrStoreFactory) return;
      const abortController = new AbortController();
      abortControllerRef.current = abortController;
      setIsRunning(true);
      setReport(null);
      setProgress(null);

      const result = await validateZarr({
        mode,
        storeFactory: zarrStoreFactory,
        signal: abortController.signal,
        onProgress: (nextProgress) => {
          if (abortControllerRef.current === abortController) setProgress(nextProgress);
        }
      });

      if (abortControllerRef.current !== abortController) return;
      setReport(result);
      setIsRunning(false);
    },
    [zarrStoreFactory]
  );

  const cancel = useCallback(() => abortControllerRef.current?.abort(), []);

  return { canValidate: !!zarrStoreFactory, isRunning, progress, report, start, cancel };
};
