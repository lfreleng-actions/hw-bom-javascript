// SPDX-FileCopyrightText: 2025 2025 The Linux Foundation
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Parse an OTLP headers string into a header record.
 *
 * The OTLP exporters expect `headers` to be a `Record<string, string>`. The
 * input / `OTEL_EXPORTER_OTLP_HEADERS` value is a comma-separated list of
 * `key=value` pairs (the OpenTelemetry convention), e.g.
 * `x-api-key=abc123,x-tenant=42`. This splits it into the record the exporter
 * wants. A pair with no `=` (such as the historical `key:value` placeholder)
 * is skipped, yielding no header rather than a bogus one.
 */
export function parseOtlpHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const pair of raw.split(',')) {
    const trimmed = pair.trim()
    if (trimmed === '') continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    const key = trimmed.slice(0, eq).trim()
    const value = trimmed.slice(eq + 1).trim()
    if (key !== '') headers[key] = value
  }
  return headers
}
