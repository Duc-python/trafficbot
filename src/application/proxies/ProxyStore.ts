import { mkdir, readFile, readdir, writeFile, unlink } from 'fs/promises';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { ProxyRecord } from '../../domain/control/ProxyContract';
import { encryptionService } from '../../infrastructure/security/EncryptionService';

export class ProxyStore {
  private dir: string;
  private ensured = false;

  constructor(dataDir: string = process.env.SESSIONS_DATA_DIR || './sessions') {
    this.dir = join(dataDir, 'proxies');
  }

  private filePath(id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid proxy ID');
    return join(this.dir, `${id}.json`);
  }

  async ensureDir(): Promise<void> {
    if (this.ensured) return;
    await mkdir(this.dir, { recursive: true });
    this.ensured = true;
  }

  async list(): Promise<ProxyRecord[]> {
    await this.ensureDir();
    const names = (await readdir(this.dir).catch(() => [] as string[])).filter(name => name.endsWith('.json'));
    const records = await Promise.all(names.map(async name => {
      try {
        const raw = await readFile(join(this.dir, name), 'utf8');
        return JSON.parse(raw) as ProxyRecord;
      } catch {
        return undefined;
      }
    }));
    return records.filter((record): record is ProxyRecord => record !== undefined);
  }

  async get(id: string): Promise<ProxyRecord | undefined> {
    try {
      const raw = await readFile(this.filePath(id), 'utf8');
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }

  async save(record: ProxyRecord): Promise<void> {
    await this.ensureDir();
    await writeFile(this.filePath(record.id), JSON.stringify(record, null, 2), 'utf8');
  }

  async add(record: Omit<ProxyRecord, 'id' | 'passwordEncrypted'> & { password?: string }): Promise<ProxyRecord> {
    const id = randomUUID();
    const { password, ...fields } = record;
    const newRecord: ProxyRecord = {
      ...fields,
      id,
      passwordEncrypted: password ? encryptionService.encrypt(password) : undefined,
    };
    await this.save(newRecord);
    return newRecord;
  }

  async update(id: string, updates: Partial<ProxyRecord> & { password?: string }): Promise<ProxyRecord | undefined> {
    const record = await this.get(id);
    if (!record) return undefined;

    const { password, ...changes } = updates;
    if (password !== undefined) {
      record.passwordEncrypted = password === '' ? undefined : encryptionService.encrypt(password);
    }
    Object.assign(record, changes);

    await this.save(record);
    return record;
  }

  /** Gets the decrypted password for a proxy */
  async getPassword(id: string): Promise<string | undefined> {
    const record = await this.get(id);
    if (!record || !record.passwordEncrypted) return undefined;
    return encryptionService.decrypt(record.passwordEncrypted);
  }

  async delete(id: string): Promise<boolean> {
    try {
      await unlink(this.filePath(id));
      return true;
    } catch {
      return false;
    }
  }
}

export const proxyStore = new ProxyStore();
