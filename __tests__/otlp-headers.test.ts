// SPDX-FileCopyrightText: 2026 The Linux Foundation
//
// SPDX-License-Identifier: Apache-2.0

import {jest} from '@jest/globals'

const mockWarning = jest.fn<(message: string) => void>()
jest.unstable_mockModule('@actions/core', () => ({
  getInput: (name: string) => process.env[`INPUT_${name.toUpperCase()}`] ?? '',
  warning: mockWarning
}))

const {parseOtlpHeaders, inputHeaders} = await import('../src/otlp-headers.js')

beforeEach(() => {
  mockWarning.mockClear()
})

describe('parseOtlpHeaders', () => {
  it('parses a comma-separated key=value list into a record', () => {
    expect(parseOtlpHeaders('x-api-key=abc123,x-tenant=42')).toEqual({
      'x-api-key': 'abc123',
      'x-tenant': '42'
    })
  })

  it('percent-decodes values per the OTLP/W3C Baggage spec', () => {
    // %20 -> space, %3D -> '='. This is the case that regressed when the input
    // value was passed through un-decoded.
    expect(parseOtlpHeaders('authorization=Basic%20ZHVtbXk%3D')).toEqual({
      authorization: 'Basic ZHVtbXk='
    })
  })

  it('keeps = signs that appear inside a value (e.g. base64 padding)', () => {
    expect(parseOtlpHeaders('x-token=dmFsdWU==')).toEqual({
      'x-token': 'dmFsdWU=='
    })
  })

  it('trims whitespace around keys and values', () => {
    expect(parseOtlpHeaders(' a = 1 , b = 2 ')).toEqual({a: '1', b: '2'})
  })

  it('returns an empty record for the key:value placeholder (no =)', () => {
    expect(parseOtlpHeaders('key:value')).toEqual({})
  })

  it('returns an empty record for an empty string', () => {
    expect(parseOtlpHeaders('')).toEqual({})
  })

  it('does not build one header named after the variable (the shorthand bug)', () => {
    const headers = parseOtlpHeaders('x-api-key=abc123')
    expect(headers).not.toHaveProperty('otelExporterOTLPHeaders')
    expect(headers).toEqual({'x-api-key': 'abc123'})
  })

  it('drops an entry with an invalid header name instead of throwing', () => {
    // An invalid name (spaces/colon) would make the exporter throw
    // ERR_INVALID_HTTP_TOKEN and abort the whole export; here it is skipped.
    expect(() =>
      parseOtlpHeaders('Authorization: Basic RFVNTQ==')
    ).not.toThrow()
    expect(parseOtlpHeaders('Authorization: Basic RFVNTQ==')).toEqual({})
  })

  it('drops an entry with an invalid header value', () => {
    // %0A decodes to a newline, which is not legal in a header value.
    expect(parseOtlpHeaders('x-bad=a%0Ab,x-good=1')).toEqual({'x-good': '1'})
    expect(mockWarning.mock.calls).toEqual([
      [
        'Ignoring an invalid otel_exporter_otlp_headers entry (ERR_INVALID_CHAR)'
      ]
    ])
  })

  it('does not print any part of a malformed entry in the warning', () => {
    parseOtlpHeaders('Authorization: Basic RFVNTQ==')
    expect(mockWarning.mock.calls).toEqual([
      [
        'Ignoring an invalid otel_exporter_otlp_headers entry (ERR_INVALID_HTTP_TOKEN)'
      ]
    ])
  })

  // The encoding rules documented in README.md.
  it.each([
    ['= and spaces need no encoding', 'k=a=b c', {k: 'a=b c'}],
    ['a literal % is written as %25', 'k=100%25', {k: '100%'}],
    ['an unencoded % drops the entry', 'k=100%', {}],
    ['an encoded , and ; are kept', 'k=a%2Cb%3Bc', {k: 'a,b;c'}],
    ['an unencoded ; truncates the value', 'k=a;b', {k: 'a'}]
  ])('%s', (_rule, raw, expected) => {
    expect(parseOtlpHeaders(raw)).toEqual(expected)
  })
})

describe('inputHeaders', () => {
  const INPUT = 'INPUT_OTEL_EXPORTER_OTLP_HEADERS'
  const ENV = 'OTEL_EXPORTER_OTLP_HEADERS'
  const saved = {input: process.env[INPUT], env: process.env[ENV]}

  afterEach(() => {
    if (saved.input === undefined) delete process.env[INPUT]
    else process.env[INPUT] = saved.input
    if (saved.env === undefined) delete process.env[ENV]
    else process.env[ENV] = saved.env
  })

  it('parses the action input only, ignoring the OTEL env var', () => {
    // The SDK reads OTEL_EXPORTER_OTLP_HEADERS itself; inputHeaders must not,
    // or it would override the SDK's decoded env headers.
    process.env[INPUT] = 'x-api-key=abc123'
    process.env[ENV] = 'x-from-env=should-be-ignored'
    expect(inputHeaders()).toEqual({'x-api-key': 'abc123'})
  })

  it('returns an empty record when the input is unset', () => {
    delete process.env[INPUT]
    expect(inputHeaders()).toEqual({})
  })
})
