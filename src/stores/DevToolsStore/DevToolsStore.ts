import { create } from 'zustand';
import { DevToolsStore, DevToolsStoreValues } from './DevToolsStore.types';

const DEFAULT_DEV_TOOLS_STORE_VALUES: DevToolsStoreValues = {
  isHudOn: false,
  showImageTileBoundaries: false
};

export const useDevToolsStore = create<DevToolsStore>((set) => ({
  ...DEFAULT_DEV_TOOLS_STORE_VALUES,
  toggleHud: () => set((store) => ({ isHudOn: !store.isHudOn })),
  toggleImageTileBoundaries: () => set((store) => ({ showImageTileBoundaries: !store.showImageTileBoundaries }))
}));
