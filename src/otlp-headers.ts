// SPDX-FileCopyrightText: 2026 The Linux Foundation
//
// SPDX-License-Identifier: Apache-2.0

import {validateHeaderName, validateHeaderValue} from 'node:http'
import * as core from '@actions/core'
import {parseKeyPairsIntoRecord} from '@opentelemetry/core'

/**
 * Parse an OTLP headers string into a validated header record.
 *
 * The string follows the OpenTelemetry `OTEL_EXPORTER_OTLP_HEADERS` convention:
 * a comma-separated list of `key=value` pairs whose values are percent-encoded
 * (W3C Baggage format), e.g.
 * `x-api-key=abc123,authorization=Basic%20dG9rZW4%3D`. `parseKeyPairsIntoRecord`
 * is the exporter's own parser, so the input is split and percent-decoded the
 * same way the SDK decodes the environment variable; `;` begins per-pair
 * metadata and `,` separates pairs, so those must be percent-encoded inside a
 * value. A pair with no `=` (such as the historical `key:value` placeholder)
 * yields no header.
 *
 * Any entry whose decoded name or value is not a legal HTTP header is dropped
 * with a warning. Passing an invalid header name to the exporter would make
 * Node throw `ERR_INVALID_HTTP_TOKEN` when the request is built, aborting the
 * whole log export rather than skipping the one bad entry. The warning gives
 * only the error code: a malformed entry can carry part of a credential in its
 * name, and GitHub is unlikely to mask a secret that has been truncated.
 */
export function parseOtlpHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(parseKeyPairsIntoRecord(raw))) {
    try {
      validateHeaderName(name)
      validateHeaderValue(name, value)
      headers[name] = value
    } catch (error) {
      const {code} = error as NodeJS.ErrnoException
      core.warning(
        `Ignoring an invalid otel_exporter_otlp_headers entry (${code})`
      )
    }
  }
  return headers
}

/**
 * Headers taken from the `otel_exporter_otlp_headers` action input only.
 *
 * The OTLP exporter reads `OTEL_EXPORTER_OTLP_HEADERS` from the environment
 * itself and percent-decodes it. Reading that same variable here and passing it
 * as the exporter's `headers` would override the SDK's decoded value with an
 * un-decoded one, so the environment is left to the SDK and only the action
 * input is parsed here.
 */
export function inputHeaders(): Record<string, string> {
  return parseOtlpHeaders(core.getInput('otel_exporter_otlp_headers'))
}
