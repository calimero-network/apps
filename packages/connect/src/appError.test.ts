import { DEPLOY_NOT_GRANTED_MESSAGE } from './client';
import { CalimeroError } from '@calimero-network/mero-js';
import { describe, it, expect } from 'vitest';
import { describeAppError, bytesToText } from './appError';

// A representative payload the node returns for a denied owner-gated delete:
// the ASCII byte array of `{"data":"delete: caller is not the owner","kind":"Forbidden"}`.
const DELETE_BYTES = [123, 34, 100, 97, 116, 97, 34, 58, 34, 100, 101, 108, 101, 116, 101, 58, 32, 99, 97, 108, 108, 101, 114, 32, 105, 115, 32, 110, 111, 116, 32, 116, 104, 101, 32, 111, 119, 110, 101, 114, 34, 44, 34, 107, 105, 110, 100, 34, 58, 34, 70, 111, 114, 98, 105, 100, 100, 101, 110, 34, 125];

describe('describeAppError', () => {
  it('passes through plain strings', () => {
    expect(describeAppError('boom')).toBe('boom');
  });

  it('handles null/undefined', () => {
    expect(describeAppError(null)).toBe('Unknown error');
    expect(describeAppError(undefined)).toBe('Unknown error');
  });

  it('uses Error.message', () => {
    expect(describeAppError(new Error('nope'))).toBe('nope');
  });

  it('shows contract detail from RpcError.data ({kind,data} shape) in place of the bare type', () => {
    const rpc = {
      name: 'RpcError',
      message: 'FunctionCallError',
      data: { kind: 'Forbidden', data: 'delete: caller is not the owner' },
    };
    expect(describeAppError(rpc)).toBe('Forbidden: delete: caller is not the owner');
  });

  it('does not duplicate detail already in the message', () => {
    const rpc = { message: 'Forbidden: x', data: 'Forbidden: x' };
    expect(describeAppError(rpc)).toBe('Forbidden: x');
  });

  it('falls back to a string data payload', () => {
    expect(describeAppError({ message: '', data: 'raw detail' })).toBe('raw detail');
  });

  it('falls back to the error type when nothing else is present', () => {
    expect(describeAppError({ type: 'TimeoutError' })).toBe('TimeoutError');
  });

  it('stringifies an unknown object payload', () => {
    const out = describeAppError({ message: 'wrap', data: { foo: 'bar' } });
    expect(out).toContain('wrap');
    expect(out).toContain('bar');
  });

  it('bytesToText decodes ASCII codes', () => {
    expect(bytesToText(DELETE_BYTES)).toBe(
      '{"data":"delete: caller is not the owner","kind":"Forbidden"}',
    );
  });

  it('decodes a byte-array payload in the message wrapper', () => {
    const msg = `the method call returned an error: ${JSON.stringify(DELETE_BYTES)}`;
    expect(describeAppError(msg)).toBe('Forbidden: delete: caller is not the owner');
  });

  it('decodes a byte-array payload in RpcError.data', () => {
    const out = describeAppError({ message: 'FunctionCallError', data: DELETE_BYTES });
    expect(out).toContain('Forbidden');
    expect(out).toContain('delete: caller is not the owner');
  });

  it('shows a plain message behind the wrapper prefix without the prefix', () => {
    expect(describeAppError('the method call returned an error: boom')).toBe('boom');
  });

  // From core rc.81 the node renders the contract's JSON as text, not bytes.
  const DELETE_TEXT = '{"data":"delete: caller is not the owner","kind":"Forbidden"}';

  it('reads the text payload rc.81 puts in the message wrapper', () => {
    const msg = `the method call returned an error: ${DELETE_TEXT}`;
    expect(describeAppError(msg)).toBe('Forbidden: delete: caller is not the owner');
  });

  it('reads the same refusal whether the node sent text or bytes', () => {
    const asText = { message: 'FunctionCallError', data: `the method call returned an error: ${DELETE_TEXT}` };
    const asBytes = { message: 'FunctionCallError', data: `the method call returned an error: ${JSON.stringify(DELETE_BYTES)}` };
    expect(describeAppError(asText)).toBe(describeAppError(asBytes));
    expect(describeAppError(asText)).toBe('Forbidden: delete: caller is not the owner');
  });

  it('reads a JSON-string message rc.81 sends as text', () => {
    const err = { message: 'FunctionCallError', data: 'the method call returned an error: "invalid input: B1 must be one of Yes, No"' };
    expect(describeAppError(err)).toBe('Invalid input: B1 must be one of Yes, No');
  });
  it('shows a refused write as the contract says it, without the error type', () => {
    const err = { message: 'FunctionCallError', data: '"forbidden: A1 is in a protected range (\\"Totals\\")"' };
    expect(describeAppError(err)).toBe('Forbidden: A1 is in a protected range ("Totals")');
  });
  it('reads a message the node sends as the bytes of a JSON string', () => {
    const bytes = Array.from(new TextEncoder().encode(JSON.stringify('invalid input: B1 must be one of Yes, No')));
    const err = { message: 'FunctionCallError', data: `the method call returned an error: [${bytes.join(', ')}]` };
    expect(describeAppError(err)).toBe('Invalid input: B1 must be one of Yes, No');
  });

  it('says an app this cluster does not offer is not available yet', () => {
    expect(describeAppError(new CalimeroError(403, 'DEPLOY_NOT_GRANTED', 'This cluster only lets Calimero Cloud deployers install apps'))).toBe(DEPLOY_NOT_GRANTED_MESSAGE);
  });
});
