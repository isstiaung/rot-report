import { describe, expect, it } from 'vitest';
import { HttpError, NOT_A_SERVER, normalizeServerUrl, pairFailureMessage, plainHttpError, plainNetworkError } from '../lib/http';

describe('server URL (pasting the dashboard link must still work)', () => {
  it('keeps only the origin', () => {
    expect(normalizeServerUrl('https://rotreport.example.com/app')).toBe('https://rotreport.example.com');
    expect(normalizeServerUrl('https://rotreport.example.com/app/devices')).toBe('https://rotreport.example.com');
    expect(normalizeServerUrl('  https://rotreport.example.com/mcp/  ')).toBe('https://rotreport.example.com');
    expect(normalizeServerUrl('https://rotreport.example.com/app?x=1#y')).toBe('https://rotreport.example.com');
    expect(normalizeServerUrl('https://rotreport.example.com/')).toBe('https://rotreport.example.com');
    expect(normalizeServerUrl('https://rotreport.example.com:8443/app')).toBe('https://rotreport.example.com:8443');
  });
  it('adds https:// when the scheme is missing', () => {
    expect(normalizeServerUrl('rotreport.example.com')).toBe('https://rotreport.example.com');
    expect(normalizeServerUrl('rotreport.example.com/app/devices')).toBe('https://rotreport.example.com');
  });
  it('http only for local development; garbage gets a plain message', () => {
    expect(normalizeServerUrl('http://localhost:8787/app')).toBe('http://localhost:8787');
    expect(() => normalizeServerUrl('http://rotreport.example.com')).toThrow(/https:\/\//);
    expect(() => normalizeServerUrl('ht tp://nope')).toThrow(/isn’t a web address/);
  });
});

describe('plain-English errors', () => {
  it('pairing: wrong page or other site → "not a Rot Report server"', () => {
    expect(pairFailureMessage(404, 'application/json', 'not_found')).toBe(NOT_A_SERVER);
    expect(pairFailureMessage(404, 'text/html')).toBe(NOT_A_SERVER);
    expect(pairFailureMessage(405, 'text/plain')).toBe(NOT_A_SERVER);
    expect(pairFailureMessage(400, 'text/html; charset=utf-8')).toBe(NOT_A_SERVER); // a login page answering
    expect(pairFailureMessage(400, null)).toBe(NOT_A_SERVER);
  });
  it('pairing: known server answers', () => {
    expect(pairFailureMessage(400, 'application/json', 'invalid_or_expired_code')).toMatch(/wrong or expired/);
    expect(pairFailureMessage(429, 'application/json', 'too_many_attempts')).toMatch(/Wait 10 minutes/);
    expect(pairFailureMessage(503, 'application/json', 'unavailable')).toMatch(/The server had a problem/);
  });
  it('HTTP and network failures read as sentences, keeping the status for support', () => {
    expect(plainHttpError(401)).toMatch(/Pair this device again.*401/);
    expect(plainHttpError(429)).toMatch(/busy.*retry on its own/);
    expect(plainHttpError(502, 'bad_gateway')).toMatch(/problem.*HTTP 502, bad_gateway/);
    expect(plainHttpError(400, 'bad_request', 'records must be an array')).toMatch(/The server said: records must be an array/);
    expect(new HttpError(404).message).toMatch(/doesn’t have this address/);
    expect(plainNetworkError(new TypeError('Failed to fetch'))).toMatch(/Couldn’t reach the server.*Failed to fetch/);
  });
});
