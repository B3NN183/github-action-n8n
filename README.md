# Execute n8n Workflow — GitHub Action

Trigger an n8n workflow from any GitHub Actions pipeline and optionally wait for the result. Fails the CI job automatically if the workflow errors.

[![GitHub Marketplace](https://img.shields.io/badge/Marketplace-Execute%20n8n%20Workflow-blue?logo=github)](https://github.com/marketplace/actions/execute-n8n-workflow)

## What it does

1. Triggers a specific n8n workflow (via REST API or Webhook URL)
2. Polls the execution status until it completes (configurable timeout)
3. Exposes the execution ID, status, and output data as Action outputs
4. Calls `core.setFailed()` — failing the CI job — if the workflow errors, crashes, or is canceled

---

## Quick Start

```yaml
- name: Run n8n workflow
  uses: B3NN183/github-action-n8n@v1
  with:
    n8n_url: ${{ secrets.N8N_URL }}
    api_key: ${{ secrets.N8N_API_KEY }}
    workflow_id: '42'
```

---

## Full Usage Example

```yaml
name: Deploy and Validate

on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Deploy application
        run: |
          echo "Deploying..."
          # your deploy steps here

      - name: Trigger post-deploy validation via n8n
        id: n8n
        uses: B3NN183/github-action-n8n@v1
        with:
          n8n_url: ${{ secrets.N8N_URL }}
          api_key: ${{ secrets.N8N_API_KEY }}
          workflow_id: ${{ secrets.N8N_VALIDATION_WORKFLOW_ID }}
          payload: |
            {
              "environment": "production",
              "commit": "${{ github.sha }}",
              "branch": "${{ github.ref_name }}"
            }
          wait_for_completion: 'true'
          timeout_seconds: '120'
          poll_interval_seconds: '5'

      - name: Print n8n result
        run: |
          echo "Execution ID: ${{ steps.n8n.outputs.execution_id }}"
          echo "Status: ${{ steps.n8n.outputs.status }}"
          echo "Data: ${{ steps.n8n.outputs.data }}"
```

---

## Inputs

| Input | Required | Default | Description |
|---|---|---|---|
| `n8n_url` | Yes | — | Base URL of your n8n instance (e.g. `https://n8n.example.com`) |
| `api_key` | Yes | — | n8n API key — always use GitHub Secrets |
| `workflow_id` | Yes | — | The numeric ID (or webhook path) of the workflow to run |
| `payload` | No | `{}` | JSON string sent with the execution request |
| `trigger_mode` | No | `api` | `api` or `webhook` — how to trigger the workflow |
| `wait_for_completion` | No | `true` | Poll until the workflow finishes (`false` = fire and forget) |
| `timeout_seconds` | No | `300` | Max seconds to wait before the Action itself times out |
| `poll_interval_seconds` | No | `5` | How often to poll the execution status |

---

## Outputs

| Output | Description |
|---|---|
| `execution_id` | The n8n execution ID (empty for synchronous webhooks) |
| `status` | Final status: `success`, `error`, `canceled`, `crashed`, `timedOut`, `running` |
| `data` | Execution output data as a JSON string |

---

## CI Failure Behaviour

The action calls `core.setFailed()` and exits with code 1 in these cases:

| n8n status | CI result |
|---|---|
| `success` | Pass |
| `error` | Fail |
| `crashed` | Fail |
| `canceled` | Fail |
| `timedOut` (n8n-side) | Fail |
| Action timeout | Fail (exception) |
| `running` (fire-and-forget) | Pass (no polling) |

---

## Trigger Modes

### `api` (default)
Uses the n8n REST API: `POST /api/v1/workflows/{workflowId}/execute`  
Requires n8n v1.x+ with REST API enabled.

### `webhook`
Triggers via Webhook URL: `POST /webhook/{workflowId}`  
Use when your workflow starts with a Webhook node.

---

## Security

- **Never hardcode your API key.** Always use GitHub Secrets: `${{ secrets.N8N_API_KEY }}`
- The action masks the `api_key` value in all log output.

---

## Supported n8n Versions

| n8n version | Status |
|---|---|
| 1.x (current) | Supported (REST API mode) |
| 0.x (legacy) | Webhook mode only |
| Self-hosted | Supported |
| n8n Cloud | Supported |

---

## License

MIT — see [LICENSE](LICENSE)
