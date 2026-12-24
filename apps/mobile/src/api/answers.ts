import * as FileSystem from 'expo-file-system/legacy';

/**
 * The last answer to each question, so a screen opens with what it showed last time and is
 * brought up to date behind it. In memory, and in the app's own cache folder for the next
 * launch. Pay is never written to the file, and all of it goes when the person signs out.
 */
const FOLDER = `${FileSystem.cacheDirectory ?? ''}answers/`;
/** The pay in a dashboard answer, which no kept screen shows. */
const PAY = new Set(['monthlySalary', 'payable', 'pfAmount', 'allowance']);
const withoutPay = (key: string, value: unknown) => (PAY.has(key) ? undefined : value);
const memory = new Map<string, unknown>();
/** Goes up at sign-out, so an answer already on its way is not kept for the next person. */
let person = 0;

/** Plain letters only: the phone reads an encoded slash in a file name as a folder. */
const fileOf = (path: string) => `${FOLDER}${path.replace(/[^A-Za-z0-9-]/g, '_')}.json`;

export const answers = {
  person: () => person,

  /** At once, when it was read since the app opened. */
  peek: (path: string): unknown => memory.get(path),

  async read(path: string): Promise<unknown> {
    if (memory.has(path)) return memory.get(path);
    const asked = person;
    try {
      const value: unknown = JSON.parse(await FileSystem.readAsStringAsync(fileOf(path)));
      return asked === person ? value : undefined;
    } catch {
      return undefined;
    }
  },

  async keep(path: string, value: unknown, asked: number): Promise<void> {
    if (asked !== person) return;
    memory.set(path, value);
    try {
      await FileSystem.makeDirectoryAsync(FOLDER, { intermediates: true });
      if (asked === person) await FileSystem.writeAsStringAsync(fileOf(path), JSON.stringify(value, withoutPay));
      // Signed out while it was being written.
      if (asked !== person) await FileSystem.deleteAsync(fileOf(path), { idempotent: true });
    } catch {
      // Only a head start for the next launch.
    }
  },

  async forget(): Promise<void> {
    person += 1;
    memory.clear();
    await FileSystem.deleteAsync(FOLDER, { idempotent: true }).catch(() => undefined);
  },
};
