import { type CharacterProfile, parseCharacterProfiles } from '../../core/src/characterProfiles.js';
import { DEFAULT_CHARACTER_PROFILES } from '../../core/src/defaultCharacterProfiles.js';
import { parseWardrobeItems, type WardrobeItem } from '../../core/src/wardrobeItems.js';
import { CHARACTER_PROFILES_FILE_NAME, WARDROBE_ITEMS_FILE_NAME } from './constants.js';
import { cachedJsonFile } from './jsonFileWatcher.js';

/**
 * The cached cast: characters.json and wardrobe-items.json as last read or written. Only
 * the cache lives here (the palette count reads it); saving, answering the client messages
 * and watching the files is characterProfilesPersistence.ts, which also renumbers looks —
 * so this module depends on nothing that could depend back on it.
 */
/** characters.json: the character profiles. Absent means the six defaults. */
export const characterProfilesFile = cachedJsonFile<CharacterProfile[]>({
  fileName: CHARACTER_PROFILES_FILE_NAME,
  label: 'character profiles',
  parse: parseCharacterProfiles,
  fallback: () => structuredClone([...DEFAULT_CHARACTER_PROFILES]),
});

/** wardrobe-items.json: the custom wardrobe items. Absent means none. */
export const wardrobeItemsFile = cachedJsonFile<WardrobeItem[]>({
  fileName: WARDROBE_ITEMS_FILE_NAME,
  label: 'wardrobe items',
  parse: parseWardrobeItems,
  fallback: () => [],
});

/** The saved profiles, or the defaults. Read from disk once, then served from the cache. */
export function getCharacterProfiles(): CharacterProfile[] {
  return characterProfilesFile.get();
}

/** The saved custom wardrobe items (none when absent). Read once, then served from the cache. */
export function getWardrobeItems(): WardrobeItem[] {
  return wardrobeItemsFile.get();
}
