/**
 * Board content migrations shared by the backup importer and snapshot restore.
 *
 * These helpers are intentionally pure and dependency-free so they can be used
 * by the snapshot helpers without pulling in the persistence/Yjs stack.
 */

type OfflineVotes = number | Record<string, number> | undefined;

interface MigratableCard {
  offlineVotes?: OfflineVotes;
}

/**
 * Normalize the legacy numeric `offlineVotes` counter to the per-voter map
 * shape (`{ offline_1: n }`). Missing values become `{}`.
 */
export function migrateOfflineVotes<T extends MigratableCard>(cards: T[] | undefined | null): T[] {
  return (cards || []).map(card => ({
    ...card,
    offlineVotes:
      typeof card.offlineVotes === 'number'
        ? card.offlineVotes > 0
          ? { offline_1: card.offlineVotes }
          : {}
        : card.offlineVotes || {},
  })) as T[];
}
