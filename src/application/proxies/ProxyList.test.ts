import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { loadProxyFile, parseProxyLine, parseProxyList } from './ProxyList';

describe('parseProxyLine', () => {
  it('parses host:port, scheme and credentials forms', () => {
    expect(parseProxyLine('1.2.3.4:8080')).toEqual({ protocol: 'http', host: '1.2.3.4', port: 8080, username: undefined, password: undefined });
    expect(parseProxyLine('socks5://proxy.example.com:1080')).toEqual({ protocol: 'socks5', host: 'proxy.example.com', port: 1080, username: undefined, password: undefined });
    expect(parseProxyLine('https://user:secret@proxy.example.com:443')).toEqual({ protocol: 'https', host: 'proxy.example.com', port: 443, username: 'user', password: 'secret' });
    expect(parseProxyLine('http://us%40er:p%3Ass@proxy.example.com:8080')).toEqual({ protocol: 'http', host: 'proxy.example.com', port: 8080, username: 'us@er', password: 'p:ss' });
    expect(parseProxyLine('[2001:db8::1]:3128')).toEqual({ protocol: 'http', host: '[2001:db8::1]', port: 3128, username: undefined, password: undefined });
    expect(parseProxyLine('proxy.example.com:8080:user:secret')).toEqual({ protocol: 'http', host: 'proxy.example.com', port: 8080, username: 'user', password: 'secret' });
    expect(parseProxyLine('socks5://proxy.example.com:1080:user:secret')).toBeUndefined();
    expect(parseProxyLine('proxy.example.com:8080:user:pass:extra')).toBeUndefined();
    expect(parseProxyLine('proxy.example.com:8080::secret')).toBeUndefined();
  });

  it('rejects malformed, unsupported and credential-unsafe entries without leaking input', () => {
    for (const line of [
      'ftp://proxy.example.com:21',
      'proxy.example.com',
      ':8080',
      'proxy.example.com:',
      'proxy.example.com:70000',
      'proxy.example.com:0',
      'user@proxy.example.com:8080',
      'user:@proxy.example.com:8080',
      ':pass@proxy.example.com:8080',
      'proxy.example.com:8080/path',
      'proxy.example.com:8080?secret=1',
      'socks5://user:secret@proxy.example.com:1080',
      '2001:db8::1:3128',
      `proxy.example.com:8080\nsecret`,
      'proxy.example.com:8080'.padEnd(9000, '0'),
    ]) {
      expect(parseProxyLine(line)).toBeUndefined();
    }
  });

  it('accepts a UTF-8 BOM at the start of the file or first line', () => {
    expect(parseProxyLine('\uFEFFproxy.example.com:8080')).toEqual({ protocol: 'http', host: 'proxy.example.com', port: 8080, username: undefined, password: undefined });
    expect(parseProxyLine('\uFEFFproxy.example.com:8080:user:secret')).toEqual({ protocol: 'http', host: 'proxy.example.com', port: 8080, username: 'user', password: 'secret' });
    const result = parseProxyList('\uFEFF# comment\n\uFEFFproxy.example.com:8080\n');
    expect(result.proxies).toHaveLength(1);
    expect(result.invalidLines).toBe(0);
  });

  it('skips comments and counts invalid and duplicate lines', () => {
    const result = parseProxyList([
      '',
      '# comment',
      'proxy-one.example.com:8080',
      'proxy-one.example.com:8080',
      'user:pass@proxy-two.example.com:3128',
      'http://proxy-one.example.com:8080',
      'invalid-line',
    ].join('\r\n'));
    expect(result.proxies).toHaveLength(2);
    expect(result.duplicateLines).toBe(2);
    expect(result.invalidLines).toBe(1);
  });
});

describe('loadProxyFile', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'trafficbot-proxy-list-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('loads a file without exposing credentials in the parse result metadata', async () => {
    const file = join(dir, 'proxy.txt');
    await writeFile(file, '# local fixtures\n127.0.0.1:8080\nuser:topsecret@127.0.0.1:8081\ninvalid\n');
    const result = await loadProxyFile(file);
    expect(result.proxies).toHaveLength(2);
    expect(result.invalidLines).toBe(1);
    expect(result.proxies[1]).toMatchObject({ host: '127.0.0.1', port: 8081, username: 'user', password: 'topsecret' });
  });

  it('rejects oversized files', async () => {
    const file = join(dir, 'proxy.txt');
    await writeFile(file, '127.0.0.1:8080\n127.0.0.1:8081\n');
    await expect(loadProxyFile(file, { maxBytes: 8 })).rejects.toThrow('exceeds');
  });
});
