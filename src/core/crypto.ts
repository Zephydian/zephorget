import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

/** Encrypts personal details and makes keyed fingerprints that cannot be guessed without the key. */
export class Vault {
  readonly #enc: Buffer;
  readonly #mac: Buffer;

  constructor(master: Buffer) {
    if (master.length !== 32) throw new Error('The encryption key has the wrong length');
    const derive = (info: string) => Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), info, 32));
    this.#enc = derive('zephorget/encrypt/v1');
    this.#mac = derive('zephorget/fingerprint/v1');
  }

  /** `place` ties the data to where it is stored, so it cannot be moved to another row. */
  seal(value: unknown, place: string): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#enc, iv).setAAD(Buffer.from(place));
    const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  open<T>(sealed: Uint8Array, place: string): T {
    const data = Buffer.from(sealed);
    const decipher = createDecipheriv('aes-256-gcm', this.#enc, data.subarray(0, 12), { authTagLength: 16 })
      .setAAD(Buffer.from(place)).setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')) as T;
  }

  fingerprint(value: unknown, purpose: string): string {
    return createHmac('sha256', this.#mac).update(JSON.stringify([purpose, value])).digest('hex');
  }
}
