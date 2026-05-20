/**
 * SELF-CONTAINED — github-action-n8n dist/index.js
 *
 * No external npm modules required.
 * Uses only Node.js built-in modules (https, http, url, process, fs).
 */

'use strict';

const https = require('https');
const http = require('http');
const { URL } = require('url');
const fs = require('fs');

// Inline @actions/core implementation

const ANNOTATION_PREFIX = '::';

function escapeData(s) {
  return String(s)
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

function escapeProperty(s) {
  return String(s)
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
    .replace(/:/g, '%3A')
    .replace(/,/g, '%2C');
}

function issueCommand(command, properties, message) {
  let cmdStr = `${ANNOTATION_PREFIX}${command}`;
  const keys = Object.keys(properties || {});
  if (keys.length > 0) {
    cmdStr += ' ';
    cmdStr += keys.map((k) => `${k}=${escapeProperty(properties[k])}`).join(',');
  }
  cmdStr += `${ANNOTATION_PREFIX}${escapeData(message)}`;
  process.stdout.write(cmdStr + '\n');
}

const core = {
  getInput(name, options) {
    const envKey = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
    const val = (process.env[envKey] || '').trim();
    if (options && options.required && !val) {
      throw new Error(`Input required and not supplied: ${name}`);
    }
    return val;
  },

  setOutput(name, value) {
    const outputFile = process.env.GITHUB_OUTPUT;
    if (outputFile) {
      const delimiter = `ghadelimiter_${Math.random().toString(36).slice(2)}`;
      const str = `${name}<<${delimiter}\n${value}\n${delimiter}\n`;
      fs.appendFileSync(outputFile, str, 'utf8');
    } else {
      issueCommand('set-output', { name }, value);
    }
  },

  info(message) { process.stdout.write(String(message) + '\n'); },
  debug(message) { issueCommand('debug', {}, message); },
  warning(message) { issueCommand('warning', {}, message); },
  error(message) { issueCommand('error', {}, message); },

  setFailed(message) {
    process.exitCode = 1;
    core.error(message);
  },

  startGroup(name) {
    process.stdout.write(`${ANNOTATION_PREFIX}group${ANNOTATION_PREFIX}${name}\n`);
  },

  endGroup() {
    process.stdout.write(`${ANNOTATION_PREFIX}endgroup${ANNOTATION_PREFIX}\n`);
  },

  addMask(value) { issueCommand('add-mask', {}, value); },
};

// HTTP helper

function httpRequest(urlStr, options = {}, body = null) {
  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(urlStr);
    } catch (e) {
      return reject(new Error(`Invalid URL: ${urlStr} — ${e.message}`));
    }

    const isHttps = parsedUrl.protocol === 'https:';
    const lib = isHttps ? https : http;

    const bodyStr = body
      ? (typeof body === 'string' ? body : JSON.stringify(body))
      : null;

    const headers = Object.assign({}, options.headers || {});
    if (bodyStr) {
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }

    const reqOptions = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (isHttps ? 443 : 80),
      path: parsedUrl.pathname + (parsedUrl.search || ''),
      method: options.method || 'GET',
      headers,
    };

    const req = lib.request(reqOptions, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode, body: data }));
    });

    req.on('error', (err) => reject(err));
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

// n8n API functions

async function triggerWorkflowApi(n8nUrl, apiKey, workflowId, payload) {
  const url = `${n8nUrl}/api/v1/workflows/${workflowId}/execute`;
  core.info(`POST ${url}`);

  const res = await httpRequest(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-N8N-API-KEY': apiKey,
      'Accept': 'application/json',
    },
  }, { workflowData: payload });

  if (res.statusCode === 401 || res.statusCode === 403) {
    throw new Error(`Authentication failed (HTTP ${res.statusCode}). Check your api_key.`);
  }
  if (res.statusCode === 404) {
    throw new Error(`Workflow ${workflowId} not found (HTTP 404). Check workflow_id.`);
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`Failed to trigger workflow. HTTP ${res.statusCode}: ${res.body.substring(0, 300)}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(res.body);
  } catch (e) {
    throw new Error(`Non-JSON response from n8n: ${res.body.substring(0, 200)}`);
  }

  const executionId =
    parsed?.data?.executionId || parsed?.data?.id ||
    parsed?.executionId || parsed?.id;

  if (!executionId) {
    throw new Error(`Could not find executionId in response: ${JSON.stringify(parsed).substring(0, 400)}`);
  }

  return String(executionId);
}

async function triggerWorkflowWebhook(n8nUrl, apiKey, workflowId, payload) {
  const url = `${n8nUrl}/webhook/${workflowId}`;
  core.info(`POST ${url} (webhook mode)`);

  const res = await httpRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-N8N-API-KEY': apiKey },
  }, payload);

  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`Webhook trigger failed. HTTP ${res.statusCode}: ${res.body.substring(0, 300)}`);
  }

  let responseData = {};
  try { responseData = JSON.parse(res.body); } catch (e) { responseData = { raw: res.body }; }

  const executionId = responseData?.executionId || responseData?.data?.executionId || null;
  return { executionId: executionId ? String(executionId) : null, data: responseData };
}

async function getExecution(n8nUrl, apiKey, executionId) {
  const url = `${n8nUrl}/api/v1/executions/${executionId}`;

  const res = await httpRequest(url, {
    method: 'GET',
    headers: { 'X-N8N-API-KEY': apiKey, 'Accept': 'application/json' },
  });

  if (res.statusCode === 404) throw new Error(`Execution ${executionId} not found (404).`);
  if (res.statusCode === 401 || res.statusCode === 403) throw new Error(`Auth error (HTTP ${res.statusCode}).`);
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`Failed to fetch execution. HTTP ${res.statusCode}: ${res.body.substring(0, 300)}`);
  }

  let parsed;
  try { parsed = JSON.parse(res.body); } catch (e) { throw new Error(`Non-JSON: ${res.body.substring(0, 200)}`); }
  return parsed?.data || parsed;
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function waitForExecutionCompletion(n8nUrl, apiKey, executionId, timeoutSeconds, pollIntervalSeconds) {
  const TERMINAL = new Set(['success', 'error', 'canceled', 'crashed', 'timedOut']);
  const deadlineMs = Date.now() + timeoutSeconds * 1000;
  const pollMs = Math.max(1, pollIntervalSeconds) * 1000;

  core.info(`Polling execution ${executionId}... (timeout ${timeoutSeconds}s, poll ${pollIntervalSeconds}s)`);

  let lastStatus = '';
  let consecutiveErrors = 0;

  while (Date.now() < deadlineMs) {
    let execution;
    try {
      execution = await getExecution(n8nUrl, apiKey, executionId);
      consecutiveErrors = 0;
    } catch (err) {
      consecutiveErrors++;
      core.warning(`Poll error (${consecutiveErrors}/5): ${err.message}`);
      if (consecutiveErrors >= 5) throw new Error(`Too many poll errors. Last: ${err.message}`);
      await sleep(pollMs);
      continue;
    }

    let status = execution?.status || null;
    if (!status) {
      if (execution?.stoppedAt) status = execution?.finished !== false ? 'success' : 'error';
      else if (execution?.startedAt) status = 'running';
      else status = 'new';
    }

    if (status !== lastStatus) { core.info(`Status: ${status}`); lastStatus = status; }
    if (TERMINAL.has(status)) return { status, execution };
    await sleep(pollMs);
  }

  throw new Error(`Timeout: execution ${executionId} did not finish within ${timeoutSeconds}s.`);
}

function extractOutputData(execution) {
  if (!execution) return {};
  try {
    const resultData = execution?.data?.resultData;
    if (resultData) return resultData;
  } catch (e) { /* ignore */ }
  return {
    id: execution.id, status: execution.status,
    workflowId: execution.workflowId,
    startedAt: execution.startedAt, stoppedAt: execution.stoppedAt,
    finished: execution.finished, mode: execution.mode,
  };
}

// Main

async function main() {
  try {
    const n8nUrl = core.getInput('n8n_url', { required: true }).replace(/\/+$/, '');
    const apiKey = core.getInput('api_key', { required: true });
    const workflowId = core.getInput('workflow_id', { required: true });
    const payloadStr = core.getInput('payload') || '{}';
    const waitForCompletion = core.getInput('wait_for_completion').toLowerCase() !== 'false';
    const timeoutSeconds = parseInt(core.getInput('timeout_seconds') || '300', 10);
    const pollIntervalSeconds = parseInt(core.getInput('poll_interval_seconds') || '5', 10);
    const triggerMode = (core.getInput('trigger_mode') || 'api').toLowerCase();

    if (!n8nUrl.startsWith('http')) throw new Error(`n8n_url must start with http:// or https://`);
    if (isNaN(timeoutSeconds) || timeoutSeconds < 1) throw new Error(`timeout_seconds must be a positive integer`);
    if (isNaN(pollIntervalSeconds) || pollIntervalSeconds < 1) throw new Error(`poll_interval_seconds must be a positive integer`);
    if (!['api', 'webhook'].includes(triggerMode)) throw new Error(`trigger_mode must be "api" or "webhook"`);

    let payload;
    try { payload = JSON.parse(payloadStr); } catch (e) { throw new Error(`payload must be valid JSON: ${e.message}`); }

    core.addMask(apiKey);

    core.startGroup('n8n Workflow Execution');
    core.info(`n8n URL:      ${n8nUrl}`);
    core.info(`Workflow ID:  ${workflowId}`);
    core.info(`Trigger mode: ${triggerMode}`);
    core.info(`Wait:         ${waitForCompletion}`);
    if (waitForCompletion) { core.info(`Timeout: ${timeoutSeconds}s | Poll: ${pollIntervalSeconds}s`); }
    core.endGroup();

    let executionId = null;
    let finalStatus = 'unknown';
    let outputData = {};

    if (triggerMode === 'webhook') {
      const result = await triggerWorkflowWebhook(n8nUrl, apiKey, workflowId, payload);
      outputData = result.data;
      if (result.executionId) {
        executionId = result.executionId;
        core.info(`Webhook triggered. Execution ID: ${executionId}`);
        core.setOutput('execution_id', executionId);
      } else {
        core.info('Webhook triggered (synchronous).');
        core.setOutput('execution_id', '');
        core.setOutput('status', 'success');
        core.setOutput('data', JSON.stringify(outputData));
        return;
      }
    } else {
      executionId = await triggerWorkflowApi(n8nUrl, apiKey, workflowId, payload);
      core.info(`Workflow triggered. Execution ID: ${executionId}`);
      core.setOutput('execution_id', executionId);
    }

    if (!waitForCompletion) {
      core.setOutput('status', 'running');
      core.setOutput('data', '{}');
      return;
    }

    const { status, execution } = await waitForExecutionCompletion(
      n8nUrl, apiKey, executionId, timeoutSeconds, pollIntervalSeconds
    );

    finalStatus = status;
    outputData = extractOutputData(execution);
    core.setOutput('status', finalStatus);
    core.setOutput('data', JSON.stringify(outputData));

    if (finalStatus === 'success') {
      core.info('Workflow execution completed successfully.');
    } else if (finalStatus === 'error' || finalStatus === 'crashed') {
      core.setFailed(`n8n workflow failed (status: ${finalStatus}).`);
    } else if (finalStatus === 'canceled') {
      core.setFailed('n8n workflow was canceled.');
    } else if (finalStatus === 'timedOut') {
      core.setFailed('n8n workflow timed out (n8n-side).');
    } else {
      core.warning(`Unexpected status: ${finalStatus}`);
    }
  } catch (err) {
    core.setFailed(`Action error: ${err.message}`);
    process.exit(1);
  }
}

main();
