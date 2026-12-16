// SPDX-FileCopyrightText: 2025 2025 The Linux Foundation
//
// SPDX-License-Identifier: Apache-2.0

import {parseOtlpHeaders} from '../src/otlp-headers.js'

describe('parseOtlpHeaders', () => {
  it('parses a comma-separated key=value list into a record', () => {
    expect(parseOtlpHeaders('x-api-key=abc123,x-tenant=42')).toEqual({
      'x-api-key': 'abc123',
      'x-tenant': '42'
    })
  })

  it('keeps = signs that appear inside a value (e.g. base64)', () => {
    expect(parseOtlpHeaders('authorization=Basic dXNlcjpwYXNz==')).toEqual({
      authorization: 'Basic dXNlcjpwYXNz=='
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
})
