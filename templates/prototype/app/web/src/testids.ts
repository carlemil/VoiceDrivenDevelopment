// Re-exports the reserved data-testid registry. Add keys to contracts/testids.json (append only).
import ids from '../../../contracts/testids.json';

export const TESTIDS: Readonly<Record<string, string>> = ids;
