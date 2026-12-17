import { AsyncEntry } from '@napi-rs/keyring';
import { Refusal } from './errors.ts';

export interface Keychain {
  get(): Promise<Buffer | null>;
  set(key: Buffer): Promise<void>;
  delete(): Promise<void>;
}

/** The computer's own keychain. There is no unencrypted fallback on purpose. */
export function osKeychain(service = 'zephorget'): Keychain {
  const guard = async <T>(work: (entry: AsyncEntry) => Promise<T>): Promise<T> => {
    try {
      return await work(new AsyncEntry(service, 'encryption-key'));
    } catch (cause) {
      throw Object.assign(
        new Refusal('no_keychain', "Zephorget can't reach this computer's keychain, so nothing was saved. Unlock it and try again."),
        { cause },
      );
    }
  };
  return {
    get: () => guard(async (e) => {
      const value = await e.getPassword();
      return value ? Buffer.from(value, 'base64') : null;
    }),
    set: (key) => guard(async (e) => { await e.setPassword(key.toString('base64')); }),
    delete: () => guard(async (e) => { if (await e.getPassword()) await e.deletePassword(); }),
  };
}
