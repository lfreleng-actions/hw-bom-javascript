// SPDX-FileCopyrightText: 2026 The Linux Foundation
//
// SPDX-License-Identifier: Apache-2.0

import {jest} from '@jest/globals'
import {createServer, type IncomingHttpHeaders, type Server} from 'node:http'
import type {AddressInfo} from 'node:net'
import {OTLPLogExporter} from '@opentelemetry/exporter-logs-otlp-http'

// Both call sites build their exporter when the module loads. Record each one
// so the test can make it send, and keep the real exporter so that the headers
// checked are those left after the SDK merges in the environment variable.
const exporters: OTLPLogExporter[] = []
jest.unstable_mockModule('@opentelemetry/exporter-logs-otlp-http', () => ({
  OTLPLogExporter: class extends OTLPLogExporter {
    constructor(config: ConstructorParameters<typeof OTLPLogExporter>[0]) {
      super(config)
      exporters.push(this)
    }
  }
}))

const mockWarning = jest.fn<(message: string) => void>()
jest.unstable_mockModule('@actions/core', () => ({
  getInput: (name: string) => process.env[`INPUT_${name.toUpperCase()}`] ?? '',
  info: jest.fn(),
  warning: mockWarning
}))
// Starting the SDK would register global providers in the test process.
jest.unstable_mockModule('@opentelemetry/sdk-node', () => ({
  NodeSDK: class {
    start() {}
  }
}))

const INPUT = 'INPUT_OTEL_EXPORTER_OTLP_HEADERS'
const ENV = 'OTEL_EXPORTER_OTLP_HEADERS'
const ENDPOINT = 'INPUT_OTEL_EXPORTER_OTLP_ENDPOINT'

describe.each([
  ['src/main.ts', () => import('../src/main.js')],
  ['src/instrumentation.ts', () => import('../src/instrumentation.js')]
])('headers sent by the exporter in %s', (_file, load) => {
  const saved = {...process.env}
  let server: Server
  let received: IncomingHttpHeaders[]

  beforeEach(async () => {
    jest.resetModules()
    mockWarning.mockClear()
    exporters.length = 0
    received = []
    server = createServer((request, response) => {
      received.push(request.headers)
      request.resume()
      response.end('{}')
    })
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve)
    })
    delete process.env[INPUT]
    delete process.env[ENV]
    const {port} = server.address() as AddressInfo
    process.env[ENDPOINT] = `http://127.0.0.1:${port}`
  })

  afterEach(async () => {
    process.env = {...saved}
    await Promise.all(exporters.map(exporter => exporter.shutdown()))
    server.closeAllConnections()
    await new Promise(resolve => {
      server.close(resolve)
    })
  })

  async function send(): Promise<IncomingHttpHeaders> {
    await load()
    expect(exporters).toHaveLength(1)
    await new Promise(resolve => {
      exporters[0].export([], resolve)
    })
    expect(received).toHaveLength(1)
    return received[0]
  }

  it('sends the headers from the input', async () => {
    process.env[INPUT] = 'x-api-key=abc123,authorization=Basic%20ZHVtbXk%3D'
    expect(await send()).toMatchObject({
      'x-api-key': 'abc123',
      authorization: 'Basic ZHVtbXk='
    })
  })

  it('sends a percent-encoded environment variable decoded', async () => {
    process.env[ENV] = 'authorization=Basic%20ZHVtbXk%3D'
    expect(await send()).toMatchObject({authorization: 'Basic ZHVtbXk='})
  })

  it('merges both, and the input wins for the same header', async () => {
    process.env[INPUT] = 'x-shared=input,x-input=1'
    process.env[ENV] = 'X-Shared=env,x-env=a%20b'
    expect(await send()).toMatchObject({
      'x-shared': 'input',
      'x-input': '1',
      'x-env': 'a b'
    })
  })

  it('still sends when the input is malformed, without logging it', async () => {
    process.env[INPUT] = 'Authorization: Basic RFVNTQ=='
    process.env[ENV] = 'x-good=1'
    const headers = await send()
    expect(headers).toMatchObject({'x-good': '1'})
    expect(headers).not.toHaveProperty('authorization')
    expect(mockWarning).toHaveBeenCalledTimes(1)
    expect(mockWarning.mock.calls.join()).not.toMatch(/RFVNTQ|Authorization/)
  })
})
