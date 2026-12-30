import { redactUrl, redactUrls } from './redact';

describe('log URL redaction', () => {
  test('removes userinfo, query string and fragment while keeping origin and path', () => {
    expect(redactUrl('http://alice:secret@example.com:8080/path/page?token=abc#frag')).toBe('http://example.com:8080/path/page');
    expect(redactUrl('https://example.com/')).toBe('https://example.com/');
    expect(redactUrl('not a url?x=1')).toBe('not a url?x=1');
  });

  test('redacts embedded URLs without breaking surrounding JSON fields', () => {
    const line = 'info: Session completed successfully {"id":"s1","status":200,"finalUrl":"http://alice:pw@host.test:8080/path?token=abc#frag","note":"keep"}';
    const redacted = redactUrls(line);
    expect(redacted).not.toContain('alice');
    expect(redacted).not.toContain('token=abc');
    expect(redacted).not.toContain('?');
    expect(redacted).not.toContain('#frag');
    expect(redacted).toContain('http://host.test:8080/path');
    const json = JSON.parse(redacted.slice(redacted.indexOf('{')));
    expect(json).toEqual({ id: 's1', status: 200, finalUrl: 'http://host.test:8080/path', note: 'keep' });

    const text = redactUrls('click "about" -> http://host/path?token=abc, then https://user:pass@other/x?y=1#z.');
    expect(text).toBe('click "about" -> http://host/path, then https://other/x.');
  });
});
