#!/usr/bin/env ts-node

// SPDX-FileCopyrightText: 2025 2025 The Linux Foundation
//
// SPDX-License-Identifier: Apache-2.0

import {execSync} from 'child_process'
import {Writable} from 'node:stream'
import * as core from '@actions/core'
import * as github from '@actions/github'
import {resourceFromAttributes} from '@opentelemetry/resources'
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION
} from '@opentelemetry/semantic-conventions'
import {OTLPLogExporter} from '@opentelemetry/exporter-logs-otlp-http'
import pino, {destination, multistream} from 'pino'
import {LoggerProvider, SimpleLogRecordProcessor} from '@opentelemetry/sdk-logs'
import {ValueType} from '@opentelemetry/api'
import {parseOtlpHeaders} from './otlp-headers.js'

// Cloud Instance Metadata Service (IMDS) endpoints. These are fixed,
// provider-defined addresses rather than environment-specific configuration:
// 169.254.169.254 is the link-local IMDS address used by AWS, Azure and
// OpenStack; metadata.google.internal is the GCP metadata server.
const IMDS_LINK_LOCAL = 'http://169.254.169.254'
// aislop-ignore-next-line ai-slop/hardcoded-url -- fixed GCP-defined IMDS hostname, not deployment config
const GCP_METADATA_SERVER = 'http://metadata.google.internal'

const serviceName =
  core.getInput('otel_service_name') || 'github-actions-hw-bom'
const resource = resourceFromAttributes({
  [ATTR_SERVICE_NAME]: serviceName,
  [ATTR_SERVICE_VERSION]: '1.0.0'
})

const otelExporterOTLPEndpoint =
  core.getInput('otel_exporter_otlp_endpoint') ||
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT ||
  'http://localhost:4317'
const otelExporterOTLPHeaders =
  core.getInput('otel_exporter_otlp_headers') ||
  process.env.OTEL_EXPORTER_OTLP_HEADERS ||
  'key:value'

const otlpExporter = new OTLPLogExporter({
  url: otelExporterOTLPEndpoint + '/v1/logs',
  headers: parseOtlpHeaders(otelExporterOTLPHeaders)
})

const loggerProvider = new LoggerProvider({
  resource: resource,
  processors: [new SimpleLogRecordProcessor({exporter: otlpExporter})]
})

// Forward each serialised record to OpenTelemetry: string, number and
// boolean fields become attributes, nested objects are dropped, and
// `time` and `v` are skipped.
const otelStream = new Writable({
  write(chunk: Buffer | string, _encoding, callback) {
    const record = JSON.parse(chunk.toString()) as Record<string, unknown>

    const attributes: Record<string, ValueType> = {}
    Object.entries(record).forEach(([key, value]) => {
      if (key === 'time' || key === 'v') return
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        attributes[key] = value as ValueType
      }
    })

    loggerProvider.getLogger('hw-bom').emit({
      severityText: 'INFO',
      body: record.msg as string,
      attributes
    })
    callback()
  }
})

// stdout is written synchronously so the last record is not lost when
// the action's process exits.
const logger = pino(
  {name: serviceName, level: 'info'},
  multistream([
    {level: 'info', stream: destination({fd: 1, sync: true})},
    {level: 'info', stream: otelStream}
  ])
)

export async function getAwsToken(): Promise<string> {
  try {
    const response = await fetch(`${IMDS_LINK_LOCAL}/latest/api/token`, {
      method: 'PUT',
      headers: {'X-aws-ec2-metadata-token-ttl-seconds': '21600'}
    })
    return await response.text()
  } catch (error) {
    console.error('Failed to fetch AWS token:', error)
    return ''
  }
}

export async function getInstanceType(
  cloud: string,
  awsToken: string = ''
): Promise<string> {
  try {
    switch (cloud) {
      case 'aws': {
        const awsResponse = await fetch(
          `${IMDS_LINK_LOCAL}/latest/meta-data/instance-type`,
          {headers: {'X-aws-ec2-metadata-token': awsToken}}
        )
        return await awsResponse.text()
      }
      case 'azure': {
        const azureResponse = await fetch(
          `${IMDS_LINK_LOCAL}/metadata/instance/compute/vmSize?api-version=2021-02-01&format=text`,
          {headers: {Metadata: 'true'}}
        )
        const azureData = await azureResponse.text()
        return azureData
      }
      case 'gce': {
        const gceResponse = await fetch(
          `${GCP_METADATA_SERVER}/computeMetadata/v1/instance/machine-type`,
          {headers: {'Metadata-Flavor': 'Google'}}
        )
        const gceData = (await gceResponse.text()).split('/').pop() || ''
        return gceData
      }
      case 'openstack': {
        const openstackResponse = await fetch(
          `${IMDS_LINK_LOCAL}/2009-04-04/meta-data/instance-type`
        )
        return await openstackResponse.text()
      }
      default:
        return 'Unknown Instance Type'
    }
  } catch (error) {
    console.error(`Failed to fetch instance type for ${cloud}:`, error)
    return 'Error fetching instance type'
  }
}

export const COMMAND_FAILED = 'Error executing command'

export function runCommand(command: string): string {
  try {
    return execSync(command).toString().trim()
  } catch (error) {
    console.error(`Command failed: ${command}`, error)
    return COMMAND_FAILED
  }
}

export function processDisplay(display: string, section: string): string {
  try {
    const result = display
      .split('\n') // split by newline
      .map(line => line.trim()) // trim spaces on start and end
      .filter(line => line.startsWith(section)) // find the line that starts with section
      .pop() // remove the only element in array
      ?.replace(`${section}: `, '') // remove the "product: " prefix
    return result ?? ''
  } catch (error) {
    console.error('Error processing display string:', error)
    return ''
  }
}

/**
 * Extract the CPU model name from `lscpu` output.
 *
 * Handles both the flat layout lscpu prints when its output is piped and
 * the indented one util-linux 2.37+ prints on a terminal, where
 * `Model name:` sits under `Vendor ID:`. `BIOS Model name:` and `Model:`
 * lines are not matched. A heterogeneous CPU reports one model name per
 * core type; each distinct name is returned on its own line, in the order
 * lscpu lists them.
 */
export function parseLscpuModelName(lscpu: string): string {
  const names = lscpu
    .split('\n')
    .map(line => line.trim().match(/^Model name:\s*(.*)$/)?.[1])
    .filter((name): name is string => Boolean(name))
  return [...new Set(names)].join('\n')
}

export async function run(): Promise<void> {
  try {
    const display = runCommand('sudo lshw -C display')
    const cloud = runCommand('cloud-init query cloud-name')
    const awsToken = cloud === 'aws' ? await getAwsToken() : ''
    const instanceType = await getInstanceType(cloud, awsToken)
    const uname = runCommand('uname -a')
    const workflowRun = github.context.runId.toString()
    const cpu = runCommand(
      'cat /proc/cpuinfo |grep "model name"|sort -u|cut -d ":" -f2|awk \'{$1=$1};1\''
    )
    const cpuVendor = runCommand("lscpu | grep Vendor | awk '{print $NF}'")
    // Unlike /proc/cpuinfo, which has no 'model name' field on arm64,
    // lscpu reports a model name on both x86_64 and arm64 runners. The C
    // locale keeps its field labels in the English the parser expects.
    const lscpu = runCommand('LC_ALL=C lscpu')
    const cpuModel =
      lscpu === COMMAND_FAILED ? lscpu : parseLscpuModelName(lscpu)
    const cpuNumProc = runCommand('getconf _NPROCESSORS_ONLN')
    const hostname = runCommand('hostname')
    const memTotal = runCommand(
      "grep MemTotal /proc/meminfo|awk '{print $(NF-1),$NF}'"
    )
    const diskTotal = runCommand("df -h --total | awk 'END{print $2}'")
    const diskUsed = runCommand("df -h --total | awk 'END{print $3}'")
    const diskFree = runCommand("df -h --total | awk 'END{print $4}'")
    const gpuVendor = processDisplay(display, 'vendor')
    const gpuModel = processDisplay(display, 'product')

    core.setOutput('cloud', cloud)
    core.setOutput('instanceType', instanceType)
    core.setOutput('uname', uname)
    core.setOutput('display', display)
    core.setOutput('cpu', cpu)
    core.setOutput('cpuVendor', cpuVendor)
    core.setOutput('cpuModel', cpuModel)
    core.setOutput('cpuNumProc', cpuNumProc)
    core.setOutput('hostname', hostname)
    core.setOutput('gpuVendor', gpuVendor)
    core.setOutput('gpuModel', gpuModel)
    core.setOutput('memTotal', memTotal)
    core.setOutput('diskTotal', diskTotal)
    core.setOutput('diskUsed', diskUsed)
    core.setOutput('diskFree', diskFree)
    core.setOutput('workflowRun', workflowRun)
    const hwBom = {
      [workflowRun]: {
        cloud: cloud,
        instanceType: instanceType,
        uname: uname,
        cpu: cpu,
        cpuVendor: cpuVendor,
        cpuModel: cpuModel,
        cpuNumProc: cpuNumProc,
        hostname: hostname,
        gpuVendor: gpuVendor,
        gpuModel: gpuModel,
        memTotal: memTotal,
        diskTotal: diskTotal,
        diskUsed: diskUsed,
        diskFree: diskFree
      }
    }
    logger.info(
      hwBom,
      'Hardware Bill of Materials for Workflow Run ' + workflowRun
    )
  } catch (error) {
    if (error instanceof Error) core.setFailed(error.message)
  }
}
