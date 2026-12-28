/**
 * Lookiale v4.0.0 — StorageManager
 * Persistenza locale privacy-first delle preferenze utente in localStorage.
 * Include migrazione automatica da lookiale_v3_settings.
 */

const STORAGE_KEY = 'lookiale_v4_settings';
const LEGACY_KEYS = ['lookiale_v3_settings'];

export class StorageManager {
  constructor(defaults = {}) {
    this.defaults = defaults;
  }

  load() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        return { ...this.defaults, ...JSON.parse(raw) };
      }
      for (const legacyKey of LEGACY_KEYS) {
        const legacyRaw = window.localStorage.getItem(legacyKey);
        if (legacyRaw) {
          const merged = { ...this.defaults, ...JSON.parse(legacyRaw) };
          this.save(merged);
          return merged;
        }
      }
      return { ...this.defaults };
    } catch {
      return { ...this.defaults };
    }
  }

  save(settings) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
      return true;
    } catch {
      return false;
    }
  }

  clear() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignora
    }
  }
}
