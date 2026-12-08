import type { AetherApi } from '../shared/api';

declare global {
  interface Window {
    aether: AetherApi;
  }
}

export {};
